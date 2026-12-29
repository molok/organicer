import { sync } from '../actions/org';
import { setDisappearingLoadingMessage } from '../actions/base';
import { saveEditedFileDebounced } from '../util/file_persister';
import { determineAffectedFiles } from '../reducers/org';

// Paths for which the user has already been warned in this session,
// so that every further edit doesn't repeat the warning.
const pathsWarnedAboutLocalSave = new Set();

const warnAboutFailedLocalSave = (store, path) => {
  if (pathsWarnedAboutLocalSave.has(path)) return;
  pathsWarnedAboutLocalSave.add(path);
  store.dispatch(
    setDisappearingLoadingMessage(
      `Could not store changes to ${path} locally. Sync before closing organice.`,
      null,
      'error'
    )
  );
};

export default (store) => (next) => (action) => {
  const hasLocalEdit = action.dirtying || (action.type === 'SET_DIRTY' && action.isDirty);
  const actionWithLocalEditTime =
    hasLocalEdit && !action.localModifiedAt
      ? { ...action, localModifiedAt: new Date().toISOString() }
      : action;

  // middleware is run before the reducer. to persist the result of the action,
  // save and sync are done in a callback so they happen after the state is changed
  setTimeout(() => {
    const state = store.getState().org.present;
    let dirtyFiles = determineAffectedFiles(state, actionWithLocalEditTime);
    if (actionWithLocalEditTime.type === 'SET_DIRTY' && actionWithLocalEditTime.isDirty) {
      const path = actionWithLocalEditTime.path || state.get('path');
      if (path && !dirtyFiles.includes(path)) {
        dirtyFiles = [...dirtyFiles, path];
      }
    }

    const onFailure = (path) => warnAboutFailedLocalSave(store, path);
    dirtyFiles.forEach((path) => saveEditedFileDebounced(store.getState, path, onFailure));

    if (store.getState().base.get('shouldLiveSync')) {
      dirtyFiles.forEach((path) => store.dispatch(sync({ shouldSuppressMessages: true, path })));
    }
  }, 0);

  return next(actionWithLocalEditTime);
};
