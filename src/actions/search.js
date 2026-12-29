import { addSeconds, parseISO } from 'date-fns';

import { imageFileExtensions } from '../lib/org_utils';
import { getFileRecord, putListingRecord } from '../util/file_store';
import { saveSyncedFile } from '../util/file_persister';
import {
  plainRemoteValidator,
  remoteValidatorMatches,
  remoteValidatorRecord,
} from '../util/remote_file_validator';
import {
  createRateLimitGate,
  DEFAULT_GITLAB_429_BACKOFF_MS,
  retryOnTooManyRequests,
} from '../util/rate_limit_retry';
import {
  isPathWithinGlobalSearchRoot,
  normalizeGlobalSearchRoot,
} from '../util/global_search_scope';
import {
  isPathInOrgSyncFolderScope,
  normalizeOrgSyncFolderScope,
  shouldTraverseOrgSyncFolder,
} from '../util/org_sync_folder_scope';
import {
  parseFile,
  setDirty,
  setLastModifiedAt,
  setLastSyncAt,
  setSearchFilterInformation,
} from './org';
import { setSearchAllOrgFiles } from './base';

export const ORG_FILE_INDEX_WORKERS = 3;
let activeSearchIndexRun = 0;
let activeSearchIndexPromise = null;
let activeSearchIndexClient = null;
let activeSearchIndexRootPath = null;
let activeSearchIndexAbortController = null;
const pendingSearchIndexWrites = new Set();

const callClientMethod = (client, method, args, retryOptions, methodOptions = {}) => {
  if (client.type === 'GitLab') {
    return client[method](...args, { ...methodOptions, signal: retryOptions.signal });
  }
  return client[method](...args);
};

const directoryEntries = async (
  client,
  path,
  isCurrentRun,
  retryOptions,
  { includeImages = false } = {}
) => {
  const directoryOptions = includeImages ? { includeImages: true } : {};
  let page = await retryOnTooManyRequests(
    () => callClientMethod(client, 'getDirectoryListing', [path], retryOptions, directoryOptions),
    retryOptions
  );
  if (!page || !isCurrentRun()) return { entries: [], complete: false };
  const entries = [...(page.listing || [])];

  while (page.hasMore) {
    if (!isCurrentRun()) return { entries, complete: false };
    page = await retryOnTooManyRequests(
      () =>
        callClientMethod(
          client,
          'getMoreDirectoryListing',
          [page.additionalSyncBackendState],
          retryOptions,
          directoryOptions
        ),
      retryOptions
    );
    if (!page) return { entries, complete: false };
    entries.push(...(page.listing || []));
  }

  return { entries, complete: true };
};

const normalizeDirectoryPath = (path) => (path === '/' ? '/' : path.replace(/\/+$/, ''));

const saveDirectoryListing = (path, entries) =>
  putListingRecord({
    path,
    listing: entries.map((entry) => (entry && entry.toJS ? entry.toJS() : entry)),
  });

export const cacheOfflineDirectoryListings = async (
  client,
  paths,
  isCurrentRun = () => true,
  retryOptions = {}
) => {
  const issues = [];
  for (const path of new Set(paths)) {
    if (!isCurrentRun()) break;
    try {
      const { entries, complete } = await directoryEntries(
        client,
        path,
        isCurrentRun,
        retryOptions
      );
      if (!isCurrentRun()) break;
      if (!complete) {
        issues.push(`${path || '/'}: directory listing was incomplete.`);
        continue;
      }
      await saveDirectoryListing(path, entries);
    } catch (error) {
      issues.push(
        `${path || '/'}: could not cache the directory listing (${error.message || error})`
      );
    }
  }
  return { issues };
};

export const discoverOrgFiles = async (
  client,
  isCurrentRun = () => true,
  retryOptions = {},
  rootPath = '',
  { saveListings = false, folderScope, includeImageFiles = false } = {}
) => {
  const searchRoot = normalizeGlobalSearchRoot(rootPath, client.type);
  const normalizedFolderScope = normalizeOrgSyncFolderScope(folderScope, client.type);
  const directories = [searchRoot];
  const visitedDirectories = new Set();
  const filePaths = new Set();
  const imagePaths = new Set();
  const issues = [];

  while (directories.length && isCurrentRun()) {
    const directory = normalizeDirectoryPath(directories.pop());
    if (visitedDirectories.has(directory)) continue;
    visitedDirectories.add(directory);

    try {
      const { entries, complete } = await directoryEntries(
        client,
        directory,
        isCurrentRun,
        retryOptions,
        { includeImages: includeImageFiles }
      );
      if (!isCurrentRun()) break;
      if (!complete) {
        issues.push(`${directory || '/'}: directory listing was incomplete.`);
      } else if (saveListings) {
        try {
          const savedEntries = includeImageFiles
            ? entries.filter((entry) => {
                const path = entry.get ? entry.get('path') : entry.path;
                return !imageFileExtensions.test(path || '');
              })
            : entries;
          await saveDirectoryListing(directory, savedEntries);
        } catch (error) {
          issues.push(
            `${directory || '/'}: could not cache the directory listing (${error.message || error})`
          );
        }
      }
      if (!isCurrentRun()) break;

      entries.forEach((entry) => {
        const path = entry.get ? entry.get('path') : entry.path;
        const isDirectory = entry.get ? entry.get('isDirectory') : entry.isDirectory;
        if (!path || !isPathWithinGlobalSearchRoot(path, searchRoot)) return;

        if (isDirectory) {
          const normalizedPath = normalizeDirectoryPath(path);
          if (
            shouldTraverseOrgSyncFolder(normalizedPath, normalizedFolderScope) &&
            !visitedDirectories.has(normalizedPath)
          ) {
            directories.push(normalizedPath);
          }
        } else if (
          /\.org$/i.test(path) &&
          isPathInOrgSyncFolderScope(path, normalizedFolderScope)
        ) {
          filePaths.add(path);
        } else if (
          includeImageFiles &&
          imageFileExtensions.test(path) &&
          isPathInOrgSyncFolderScope(path, normalizedFolderScope)
        ) {
          imagePaths.add(path);
        }
      });
    } catch (error) {
      issues.push(`${directory || '/'}: ${error.message || error}`);
    }
  }

  return {
    paths: Array.from(filePaths).sort(),
    imagePaths: Array.from(imagePaths).sort(),
    issues,
  };
};

const setSearchIndexProgress = (dispatch, progress) =>
  dispatch({ type: 'SET_GLOBAL_SEARCH_INDEX_PROGRESS', progress });

const refreshSearchResults = (dispatch, getState) => {
  const state = getState();
  const searchFilter = state.org.present.getIn(['search', 'searchFilter']) || '';
  const searchRootPath = state.base.get('searchAllOrgFilesRoot', '/');
  dispatch(
    setSearchFilterInformation(
      searchFilter,
      searchFilter.length,
      'search',
      !!state.base.get('searchAllOrgFiles'),
      searchRootPath
    )
  );
};

const loadedInMemory = (state, path) => state.org.present.hasIn(['files', path, 'headers']);

const loadCachedRecord = (dispatch, path, record) => {
  dispatch({
    type: 'PARSE_FILE',
    path,
    contents: record.contents,
    remoteValidator: record.remoteValidator || null,
    lastModifiedAt: record.lastModifiedAt || null,
    localModifiedAt: record.localModifiedAt || (record.isDirty ? record.updatedAt : null) || null,
  });
  dispatch({
    type: 'SET_DIRTY',
    path,
    isDirty: !!record.isDirty,
    localModifiedAt: record.localModifiedAt || (record.isDirty ? record.updatedAt : null) || null,
  });
  if (record.lastSyncAt) {
    dispatch({ type: 'SET_LAST_SYNC_AT', path, lastSyncAt: parseISO(record.lastSyncAt) });
  }
};

const currentFileIsDirty = (getState, path) =>
  !!getState().org.present.getIn(['files', path, 'isDirty']);

export const indexOrgFile = async ({
  path,
  client,
  dispatch,
  getState,
  isCurrentRun,
  retryOptions,
  remoteChanged = false,
  checkDirtyRemote = false,
}) => {
  const inMemory = loadedInMemory(getState(), path);
  let record;
  try {
    record = await getFileRecord(path);
  } catch (_error) {
    // A memory copy can still be searched when IndexedDB is unavailable.
  }
  if (!isCurrentRun()) return {};

  if (!inMemory && record && typeof record.contents === 'string') {
    loadCachedRecord(dispatch, path, record);
  }

  const currentFile = getState().org.present.getIn(['files', path]);
  const storedValidator =
    plainRemoteValidator(currentFile && currentFile.get('remoteValidator')) ||
    (record && record.remoteValidator);
  const storedLastModifiedAt =
    (currentFile && currentFile.get('lastModifiedAt')) || (record && record.lastModifiedAt);
  const fetchMetadata = () =>
    retryOnTooManyRequests(
      () =>
        client.type === 'GitLab'
          ? client.getFileMetadata(path, {
              includeLastModifiedAt: !storedLastModifiedAt,
              signal: retryOptions.signal,
            })
          : callClientMethod(client, 'getFileMetadata', [path], retryOptions),
      retryOptions
    );
  const persistRemoteModificationDate = async (metadata) => {
    const lastModifiedAt = metadata && metadata.lastModifiedAt;
    if (
      !lastModifiedAt ||
      lastModifiedAt === getState().org.present.getIn(['files', path, 'lastModifiedAt'])
    ) {
      return;
    }
    dispatch(setLastModifiedAt(lastModifiedAt, path));
    await saveSyncedFile(getState(), path);
  };
  if ((record && record.isDirty) || currentFileIsDirty(getState, path)) {
    if (record && record.isDirty && !currentFileIsDirty(getState, path)) {
      dispatch({
        type: 'SET_DIRTY',
        path,
        isDirty: true,
        localModifiedAt: record.localModifiedAt || record.updatedAt || null,
      });
    }
    if (remoteChanged) return { unsynced: true, conflict: true };
    if (!checkDirtyRemote) return { unsynced: true };
    if (!storedValidator || typeof client.getFileMetadata !== 'function') {
      return { unsynced: true, conflict: true };
    }

    try {
      const metadata = await fetchMetadata();
      if (!isCurrentRun()) return {};
      const conflict = !remoteValidatorMatches(storedValidator, client, metadata);
      await persistRemoteModificationDate(metadata);
      return {
        unsynced: true,
        conflict,
      };
    } catch (error) {
      return {
        unsynced: true,
        conflict: true,
        issue: `${path}: ${error.message || error} (kept the unsynced local copy)`,
      };
    }
  }

  const hasLocalCopy =
    loadedInMemory(getState(), path) || (record && typeof record.contents === 'string');
  let metadataValidator = null;

  if (hasLocalCopy && storedValidator && typeof client.getFileMetadata === 'function') {
    try {
      const metadata = await fetchMetadata();
      if (!isCurrentRun()) return {};
      metadataValidator = metadata && metadata.validator;
      if (remoteValidatorMatches(storedValidator, client, metadata)) {
        await persistRemoteModificationDate(metadata);
        return { usedCache: true };
      }
    } catch (error) {
      return {
        usedCache: true,
        issue: `${path}: ${error.message || error} (searched the saved copy)`,
      };
    }
  }

  if (!isCurrentRun()) return {};

  const remoteFile = await retryOnTooManyRequests(
    () => callClientMethod(client, 'getFileContentsAndMetadata', [path], retryOptions),
    retryOptions
  );
  if (!isCurrentRun()) return {};
  if (!remoteFile || typeof remoteFile.contents !== 'string') {
    throw new Error('The sync backend returned no file contents.');
  }
  if (currentFileIsDirty(getState, path)) return { unsynced: true };

  const validator = remoteValidatorRecord(client, remoteFile.remoteValidator || metadataValidator);
  const savePromise = Promise.resolve(
    dispatch(parseFile(path, remoteFile.contents, validator, remoteFile.lastModifiedAt))
  );
  pendingSearchIndexWrites.add(savePromise);
  try {
    await savePromise;
  } finally {
    pendingSearchIndexWrites.delete(savePromise);
  }
  dispatch(setLastSyncAt(addSeconds(new Date(), 5), path));
  dispatch(setDirty(false, path));
  return { downloaded: true };
};

const isActiveStatus = (status) => status === 'discovering' || status === 'indexing';

const runSearchIndex = async ({ dispatch, getState, runId, client, signal, rootPath }) => {
  const isCurrentRun = () =>
    activeSearchIndexRun === runId &&
    activeSearchIndexClient === client &&
    !(signal && signal.aborted) &&
    getState().syncBackend.get('client') === client &&
    !!getState().base.get('searchAllOrgFiles');
  const rateLimitGate = createRateLimitGate();
  let rateLimitedRequests = 0;
  const updateRateLimitProgress = () => {
    if (!isCurrentRun()) return;
    const progress = getState().org.present.getIn(['search', 'globalIndex']);
    setSearchIndexProgress(dispatch, {
      ...progress.toJS(),
      rateLimitedRequests,
    });
  };
  const gitLabBackoffMs =
    client && client.type === 'GitLab' ? DEFAULT_GITLAB_429_BACKOFF_MS : undefined;
  const retryOptions = {
    signal,
    rateLimitGate,
    // GitLab.com may omit Retry-After from its CORS-exposed headers.
    initialBackoffMs: gitLabBackoffMs,
    maxBackoffMs: gitLabBackoffMs,
    onRetry: () => {
      rateLimitedRequests += 1;
      updateRateLimitProgress();
    },
    onRetryComplete: () => {
      rateLimitedRequests = Math.max(0, rateLimitedRequests - 1);
      updateRateLimitProgress();
    },
  };

  if (!client || getState().base.get('online') === false) {
    setSearchIndexProgress(dispatch, {
      status: client ? 'offline' : 'unavailable',
      rootPath,
      completed: 0,
      total: 0,
      issueCount: 0,
      issues: [],
      unsyncedCount: 0,
      rateLimitedRequests: 0,
    });
    refreshSearchResults(dispatch, getState);
    return;
  }

  let progress = {
    status: 'discovering',
    rootPath,
    completed: 0,
    total: 0,
    issueCount: 0,
    issues: [],
    unsyncedCount: 0,
    rateLimitedRequests: 0,
  };
  setSearchIndexProgress(dispatch, progress);

  const discovery = await discoverOrgFiles(client, isCurrentRun, retryOptions, rootPath);
  if (!isCurrentRun()) return;

  let issueCount = discovery.issues.length;
  let issues = discovery.issues.slice(0, 5);
  let completed = 0;
  let unsyncedCount = 0;
  progress = {
    status: 'indexing',
    rootPath,
    completed,
    total: discovery.paths.length,
    issueCount,
    issues,
    unsyncedCount,
    rateLimitedRequests,
  };
  setSearchIndexProgress(dispatch, progress);

  let nextPathIndex = 0;
  const worker = async () => {
    while (isCurrentRun()) {
      const path = discovery.paths[nextPathIndex];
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
        });
        if (result.unsynced) unsyncedCount += 1;
        if (result.issue) {
          issueCount += 1;
          if (issues.length < 5) issues = [...issues, result.issue];
        }
      } catch (error) {
        issueCount += 1;
        if (issues.length < 5) issues = [...issues, `${path}: ${error.message || error}`];
      }

      if (!isCurrentRun()) return;
      completed += 1;
      progress = {
        status: 'indexing',
        rootPath,
        completed,
        total: discovery.paths.length,
        issueCount,
        issues,
        unsyncedCount,
        rateLimitedRequests,
      };
      setSearchIndexProgress(dispatch, progress);
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(ORG_FILE_INDEX_WORKERS, discovery.paths.length) }, () => worker())
  );
  if (!isCurrentRun()) return;

  setSearchIndexProgress(dispatch, {
    ...progress,
    status: 'complete',
    rootPath,
    completed,
    total: discovery.paths.length,
    issueCount,
    issues,
    unsyncedCount,
    rateLimitedRequests,
  });
  refreshSearchResults(dispatch, getState);
};

export const indexAllOrgFiles = (rootPath = '') => (dispatch, getState) => {
  const client = getState().syncBackend.get('client');
  const normalizedRootPath = normalizeGlobalSearchRoot(rootPath, client && client.type);
  const currentProgress = getState().org.present.getIn(['search', 'globalIndex']);
  if (
    getState().base.get('searchAllOrgFiles') &&
    getState().base.get('searchAllOrgFilesRoot', '/') !== normalizedRootPath
  ) {
    dispatch(setSearchAllOrgFiles(true, normalizedRootPath));
  }
  if (
    currentProgress &&
    isActiveStatus(currentProgress.get('status')) &&
    activeSearchIndexPromise &&
    activeSearchIndexClient === client &&
    activeSearchIndexRootPath === normalizedRootPath
  ) {
    return activeSearchIndexPromise;
  }

  const runId = ++activeSearchIndexRun;
  if (activeSearchIndexAbortController) activeSearchIndexAbortController.abort();
  const abortController = new AbortController();
  activeSearchIndexAbortController = abortController;
  activeSearchIndexClient = client;
  activeSearchIndexRootPath = normalizedRootPath;
  const promise = runSearchIndex({
    dispatch,
    getState,
    runId,
    client,
    signal: abortController.signal,
    rootPath: normalizedRootPath,
  });
  activeSearchIndexPromise = promise;
  promise.then(
    () => {
      if (activeSearchIndexPromise === promise) {
        activeSearchIndexPromise = null;
        activeSearchIndexClient = null;
        activeSearchIndexRootPath = null;
        activeSearchIndexAbortController = null;
      }
    },
    () => {
      if (activeSearchIndexPromise === promise) {
        activeSearchIndexPromise = null;
        activeSearchIndexClient = null;
        activeSearchIndexRootPath = null;
        activeSearchIndexAbortController = null;
      }
    }
  );
  return promise;
};

export const cancelGlobalSearchIndex = () => async (dispatch, getState) => {
  const orgState = getState().org && getState().org.present;
  const progress = orgState && orgState.getIn(['search', 'globalIndex']);

  if (progress && isActiveStatus(progress.get('status'))) {
    activeSearchIndexRun += 1;
    if (activeSearchIndexAbortController) activeSearchIndexAbortController.abort();
    activeSearchIndexAbortController = null;
    activeSearchIndexClient = null;
    activeSearchIndexRootPath = null;
    setSearchIndexProgress(dispatch, {
      ...progress.toJS(),
      status: 'cancelled',
      rateLimitedRequests: 0,
    });
    refreshSearchResults(dispatch, getState);
  }

  const pendingWrites = Array.from(pendingSearchIndexWrites);
  if (pendingWrites.length > 0) {
    await Promise.all(pendingWrites.map((pendingWrite) => pendingWrite.catch(() => {})));
  }
};
