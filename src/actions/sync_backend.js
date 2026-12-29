import { ActionCreators } from 'redux-undo';

import { setLoadingMessage, hideLoadingMessage, clearModalStack, setIsLoading } from './base';
import {
  clearOrgFileErrorMessage,
  parseFile,
  releaseNativeCaptureForFile,
  reportFileError,
  restoreUnsyncedLocalCopy,
  setDirty,
  setLastSyncAt,
  sync,
} from './org';
import { localStorageAvailable, persistField } from '../util/settings_persister';
import {
  clearFileStore,
  getListingRecord,
  getOfflinePaths,
  putListingRecord,
} from '../util/file_store';
import { cancelGlobalSearchIndex } from './search';
import { cancelSyncAllOrgFiles, syncAllOrgFiles } from './sync_all_org_files';
import { clearInFlightBinaryFileRequests } from '../util/binary_file_cache';
import { remoteValidatorRecord } from '../util/remote_file_validator';
import { createGitlabOAuth } from '../sync_backend_clients/gitlab_sync_backend_client';
import { cancelAllNotifications } from '../lib/native_notifications';

import { addSeconds } from 'date-fns';

import _ from 'lodash';

import pathParse from 'path-parse';

import { List, Map, Set } from 'immutable';

export { cancelSyncAllOrgFiles, syncAllOrgFiles };

export const signOut = () => (dispatch, getState) => {
  const searchIndexCancellation = dispatch(cancelGlobalSearchIndex());
  const orgSyncCancellation = dispatch(cancelSyncAllOrgFiles());
  clearInFlightBinaryFileRequests();
  switch (getState().syncBackend.get('client', {}).type) {
    case 'WebDAV':
      ['Endpoint', 'Username', 'Password'].forEach((e) => {
        persistField('webdav' + e, null);
      });
      break;
    case 'Dropbox':
      // `dropboxAccessToken` is a legacy token that was relevant
      // prior to switching to OAuth 2 and PKCE. Still deleting it
      // here for a consistent state in users localStorage.
      persistField('dropboxAccessToken', null);
      persistField('dropboxRefreshToken', null);
      persistField('codeVerifier', null);
      break;
    case 'GitLab':
      persistField('gitLabProject', null);
      createGitlabOAuth().reset();
      break;
    case 'Forgejo':
      ['Domain', 'Owner', 'Repository', 'AccessToken'].forEach((e) => {
        persistField('forgejo' + e, null);
      });
      break;
    default:
  }

  persistField('authenticatedSyncService', null);

  dispatch({ type: 'SIGN_OUT' });
  dispatch(clearModalStack());
  dispatch(hideLoadingMessage());

  if (localStorageAvailable) {
    localStorage.clear();
  }
  return Promise.all([searchIndexCancellation, orgSyncCancellation])
    .catch(() => {})
    .then(() =>
      clearFileStore().catch((error) => console.warn('Could not delete local file copies', error))
    )
    .then(() => {
      // They are about the files of the account that was signed out of.
      cancelAllNotifications();
    });
};

// `offline` is set when showing a listing saved during an earlier visit
// instead of a fresh one: `Map({ savedAt, availablePaths })`. `savedAt` is
// `null` when no listing was saved. `availablePaths` are the files and
// folders that can be opened without the sync back-end.
export const setCurrentFileBrowserDirectoryListing = (
  directoryListing,
  hasMore,
  additionalSyncBackendState,
  path,
  offline = null
) => ({
  type: 'SET_CURRENT_FILE_BROWSER_DIRECTORY_LISTING',
  directoryListing,
  hasMore,
  additionalSyncBackendState,
  path,
  offline,
});

export const setIsLoadingMoreDirectoryListing = (isLoadingMore) => ({
  type: 'SET_IS_LOADING_MORE_DIRECTORY_LISTING',
  isLoadingMore,
});

const saveListing = (path, listing) =>
  putListingRecord({ path, listing: listing.toJS() }).catch((error) =>
    console.warn(`Could not save the listing of ${path}`, error)
  );

export const isAuthenticationErrorForSyncBackend = (error, clientType) => {
  const errorSummary = _.get(error, 'error.error_summary') || '';
  const status = error && error.status;
  return (
    status === 401 ||
    (clientType === 'Dropbox' && status === 400) ||
    errorSummary.includes('expired_access_token')
  );
};

// Shows the listing of `path` saved during an earlier visit. Files can
// be opened when they have a local copy or are loaded, folders when
// their listing was saved.
const showSavedListing = (path) => async (dispatch, getState) => {
  let record;
  let offlinePaths = { files: [], folders: [] };
  try {
    [record, offlinePaths] = await Promise.all([getListingRecord(path), getOfflinePaths()]);
  } catch (error) {
    console.warn(`Could not read the saved listing of ${path}`, error);
  }
  const loadedPaths = getState().org.present.get('files').keySeq();
  const availablePaths = Set(offlinePaths.files).union(offlinePaths.folders).union(loadedPaths);
  dispatch(
    setCurrentFileBrowserDirectoryListing(
      record ? List(record.listing.map((entry) => Map(entry))) : null,
      false,
      null,
      path,
      Map({ savedAt: record ? record.savedAt : null, availablePaths })
    )
  );
};

export const getDirectoryListing = (path) => (dispatch, getState) => {
  if (getState().base.get('online') === false) {
    return dispatch(showSavedListing(path));
  }

  const client = getState().syncBackend.get('client');
  if (!client) {
    return dispatch(showSavedListing(path));
  }

  dispatch(setLoadingMessage('Getting listing...'));

  return client
    .getDirectoryListing(path)
    .then(({ listing, hasMore, additionalSyncBackendState }) => {
      dispatch(
        setCurrentFileBrowserDirectoryListing(listing, hasMore, additionalSyncBackendState, path)
      );
      dispatch(hideLoadingMessage());
      saveListing(path, listing);
    })
    .catch((error) => {
      dispatch(hideLoadingMessage());
      const client = getState().syncBackend.get('client');
      const clientType = client && client.type;
      const status = (error && error.status) || 'unknown';
      const reauthorizationPending =
        clientType === 'GitLab' &&
        client.isReauthorizationPending &&
        client.isReauthorizationPending();
      if (isAuthenticationErrorForSyncBackend(error, clientType) && !reauthorizationPending) {
        console.warn(
          `${
            clientType || 'Sync backend'
          } authentication failed while listing ${path} (HTTP ${status}).`,
          error
        );
        dispatch(signOut());
      } else {
        console.error(
          `Could not get ${
            clientType || 'sync backend'
          } directory listing for ${path} (HTTP ${status}):`,
          error
        );
        return dispatch(showSavedListing(path));
      }
    });
};

export const loadMoreDirectoryListing = () => (dispatch, getState) => {
  dispatch(setIsLoadingMoreDirectoryListing(true));

  const client = getState().syncBackend.get('client');
  const path = getState().syncBackend.get('currentPath');
  const currentFileBrowserDirectoryListing = getState().syncBackend.get(
    'currentFileBrowserDirectoryListing'
  );
  return client
    .getMoreDirectoryListing(currentFileBrowserDirectoryListing.get('additionalSyncBackendState'))
    .then(({ listing, hasMore, additionalSyncBackendState }) => {
      const extendedListing = currentFileBrowserDirectoryListing.get('listing').concat(listing);
      dispatch(
        setCurrentFileBrowserDirectoryListing(
          extendedListing,
          hasMore,
          additionalSyncBackendState,
          path
        )
      );
      dispatch(setIsLoadingMoreDirectoryListing(false));
      saveListing(path, extendedListing);
    })
    .catch((error) => {
      console.error(error);
      dispatch(setIsLoadingMoreDirectoryListing(false));
    });
};

export const pushBackup = (pathOrFileId, contents) => {
  return (dispatch, getState) => {
    const client = getState().syncBackend.get('client');
    switch (client.type) {
      case 'Dropbox':
      case 'WebDAV':
        client.createFile(`${pathOrFileId}.organice-bak`, contents);
        break;
      case 'GitLab':
      case 'Forgejo':
        // No-op for git based backends, because the beauty of version control makes backup files redundant.
        break;
      default:
    }
  };
};

const hasUnsyncedEdits = (state, path) => !!state.org.present.getIn(['files', path, 'isDirty']);

const inFlightFileDownloads = new window.Map();

export const downloadFile = (path) => (dispatch, getState) => {
  if (inFlightFileDownloads.has(path)) {
    return inFlightFileDownloads.get(path);
  }

  dispatch(setLoadingMessage('Downloading file ...'));
  dispatch(setIsLoading(true, path));
  dispatch(clearOrgFileErrorMessage(path));

  const download = (async () => {
    try {
      const restored = await restoreUnsyncedLocalCopy(path)(dispatch, getState);
      if (
        restored ||
        hasUnsyncedEdits(getState(), path) ||
        getState().org.present.hasIn(['files', path, 'headers'])
      ) {
        dispatch(hideLoadingMessage());
        dispatch(setIsLoading(false, path));
        return dispatch(sync({ path }));
      }

      const client = getState().syncBackend.get('client');
      if (!client || typeof client.getFileContentsAndMetadata !== 'function') {
        throw new Error('No sync backend is available to load this file.');
      }

      const file = await client.getFileContentsAndMetadata(path);
      if (!file || typeof file.contents !== 'string') {
        throw new Error('The sync backend returned no file contents.');
      }

      dispatch(hideLoadingMessage());
      if (hasUnsyncedEdits(getState(), path)) {
        dispatch(setIsLoading(false, path));
        dispatch(sync({ path }));
        return;
      }

      dispatch(pushBackup(path, file.contents));
      await dispatch(
        parseFile(
          path,
          file.contents,
          remoteValidatorRecord(client, file.remoteValidator),
          file.lastModifiedAt
        )
      );
      dispatch(setLastSyncAt(addSeconds(new Date(), 5), path));
      dispatch(setDirty(false, path));
      dispatch(setIsLoading(false, path));
      dispatch(clearOrgFileErrorMessage(path));
      dispatch(ActionCreators.clearHistory());
    } catch (error) {
      console.error(`Downloading ${path} failed`, error);
      dispatch(hideLoadingMessage());
      dispatch(setIsLoading(false, path));
      dispatch(reportFileError(path, 'load', error));
      dispatch(releaseNativeCaptureForFile(path));
    }
  })();

  inFlightFileDownloads.set(path, download);
  return download.finally(() => {
    if (inFlightFileDownloads.get(path) === download) {
      inFlightFileDownloads.delete(path);
    }
  });
};

/**
 * @param {String} path Returns the directory name of `path`.
 */
function dirName(path) {
  return pathParse(path).dir;
}

export const createFile = (path, content) => {
  return (dispatch, getState) => {
    dispatch(setLoadingMessage(`Creating file: ${path}`));
    getState()
      .syncBackend.get('client')
      .createFile(path, content)
      .then(() => {
        dispatch(setLastSyncAt(addSeconds(new Date(), 5), path));
        dispatch(hideLoadingMessage());
        dispatch(getDirectoryListing(dirName(path)));
      })
      .catch((error) => {
        console.error(`Creating ${path} failed`, error);
        dispatch(hideLoadingMessage());
        dispatch(setIsLoading(false, path));
        dispatch(reportFileError(path, 'create', error));
      });
  };
};

export const createAttachmentFile = (path, file) => {
  return (dispatch, getState) => {
    dispatch(setLoadingMessage(`Uploading image: ${path}`));
    const client = getState().syncBackend.get('client');

    if (!client || typeof client.createAttachmentFile !== 'function') {
      dispatch(hideLoadingMessage());
      return Promise.resolve(null);
    }

    return client
      .createAttachmentFile(path, file)
      .then((uploadedPath) => {
        dispatch(hideLoadingMessage());
        return uploadedPath;
      })
      .catch((error) => {
        console.error(`Uploading image to ${path} failed`, error);
        dispatch(hideLoadingMessage());
        dispatch(reportFileError(path, 'create', error));
        return null;
      });
  };
};
