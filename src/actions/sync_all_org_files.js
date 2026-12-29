import {
  createRateLimitGate,
  DEFAULT_GITLAB_429_BACKOFF_MS,
  httpStatusCode,
  retryOnTooManyRequests,
} from '../util/rate_limit_retry';
import { deleteFileRecordIfClean, getAllFileRecords } from '../util/file_store';
import { getOrgSyncCheckpoint, saveOrgSyncCheckpoint } from '../util/org_sync_checkpoint';
import { plainRemoteValidator } from '../util/remote_file_validator';
import {
  getOrgSyncFolderScope,
  isPathInOrgSyncFolderScope,
  orgSyncFolderScopeFingerprint,
} from '../util/org_sync_folder_scope';
import {
  cacheOfflineDirectoryListings,
  discoverOrgFiles,
  indexOrgFile,
  ORG_FILE_INDEX_WORKERS,
} from './search';
import { setSyncAllOrgFilesStatus } from './base';

let activeOrgSyncRun = 0;
let activeOrgSyncPromise = null;
let activeOrgSyncClient = null;
let activeOrgSyncAbortController = null;
const OFFLINE_LISTING_CACHE_VERSION = 1;
const FILE_MODIFICATION_METADATA_VERSION = 1;

const getDirtyOrgPaths = async (getState) => {
  const paths = new Set();
  const files = getState().org.present.get('files');
  files.forEach((file, path) => {
    if (/\.org$/i.test(path) && file.get('isDirty')) paths.add(path);
  });
  try {
    (await getAllFileRecords()).forEach((record) => {
      if (/\.org$/i.test(record.path) && record.isDirty) paths.add(record.path);
    });
  } catch (_error) {
    // Dirty files in Redux still count when IndexedDB is unavailable.
  }
  return paths;
};

const isOrgFilePath = (path) => /\.org$/i.test(path || '');

const getCachedOrgPathsMissingModifiedAt = async (client, getState) => {
  if (!client.binaryCacheNamespace) return [];

  const records = await getAllFileRecords().catch(() => []);
  const recordsByPath = new Map(records.map((record) => [record.path, record]));
  const files = getState().org.present.get('files');
  const paths = new Set();
  const considerFile = (path, file, record) => {
    if (
      !isOrgFilePath(path) ||
      (file && file.get('isDirty')) ||
      (record && record.isDirty) ||
      (file && file.get('lastModifiedAt')) ||
      (record && record.lastModifiedAt)
    ) {
      return;
    }
    const validator =
      plainRemoteValidator(file && file.get('remoteValidator')) ||
      plainRemoteValidator(record && record.remoteValidator);
    if (validator && validator.namespace === client.binaryCacheNamespace) {
      paths.add(path);
    }
  };

  records.forEach((record) => considerFile(record.path, files.get(record.path), record));
  files.forEach((file, path) => considerFile(path, file, recordsByPath.get(path)));
  return Array.from(paths);
};

const getAffectedDirectoryPaths = (paths, client) => {
  const rootPath = client.type === 'Dropbox' ? '' : '/';
  const directories = new Set([rootPath]);
  paths.forEach((path) => {
    let directory = path.replace(/\/[^/]*$/, '') || rootPath;
    while (directory !== rootPath) {
      directories.add(directory);
      directory = directory.replace(/\/[^/]*$/, '') || rootPath;
    }
    directories.add(rootPath);
  });
  return Array.from(directories).sort((a, b) => a.length - b.length);
};

const runAllOrgFileSync = async ({ dispatch, getState, client, runId, signal }) => {
  const folderScope = getOrgSyncFolderScope(getState().base.get('orgSyncFolderScopes'), client);
  const scopeFingerprint = orgSyncFolderScopeFingerprint(folderScope, client && client.type);
  const scopeDescription =
    folderScope.mode === 'include'
      ? ' in selected folders'
      : folderScope.mode === 'exclude'
      ? ' outside excluded folders'
      : '';
  const noFoldersSelected = folderScope.mode === 'include' && !folderScope.folders.length;
  const isCurrentRun = () =>
    activeOrgSyncRun === runId &&
    activeOrgSyncClient === client &&
    !(signal && signal.aborted) &&
    getState().syncBackend.get('client') === client &&
    !!getState().base.get('shouldSyncAllOrgFiles');
  const rateLimitGate = createRateLimitGate();
  let rateLimitedRequests = 0;
  const gitLabBackoffMs =
    client && client.type === 'GitLab' ? DEFAULT_GITLAB_429_BACKOFF_MS : undefined;
  const retryOptions = {
    signal,
    rateLimitGate,
    initialBackoffMs: gitLabBackoffMs,
    maxBackoffMs: gitLabBackoffMs,
  };
  const updateStatus = (status) => {
    if (isCurrentRun()) {
      const currentStatus = getState().base.get('syncAllOrgFilesStatus');
      dispatch(
        setSyncAllOrgFilesStatus({
          ...(currentStatus ? currentStatus.toJS() : {}),
          ...status,
          rateLimitedRequests,
        })
      );
    }
  };
  retryOptions.onRetry = () => {
    rateLimitedRequests += 1;
    updateStatus({});
  };
  retryOptions.onRetryComplete = () => {
    rateLimitedRequests = Math.max(0, rateLimitedRequests - 1);
    updateStatus({});
  };

  if (!client || getState().base.get('online') === false) {
    updateStatus({
      status: client ? 'offline' : 'unavailable',
      message: client
        ? 'Org files will be synchronized when the app is online.'
        : 'Sign in to a sync backend to synchronize all Org files.',
    });
    return;
  }

  let snapshot = null;
  let checkpoint = null;
  let fullScan = true;
  let listingCacheBackfill = false;
  let listingOnlyBackfill = false;
  let metadataCacheBackfill = false;
  let metadataOnlyBackfill = false;
  let metadataBackfillPaths = [];
  let changes = [];
  let issueCount = 0;
  let issues = [];
  let conflictPaths = [];
  let fallbackMessage = null;
  let downloadedCount = 0;
  let removedCount = 0;
  let completed = 0;
  let total = 0;

  updateStatus({ status: 'running', stage: 'checking', completed, total });

  if (
    client.type === 'GitLab' &&
    typeof client.getRepositorySnapshot === 'function' &&
    typeof client.getRepositoryChanges === 'function'
  ) {
    try {
      snapshot = await retryOnTooManyRequests(
        () => client.getRepositorySnapshot({ signal }),
        retryOptions
      );
      if (!isCurrentRun()) return;
    } catch (error) {
      if (!isCurrentRun()) return;
      issueCount += 1;
      issues.push(`GitLab repository checkpoint: ${error.message || error}`);
      if (httpStatusCode(error) === 429) {
        updateStatus({
          status: 'attention',
          issueCount,
          issues,
          message: 'GitLab rate-limited the repository check; no full scan was started.',
        });
        return;
      }
    }

    if (snapshot) {
      checkpoint = getOrgSyncCheckpoint(client);
      listingCacheBackfill =
        !!checkpoint && checkpoint.offlineListingCacheVersion !== OFFLINE_LISTING_CACHE_VERSION;
      metadataCacheBackfill =
        !!checkpoint &&
        checkpoint.fileModificationMetadataVersion !== FILE_MODIFICATION_METADATA_VERSION;
      const sameRepositorySnapshot =
        checkpoint && checkpoint.branch === snapshot.branch && checkpoint.sha === snapshot.sha;
      const sameScope =
        checkpoint &&
        (checkpoint.scopeKey === scopeFingerprint ||
          (!checkpoint.scopeKey && scopeFingerprint === 'all'));
      const sameCheckpoint = sameRepositorySnapshot && sameScope;
      if (metadataCacheBackfill) {
        metadataBackfillPaths = (
          await getCachedOrgPathsMissingModifiedAt(client, getState)
        ).filter((path) => isPathInOrgSyncFolderScope(path, folderScope));
        if (!isCurrentRun()) return;
      }
      if (checkpoint && !sameScope) {
        fallbackMessage = 'The folder scope changed; a full scan applied the new selection.';
      } else if (sameCheckpoint && !listingCacheBackfill && !metadataCacheBackfill) {
        const dirtyPaths = await getDirtyOrgPaths(getState);
        if (!isCurrentRun()) return;
        updateStatus({
          status: 'up-to-date',
          mode: 'incremental',
          sha: snapshot.sha,
          checkedAt: new Date().toISOString(),
          completed: 0,
          total: 0,
          downloadedCount: 0,
          removedCount: 0,
          conflictCount: 0,
          conflicts: [],
          issueCount: 0,
          issues: [],
          pendingLocalCount: dirtyPaths.size,
          checkpointSaved: true,
          message: dirtyPaths.size
            ? `The remote repository is unchanged. ${dirtyPaths.size} local Org file(s) still have edits pending push.`
            : noFoldersSelected
            ? 'No folders are selected; no remote Org files were synchronized.'
            : `All remote Org files${scopeDescription} are up to date.`,
        });
        return;
      }

      if (sameCheckpoint) {
        listingOnlyBackfill = listingCacheBackfill;
        metadataOnlyBackfill = metadataCacheBackfill && !listingCacheBackfill;
        if (metadataOnlyBackfill) {
          fullScan = false;
          changes = metadataBackfillPaths.map((path) => ({ path, deleted: false }));
        }
      } else if (listingCacheBackfill) {
        listingOnlyBackfill = !!sameCheckpoint;
        if (!listingOnlyBackfill && !fallbackMessage) {
          fallbackMessage = 'Folder listings are being refreshed during a full scan.';
        }
      } else if (
        checkpoint &&
        sameScope &&
        checkpoint.branch === snapshot.branch &&
        checkpoint.sha
      ) {
        try {
          const comparison = await retryOnTooManyRequests(
            () => client.getRepositoryChanges(checkpoint.sha, snapshot.sha, { signal }),
            retryOptions
          );
          if (!isCurrentRun()) return;
          if (comparison.complete) {
            fullScan = false;
            changes = comparison.changes.filter((change) =>
              isPathInOrgSyncFolderScope(change.path, folderScope)
            );
          } else {
            fallbackMessage = 'GitLab comparison was incomplete; a full scan was used instead.';
          }
        } catch (error) {
          if (!isCurrentRun()) return;
          if (httpStatusCode(error) === 429) {
            issueCount += 1;
            issues.push(`GitLab repository comparison: ${error.message || error}`);
            updateStatus({
              status: 'attention',
              issueCount,
              issues,
              message: 'GitLab rate-limited the repository comparison; no full scan was started.',
            });
            return;
          }
          fallbackMessage = 'GitLab comparison failed; a full scan was used instead.';
        }
      }
    }
  }

  let paths = [];
  if (fullScan) {
    updateStatus({ status: 'running', stage: 'discovering', completed, total });
    const discovery = await discoverOrgFiles(client, isCurrentRun, retryOptions, '/', {
      saveListings: true,
      folderScope,
    });
    if (!isCurrentRun()) return;
    paths = discovery.paths;
    issueCount += discovery.issues.length;
    issues = issues.concat(discovery.issues);
  } else {
    paths = Array.from(
      new Set(changes.filter((change) => !change.deleted).map((change) => change.path))
    );
  }

  const deletedPaths = fullScan
    ? []
    : Array.from(new Set(changes.filter((change) => change.deleted).map((change) => change.path)));
  if (!fullScan && !metadataOnlyBackfill && paths.length + deletedPaths.length) {
    const listingSync = await cacheOfflineDirectoryListings(
      client,
      getAffectedDirectoryPaths(paths.concat(deletedPaths), client),
      isCurrentRun,
      retryOptions
    );
    if (!isCurrentRun()) return;
    issueCount += listingSync.issues.length;
    issues = issues.concat(listingSync.issues);
  }
  const pathsToIndex = listingOnlyBackfill
    ? metadataBackfillPaths.filter((path) => paths.includes(path))
    : Array.from(
        new Set(
          paths.concat(
            metadataCacheBackfill
              ? metadataBackfillPaths.filter((path) =>
                  fullScan ? paths.includes(path) : !deletedPaths.includes(path)
                )
              : []
          )
        )
      );
  total = pathsToIndex.length + deletedPaths.length;
  updateStatus({
    status: 'running',
    stage: 'indexing',
    mode: fullScan ? 'full' : 'incremental',
    completed,
    total,
  });

  const records = await getAllFileRecords().catch(() => []);
  if (!isCurrentRun()) return;

  const currentPath = getState().org.present.get('path');
  const removeDeletedPath = async (path) => {
    const record = records.find((item) => item.path === path);
    const inMemoryFile = getState().org.present.getIn(['files', path]);
    const isDirty = !!(record && record.isDirty) || !!(inMemoryFile && inMemoryFile.get('isDirty'));
    const remoteValidator =
      (inMemoryFile && plainRemoteValidator(inMemoryFile.get('remoteValidator'))) ||
      (record && plainRemoteValidator(record.remoteValidator));

    if (isDirty || currentPath === path) {
      conflictPaths.push(path);
      return;
    }

    if (
      remoteValidator &&
      client.binaryCacheNamespace &&
      remoteValidator.namespace !== client.binaryCacheNamespace
    ) {
      issueCount += 1;
      issues.push(`${path}: kept a cached file belonging to another backend repository.`);
      return;
    }

    try {
      if (record) {
        const deleted = await deleteFileRecordIfClean(path);
        if (!deleted) {
          conflictPaths.push(path);
          return;
        }
      }
      dispatch({ type: 'REMOVE_ORG_FILE_FROM_STATE', path });
      removedCount += 1;
    } catch (error) {
      issueCount += 1;
      issues.push(`${path}: could not remove the clean cached copy (${error.message || error})`);
    }
  };

  if (fullScan && !listingOnlyBackfill && issueCount === 0) {
    const remotePaths = new Set(paths);
    const namespace = client.binaryCacheNamespace;
    const stalePaths = new Set(
      records
        .filter((record) => {
          const validator = plainRemoteValidator(record.remoteValidator);
          return (
            isOrgFilePath(record.path) &&
            namespace &&
            validator &&
            validator.namespace === namespace &&
            isPathInOrgSyncFolderScope(record.path, folderScope) &&
            !remotePaths.has(record.path)
          );
        })
        .map((record) => record.path)
    );
    getState()
      .org.present.get('files')
      .forEach((file, path) => {
        const validator = plainRemoteValidator(file.get('remoteValidator'));
        if (
          isOrgFilePath(path) &&
          namespace &&
          validator &&
          validator.namespace === namespace &&
          isPathInOrgSyncFolderScope(path, folderScope) &&
          !remotePaths.has(path)
        ) {
          stalePaths.add(path);
        }
      });
    for (const path of stalePaths) {
      if (!isCurrentRun()) return;
      await removeDeletedPath(path);
    }
  } else {
    for (const path of deletedPaths) {
      if (!isCurrentRun()) return;
      await removeDeletedPath(path);
      completed += 1;
      updateStatus({
        status: 'running',
        stage: 'indexing',
        mode: 'incremental',
        completed,
        total,
      });
    }
  }

  let nextPathIndex = 0;
  const worker = async () => {
    while (isCurrentRun()) {
      const path = pathsToIndex[nextPathIndex];
      nextPathIndex += 1;
      if (!path) return;
      try {
        const result = await indexOrgFile({
          path,
          client,
          dispatch,
          getState,
          isCurrentRun,
          retryOptions,
          remoteChanged: !fullScan,
          checkDirtyRemote: fullScan,
        });
        if (result.downloaded) downloadedCount += 1;
        if (result.conflict) {
          conflictPaths.push(path);
        }
        if (result.issue) {
          issueCount += 1;
          if (issues.length < 10) issues.push(result.issue);
        }
      } catch (error) {
        issueCount += 1;
        if (issues.length < 10) issues.push(`${path}: ${error.message || error}`);
      }

      if (!isCurrentRun()) return;
      completed += 1;
      updateStatus({
        status: 'running',
        stage: 'indexing',
        mode: fullScan ? 'full' : 'incremental',
        completed,
        total,
      });
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(ORG_FILE_INDEX_WORKERS, pathsToIndex.length) }, () => worker())
  );
  if (!isCurrentRun()) return;

  let checkpointSaved = false;
  let checkpointSnapshot = snapshot;
  if (snapshot && issueCount === 0 && conflictPaths.length === 0) {
    try {
      const finalSnapshot = await retryOnTooManyRequests(
        () => client.getRepositorySnapshot({ signal }),
        retryOptions
      );
      if (!isCurrentRun()) return;
      let canAdvanceCheckpoint =
        finalSnapshot.branch === snapshot.branch && finalSnapshot.sha === snapshot.sha;
      if (finalSnapshot.branch === snapshot.branch && finalSnapshot.sha !== snapshot.sha) {
        // Settings commits can move the branch without changing in-scope Org files.
        const finalComparison = await retryOnTooManyRequests(
          () => client.getRepositoryChanges(snapshot.sha, finalSnapshot.sha, { signal }),
          retryOptions
        );
        if (!isCurrentRun()) return;
        canAdvanceCheckpoint =
          !!finalComparison &&
          finalComparison.complete &&
          Array.isArray(finalComparison.changes) &&
          !finalComparison.changes.some((change) =>
            isPathInOrgSyncFolderScope(change.path, folderScope)
          );
      }

      if (canAdvanceCheckpoint) {
        checkpointSnapshot = finalSnapshot;
        checkpointSaved = !!saveOrgSyncCheckpoint(client, {
          branch: checkpointSnapshot.branch,
          sha: checkpointSnapshot.sha,
          scopeKey: scopeFingerprint,
          completedAt: new Date().toISOString(),
          offlineListingCacheVersion: OFFLINE_LISTING_CACHE_VERSION,
          fileModificationMetadataVersion: FILE_MODIFICATION_METADATA_VERSION,
        });
        if (!checkpointSaved) {
          issueCount += 1;
          issues.push('Could not store the GitLab repository checkpoint in this browser.');
        }
      } else {
        issueCount += 1;
        issues.push(
          'The GitLab branch changed during synchronization; the checkpoint was not advanced.'
        );
      }
    } catch (error) {
      issueCount += 1;
      issues.push(
        `Could not verify the GitLab branch after synchronization: ${error.message || error}`
      );
    }
  }

  const dirtyPaths = await getDirtyOrgPaths(getState);
  if (!isCurrentRun()) return;

  const checkedCount = listingOnlyBackfill
    ? pathsToIndex.length
    : fullScan
    ? pathsToIndex.length
    : pathsToIndex.length + deletedPaths.length;
  let status = 'complete';
  let message = listingOnlyBackfill
    ? pathsToIndex.length
      ? `Saved folder listings and refreshed metadata for ${pathsToIndex.length} cached Org file(s); file contents were not rechecked.`
      : 'Saved folder listings for offline browsing; file contents were not rechecked.'
    : noFoldersSelected
    ? 'No folders are selected; no remote Org files were synchronized.'
    : `Checked ${checkedCount} remote Org file(s)${scopeDescription}; updated ${downloadedCount}.`;
  if (conflictPaths.length || issueCount) {
    status = 'attention';
    message = `Synchronization needs attention: ${conflictPaths.length} local/remote conflict(s), ${issueCount} issue(s).`;
    if (conflictPaths.length) {
      message += ` Local edits were kept. Review: ${conflictPaths.slice(0, 5).join(', ')}.`;
    }
    if (snapshot && !checkpointSaved) {
      message += ' The GitLab checkpoint was not advanced.';
    }
  } else if (!downloadedCount && !removedCount && !listingOnlyBackfill) {
    status = 'up-to-date';
    message = noFoldersSelected
      ? 'No folders are selected; no remote Org files were synchronized.'
      : `All remote Org files${scopeDescription} are up to date.`;
  }
  if (dirtyPaths.size) {
    message += ` ${dirtyPaths.size} local Org file(s) still have edits pending push.`;
  }
  if (fallbackMessage) message += ` ${fallbackMessage}`;
  if (issueCount && issues.length) {
    const issue = issues[0];
    message += ` ${issue}${/[.!?]$/.test(issue) ? '' : '.'}`;
  }

  updateStatus({
    status,
    mode: fullScan ? 'full' : 'incremental',
    sha: checkpointSaved ? checkpointSnapshot.sha : snapshot && snapshot.sha,
    checkedAt: new Date().toISOString(),
    completed,
    total,
    downloadedCount,
    removedCount,
    conflictCount: conflictPaths.length,
    conflicts: conflictPaths.slice(0, 10),
    issueCount,
    issues: issues.slice(0, 10),
    pendingLocalCount: dirtyPaths.size,
    checkpointSaved,
    message,
  });
};

export const syncAllOrgFiles = () => (dispatch, getState) => {
  const client = getState().syncBackend.get('client');
  if (!getState().base.get('shouldSyncAllOrgFiles')) return Promise.resolve();
  const status = getState().base.getIn(['syncAllOrgFilesStatus', 'status']);
  if (activeOrgSyncPromise && activeOrgSyncClient === client && status === 'running') {
    return activeOrgSyncPromise;
  }

  const runId = ++activeOrgSyncRun;
  if (activeOrgSyncAbortController) activeOrgSyncAbortController.abort();
  const abortController = new AbortController();
  activeOrgSyncAbortController = abortController;
  activeOrgSyncClient = client;
  const promise = runAllOrgFileSync({
    dispatch,
    getState,
    client,
    runId,
    signal: abortController.signal,
  }).catch((error) => {
    if (activeOrgSyncRun === runId && !(abortController.signal && abortController.signal.aborted)) {
      dispatch(
        setSyncAllOrgFilesStatus({
          status: 'error',
          message: `Could not synchronize all Org files: ${error.message || error}`,
        })
      );
    }
  });
  activeOrgSyncPromise = promise;
  promise.then(
    () => {
      if (activeOrgSyncPromise === promise) {
        activeOrgSyncPromise = null;
        activeOrgSyncClient = null;
        activeOrgSyncAbortController = null;
      }
    },
    () => {
      if (activeOrgSyncPromise === promise) {
        activeOrgSyncPromise = null;
        activeOrgSyncClient = null;
        activeOrgSyncAbortController = null;
      }
    }
  );
  return promise;
};

export const cancelSyncAllOrgFiles = () => async (dispatch) => {
  if (!activeOrgSyncPromise) return;
  activeOrgSyncRun += 1;
  if (activeOrgSyncAbortController) activeOrgSyncAbortController.abort();
  const promise = activeOrgSyncPromise;
  activeOrgSyncClient = null;
  activeOrgSyncAbortController = null;
  await promise.catch(() => {});
  dispatch(
    setSyncAllOrgFilesStatus({
      status: 'cancelled',
      message: 'Synchronization of all Org files was cancelled.',
    })
  );
};
