import React, { useEffect, useMemo, useState } from 'react';
import { connect } from 'react-redux';
import { bindActionCreators } from 'redux';

import { Link, useHistory, useLocation } from 'react-router-dom';
import { fromJS } from 'immutable';

import ActionDrawer from './components/ActionDrawer';

import './stylesheet.css';

import classNames from 'classnames';
import { format, parseISO } from 'date-fns';

import * as syncBackendActions from '../../actions/sync_backend';
import {
  deleteFavoriteFile,
  getFavoriteFiles,
  getFileRecords,
  saveFavoriteFile,
} from '../../util/file_store';
import {
  getOrgSyncFolderScope,
  isPathInOrgSyncFolderScope,
} from '../../util/org_sync_folder_scope';
import { plainRemoteValidator } from '../../util/remote_file_validator';

export const getOrgFileSyncIndicator = ({
  path,
  record,
  loadedFile,
  isAvailableOffline,
  isSyncEnabled,
  folderScope,
  syncBackendNamespace,
  loadingFilePaths,
  syncStatus,
}) => {
  const conflicts = syncStatus && syncStatus.get('conflicts');
  const issues = syncStatus && syncStatus.get('issues');
  const needsAttention =
    (conflicts && conflicts.includes(path)) ||
    (issues &&
      issues.some((issue) => {
        const message = typeof issue === 'string' ? issue : issue.get && issue.get('message');
        return message && message.startsWith(`${path}:`);
      }));
  const isDirty = !!((loadedFile && loadedFile.get('isDirty')) || (record && record.isDirty));
  const isLoading = loadingFilePaths && loadingFilePaths.includes(path);
  const recordValidator = plainRemoteValidator(record && record.remoteValidator);
  const recordMatchesBackend =
    !recordValidator || !syncBackendNamespace || recordValidator.namespace === syncBackendNamespace;
  const isCached = (!!record && recordMatchesBackend) || !!isAvailableOffline;
  const isInScope = isSyncEnabled && isPathInOrgSyncFolderScope(path, folderScope);
  const scopeDescription = !isSyncEnabled
    ? 'automatic all-file sync is off'
    : isInScope
    ? 'included in automatic all-file sync'
    : 'outside automatic all-file sync scope';

  if (needsAttention) {
    return {
      icon: 'fa-exclamation-circle',
      className: 'file-browser__sync-status--attention',
      label: `Sync needs attention; ${scopeDescription}.`,
    };
  }
  if (isLoading) {
    return {
      icon: 'fa-cloud-download-alt',
      className: 'file-browser__sync-status--syncing',
      label: `File synchronization is in progress; ${scopeDescription}.`,
    };
  }
  if (isDirty) {
    return {
      icon: 'fa-cloud-upload-alt',
      className: 'file-browser__sync-status--pending',
      label: `Local edits are waiting to sync; ${scopeDescription}.`,
    };
  }
  if (isInScope && isCached) {
    return {
      icon: 'fa-check-circle',
      className: 'file-browser__sync-status--ready',
      label: 'Cached for offline use and included in automatic sync.',
    };
  }
  if (isInScope) {
    return {
      icon: 'fa-cloud-download-alt',
      className: 'file-browser__sync-status--included',
      label: 'Included in automatic sync; not cached on this device yet.',
    };
  }
  if (isCached) {
    return {
      icon: 'fa-hdd',
      className: 'file-browser__sync-status--local',
      label: `Cached locally, but ${scopeDescription}.`,
    };
  }
  return {
    icon: 'fa-minus-circle',
    className: 'file-browser__sync-status--excluded',
    label: `Not cached for offline use; ${scopeDescription}.`,
  };
};

const sameCachedRecordSummaries = (current, next) =>
  current.size === next.size &&
  Array.from(next).every(([path, record]) => {
    const previous = current.get(path);
    return (
      previous &&
      previous.isDirty === record.isDirty &&
      JSON.stringify(previous.remoteValidator) === JSON.stringify(record.remoteValidator)
    );
  });

export const FileBrowserView = ({
  path,
  currentPath,
  listing,
  hasMore,
  isLoadingMore,
  isLoadingDirectoryListing,
  offline,
  isOnline,
  syncBackendType,
  syncBackend,
  shouldSyncAllOrgFiles = false,
  orgSyncFolderScope = { mode: 'all', folders: [] },
  syncBackendNamespace,
  orgFiles,
  loadingFilePaths,
  syncAllOrgFilesStatus,
  // INFO: This was required back when we had Google Drive support.
  // Leaving it here in case another sync backend requires it.
  // additionalSyncBackendState,
}) => {
  const location = useLocation();
  const history = useHistory();
  const isFavoritesView = new URLSearchParams(location.search).get('view') === 'favorites';
  const favoriteNamespace = syncBackendNamespace || syncBackendType || 'unknown';
  const [cachedRecords, setCachedRecords] = useState(new Map());
  const [favoriteRecords, setFavoriteRecords] = useState([]);
  const [isLoadingFavorites, setIsLoadingFavorites] = useState(true);
  const [favoriteError, setFavoriteError] = useState(null);

  // Also when coming back online, to replace a saved listing.
  useEffect(() => {
    if (!isFavoritesView) syncBackend.getDirectoryListing(path);
  }, [syncBackend, path, isOnline, isFavoritesView]);

  useEffect(() => {
    let cancelled = false;
    setIsLoadingFavorites(true);
    getFavoriteFiles(favoriteNamespace)
      .then((records) => {
        if (cancelled) return;
        setFavoriteRecords(records);
        setFavoriteError(null);
      })
      .catch((error) => {
        if (cancelled) return;
        console.warn('Could not load favorite files', error);
        setFavoriteRecords([]);
        setFavoriteError('Could not load favorites on this device.');
      })
      .finally(() => {
        if (!cancelled) setIsLoadingFavorites(false);
      });
    return () => {
      cancelled = true;
    };
  }, [favoriteNamespace]);

  const favoritePaths = useMemo(() => new Set(favoriteRecords.map((record) => record.path)), [
    favoriteRecords,
  ]);
  const favoriteListing = useMemo(
    () =>
      fromJS(
        favoriteRecords.map((record) => {
          const separatorIndex = record.path.lastIndexOf('/');
          return {
            id: record.id,
            name: record.path.substring(separatorIndex + 1),
            parentPath: record.path.substring(0, separatorIndex) || '/',
            path: record.path,
            isDirectory: false,
          };
        })
      ),
    [favoriteRecords]
  );
  const handleToggleFavorite = async (event, filePath) => {
    event.preventDefault();
    event.stopPropagation();
    const wasFavorite = favoritePaths.has(filePath);
    try {
      if (wasFavorite) {
        await deleteFavoriteFile(favoriteNamespace, filePath);
      } else {
        await saveFavoriteFile(favoriteNamespace, filePath);
      }
      const favoriteRecord = {
        id: JSON.stringify([favoriteNamespace, filePath]),
        namespace: favoriteNamespace,
        path: filePath,
        addedAt: new Date().toISOString(),
      };
      setFavoriteRecords((current) =>
        wasFavorite
          ? current.filter((record) => record.path !== filePath)
          : [favoriteRecord, ...current]
      );
      setFavoriteError(null);
    } catch (error) {
      console.warn(`Could not update favorite ${filePath}`, error);
      setFavoriteError('Could not save favorites on this device.');
    }
  };
  const handleToggleFavoritesView = () => {
    const searchParams = new URLSearchParams(location.search);
    if (isFavoritesView) {
      searchParams.delete('view');
    } else {
      searchParams.set('view', 'favorites');
    }
    const search = searchParams.toString();
    history.push({
      pathname: `/files${path}`,
      search: search ? `?${search}` : '',
    });
  };

  const listingMatchesPath = currentPath === path;
  const displayedListing = isFavoritesView ? favoriteListing : listingMatchesPath ? listing : null;
  const displayedOffline = isFavoritesView ? null : listingMatchesPath ? offline : null;
  const isLoadingCurrentDirectory =
    !isFavoritesView && isLoadingDirectoryListing && listingMatchesPath;
  const shouldShowLoadingSkeleton =
    (isFavoritesView && isLoadingFavorites) ||
    (!isFavoritesView && !displayedListing && (isLoadingCurrentDirectory || !listingMatchesPath));

  // In a saved listing, only entries with a local copy (files) or a
  // saved listing (folders) can be opened.
  const isAvailable = (file) => {
    const filePath = file.get('path');
    if (isFavoritesView) {
      return isOnline || cachedRecords.has(filePath) || !!(orgFiles && orgFiles.has(filePath));
    }
    return !displayedOffline || displayedOffline.get('availablePaths').has(filePath);
  };
  const orgFilePathsKey = JSON.stringify(
    (displayedListing || [])
      .filter((file) => /\.org$/i.test(file.get('name')))
      .map((file) => file.get('path'))
  );
  const syncStatusKey = syncAllOrgFilesStatus
    ? `${syncAllOrgFilesStatus.get('status')}:${syncAllOrgFilesStatus.get('checkedAt') || ''}`
    : '';

  useEffect(() => {
    let cancelled = false;
    const paths = JSON.parse(orgFilePathsKey);
    getFileRecords(paths)
      .then((records) => {
        if (cancelled) return;
        const nextRecords = new Map(
          records.map(({ path, isDirty, remoteValidator }) => [
            path,
            { path, isDirty, remoteValidator },
          ])
        );
        setCachedRecords((current) =>
          sameCachedRecordSummaries(current, nextRecords) ? current : nextRecords
        );
      })
      .catch(() => {
        if (!cancelled) {
          setCachedRecords((current) => (current.size ? new Map() : current));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [orgFilePathsKey, syncStatusKey]);

  const renderSyncIndicator = (file) => {
    if (!/\.org$/i.test(file.get('name'))) return null;

    const path = file.get('path');
    const indicator = getOrgFileSyncIndicator({
      path,
      record: cachedRecords.get(path),
      loadedFile: orgFiles && orgFiles.get(path),
      isAvailableOffline:
        !!displayedOffline &&
        displayedOffline.get('availablePaths') &&
        displayedOffline.get('availablePaths').has(path),
      isSyncEnabled: shouldSyncAllOrgFiles,
      folderScope: orgSyncFolderScope,
      syncBackendNamespace,
      loadingFilePaths,
      syncStatus: syncAllOrgFilesStatus,
    });

    return (
      <span
        className={`file-browser__sync-status ${indicator.className}`}
        role="img"
        aria-label={indicator.label}
        title={indicator.label}
        tabIndex={0}
      >
        <i className={`fas ${indicator.icon}`} aria-hidden="true" />
      </span>
    );
  };

  const renderFavoriteButton = (file) => {
    if (file.get('isDirectory') || !/\.org$/i.test(file.get('name'))) return null;
    const filePath = file.get('path');
    const isFavorite = favoritePaths.has(filePath);
    return (
      <button
        type="button"
        className={`file-browser__favorite-toggle${
          isFavorite ? ' file-browser__favorite-toggle--active' : ''
        }`}
        aria-label={`${isFavorite ? 'Remove' : 'Add'} ${file.get('name')} ${
          isFavorite ? 'from' : 'to'
        } favorites`}
        aria-pressed={isFavorite}
        title={`${isFavorite ? 'Remove from' : 'Add to'} favorites`}
        onClick={(event) => handleToggleFavorite(event, filePath)}
        data-testid={`favorite-toggle-${encodeURIComponent(filePath)}`}
      >
        <i className="fas fa-star" aria-hidden="true" />
      </button>
    );
  };

  const handleLoadMoreClick = () => syncBackend.loadMoreDirectoryListing();

  const getParentDirectoryPath = () => {
    switch (syncBackendType) {
      case 'Dropbox':
      case 'GitLab':
      case 'Forgejo':
      case 'WebDAV':
        const pathParts = path.split('/');
        return pathParts.slice(0, pathParts.length - 1).join('/');
      default:
        return null;
    }
  };

  const isTopLevelDirectory = path === '';

  return (
    <div className="file-browser-container">
      {isFavoritesView ? (
        <h3 className="file-browser__header">Favorites</h3>
      ) : (
        syncBackendType === 'Dropbox' && (
          <h3 className="file-browser__header">Directory: {isTopLevelDirectory ? '/' : path}</h3>
        )
      )}

      <ActionDrawer
        isFavoritesView={isFavoritesView}
        onToggleFavorites={handleToggleFavoritesView}
      />

      {isFavoritesView && !isOnline && (
        <p className="file-browser__offline-notice">
          Offline; only favorite files cached on this device can be opened.
        </p>
      )}

      {!isFavoritesView && displayedOffline && (
        <p className="file-browser__offline-notice">
          {displayedOffline.get('savedAt')
            ? `Offline; saved at ${format(
                parseISO(displayedOffline.get('savedAt')),
                'yyyy-MM-dd HH:mm:ss'
              )}.`
            : 'Offline; no saved listing for this folder.'}
        </p>
      )}

      <ul
        className="file-browser__file-list"
        aria-busy={
          isFavoritesView ? isLoadingFavorites : isLoadingCurrentDirectory || !listingMatchesPath
        }
        data-testid="file-browser-list"
      >
        {shouldShowLoadingSkeleton &&
          Array.from({ length: 4 }, (_, index) => (
            <li
              className="file-browser__file-list__skeleton"
              aria-hidden="true"
              key={`loading-${index}`}
            >
              <span />
            </li>
          ))}
        {!isFavoritesView && !isTopLevelDirectory && (
          <li className="file-browser__file-list__element">
            <Link className="file-browser__file-link" to={`/files${getParentDirectoryPath()}`}>
              <i className="fas fa-folder file-browser__file-list__icon--directory" />
              <span>..</span>
            </Link>
          </li>
        )}

        {(displayedListing || []).map((file) => {
          const isDirectory = file.get('isDirectory');
          const isBackupFile = file.get('name').endsWith('.organice-bak');
          const isOrgFile = /\.org$/i.test(file.get('name'));
          const isSettingsFile = file.get('name') === '.organice-config.json';

          const iconClass = classNames('file-browser__file-list__icon fas', {
            'fa-folder': isDirectory,
            'file-browser__file-list__icon--directory': isDirectory,
            'fa-file': !isDirectory && !isBackupFile && !isSettingsFile,
            'file-browser__file-list__icon--not-org': !isOrgFile,
            'fa-copy': isBackupFile,
            'fa-cogs': isSettingsFile,
          });

          if (!isAvailable(file)) {
            return (
              <li
                className="file-browser__file-list__element file-browser__file-list__element--unavailable"
                title="Not available offline"
                key={file.get('path')}
              >
                <i className={iconClass} />
                <span className="file-browser__file-name">{file.get('name')}</span>
                {isFavoritesView && (
                  <span className="file-browser__favorite-path">{file.get('parentPath')}</span>
                )}
                {renderSyncIndicator(file)}
                {renderFavoriteButton(file)}
                {isDirectory ? '/' : ''}
              </li>
            );
          }

          if (file.get('isDirectory')) {
            return (
              <li className="file-browser__file-list__element" key={file.get('path')}>
                <Link className="file-browser__file-link" to={`/files${file.get('path')}`}>
                  <i className={iconClass} />
                  <span>{file.get('name')}/</span>
                </Link>
              </li>
            );
          } else {
            return (
              <li
                className="file-browser__file-list__element"
                key={file.get('path')}
                title={isFavoritesView ? file.get('path') : undefined}
              >
                <Link className="file-browser__file-link" to={`/file${file.get('path')}`}>
                  <i className={iconClass} />
                  <span className="file-browser__file-name">{file.get('name')}</span>
                  {isFavoritesView && (
                    <span className="file-browser__favorite-path">{file.get('parentPath')}</span>
                  )}
                </Link>
                {renderSyncIndicator(file)}
                {renderFavoriteButton(file)}
              </li>
            );
          }
        })}

        {isFavoritesView && !isLoadingFavorites && !favoriteError && !favoriteRecords.length && (
          <li className="file-browser__empty-favorites" data-testid="favorites-empty">
            No favorite Org files yet. Star a file in the File Browser to add it.
          </li>
        )}
        {favoriteError && (
          <li className="file-browser__favorite-error" role="alert">
            {favoriteError}
          </li>
        )}

        {!isFavoritesView &&
          hasMore &&
          (isLoadingMore ? (
            <li className="file-browser__file-list__loading-more-container">
              <i className="fas fa-spinner fa-lg fa-spin" />
            </li>
          ) : (
            <li
              className="file-browser__file-list__element file-browser__file-list__element--load-more-row"
              onClick={handleLoadMoreClick}
            >
              Load more...
            </li>
          ))}
      </ul>
    </div>
  );
};

const mapStateToProps = (state) => {
  const currentFileBrowserDirectoryListing = state.syncBackend.get(
    'currentFileBrowserDirectoryListing'
  );
  const currentPath = state.syncBackend.get('currentPath');
  const client = state.syncBackend.get('client');
  return {
    offline:
      !!currentFileBrowserDirectoryListing && currentFileBrowserDirectoryListing.get('offline'),
    isOnline: state.base.get('online'),
    syncBackendType: client.type,
    syncBackendNamespace: client.binaryCacheNamespace,
    shouldSyncAllOrgFiles: state.base.get('shouldSyncAllOrgFiles') === true,
    orgSyncFolderScope: getOrgSyncFolderScope(state.base.get('orgSyncFolderScopes'), client),
    orgFiles: state.org.present.get('files'),
    loadingFilePaths: state.base.get('isLoading'),
    syncAllOrgFilesStatus: state.base.get('syncAllOrgFilesStatus'),
    currentPath,
    isLoadingDirectoryListing:
      !!state.syncBackend.get('loadingDirectoryPaths') &&
      state.syncBackend.get('loadingDirectoryPaths').includes(currentPath),
    listing: !!currentFileBrowserDirectoryListing
      ? currentFileBrowserDirectoryListing.get('listing')
      : null,
    hasMore:
      !!currentFileBrowserDirectoryListing && currentFileBrowserDirectoryListing.get('hasMore'),
    isLoadingMore:
      !!currentFileBrowserDirectoryListing &&
      currentFileBrowserDirectoryListing.get('isLoadingMore'),
    additionalSyncBackendState:
      !!currentFileBrowserDirectoryListing &&
      currentFileBrowserDirectoryListing.get('additionalSyncBackendState'),
  };
};

const mapDispatchToProps = (dispatch) => {
  return {
    syncBackend: bindActionCreators(syncBackendActions, dispatch),
  };
};

export default connect(mapStateToProps, mapDispatchToProps)(FileBrowserView);
