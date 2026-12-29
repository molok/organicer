import { Map, Set } from 'immutable';

const signOut = (state) =>
  state.set('isAuthenticated', false).set('client', null).set('loadingDirectoryPaths', Set());

const setCurrentFileBrowserDirectoryListing = (state, action) =>
  state
    .set(
      'currentFileBrowserDirectoryListing',
      Map({
        listing: action.directoryListing,
        hasMore: action.hasMore,
        additionalSyncBackendState: action.additionalSyncBackendState,
        offline: action.offline,
      })
    )
    .set('currentPath', action.path);

const setIsLoadingMoreDirectoryListing = (state, action) =>
  state
    .update('currentFileBrowserDirectoryListing', (currentFileBrowserDirectoryListing) =>
      !!currentFileBrowserDirectoryListing ? currentFileBrowserDirectoryListing : Map()
    )
    .setIn(['currentFileBrowserDirectoryListing', 'isLoadingMore'], action.isLoadingMore);

const setIsLoadingDirectoryListing = (state, action) =>
  state.update('loadingDirectoryPaths', (paths = Set()) =>
    action.isLoading ? paths.add(action.path) : paths.delete(action.path)
  );

export default (state = Map(), action) => {
  switch (action.type) {
    case 'SIGN_OUT':
      return signOut(state);
    case 'SET_CURRENT_FILE_BROWSER_DIRECTORY_LISTING':
      return setCurrentFileBrowserDirectoryListing(state, action);
    case 'SET_IS_LOADING_MORE_DIRECTORY_LISTING':
      return setIsLoadingMoreDirectoryListing(state, action);
    case 'SET_IS_LOADING_DIRECTORY_LISTING':
      return setIsLoadingDirectoryListing(state, action);
    default:
      return state;
  }
};
