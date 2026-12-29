import Store from '../store';
import { readInitialState, subscribeToChanges } from './settings_persister';
import {
  restoreBaseSettings,
  setEnableHeaderDragReordering,
  setEnableHeaderSwipeActions,
  setGitLabRequestsPerMinute,
  setOrgSyncFolderScope,
  setSearchAllOrgFiles,
  setShouldSyncAllOrgFiles,
  setShouldSyncGitLabImages,
  setShouldLiveSync,
  setShouldTapTodoToAdvance,
  setTheme,
  setVisualStyle,
} from '../actions/base';

describe('Settings persister', () => {
  let store;
  beforeEach(() => {
    const initialState = readInitialState();
    store = Store(initialState);
    subscribeToChanges(store)();
  });

  afterEach(() => {
    localStorage.clear();
  });

  test('Do not persist nonsense like like "false" for settings without default', () => {
    expect(localStorage.getItem('showClockDisplay')).not.toBe('false');
    expect(localStorage.getItem('showClockDisplay')).toBe(null);
  });

  test('Does persist given default values, for example colorScheme', () => {
    expect(localStorage.getItem('colorScheme')).toBe('OS');
  });

  describe('Boolean settings that default to true', () => {
    beforeEach(() => {
      // Avoid pushing the changed settings to a (non-existent) sync backend.
      store.dispatch(restoreBaseSettings({ shouldStoreSettingsInSyncBackend: false }));
    });

    test('Persists false to localStorage', () => {
      store.dispatch(setShouldLiveSync(false));
      subscribeToChanges(store)();
      expect(localStorage.getItem('shouldLiveSync')).toBe('false');
    });

    test('Restores false from localStorage', () => {
      localStorage.setItem('shouldLiveSync', 'false');
      expect(readInitialState().base.get('shouldLiveSync')).toBe(false);
    });

    test('Keeps false after a reload', () => {
      store.dispatch(setShouldLiveSync(false));
      subscribeToChanges(store)();
      expect(readInitialState().base.get('shouldLiveSync')).toBe(false);
    });

    test('Falls back to the default when nothing is stored', () => {
      localStorage.clear();
      expect(readInitialState().base.get('shouldLiveSync')).toBe(true);
    });
  });

  test('Keeps false after a reload for boolean settings without default', () => {
    store.dispatch(restoreBaseSettings({ shouldStoreSettingsInSyncBackend: false }));
    store.dispatch(setShouldTapTodoToAdvance(true));
    subscribeToChanges(store)();
    store.dispatch(setShouldTapTodoToAdvance(false));
    subscribeToChanges(store)();
    expect(readInitialState().base.get('shouldTapTodoToAdvance')).toBe(false);
  });

  test('global Org search is off by default and does not remember an opt-in', () => {
    expect(readInitialState().base.get('searchAllOrgFiles')).toBe(false);
    store.dispatch(restoreBaseSettings({ shouldStoreSettingsInSyncBackend: false }));
    store.dispatch(setSearchAllOrgFiles(true, '/personal'));
    subscribeToChanges(store)();

    expect(readInitialState().base.get('searchAllOrgFiles')).toBe(false);
    expect(readInitialState().base.get('searchAllOrgFilesRoot')).toBe('/');
    expect(localStorage.getItem('searchAllOrgFiles')).toBeNull();
  });

  test('keeping all remote Org files in sync is opt-in and persists', () => {
    expect(readInitialState().base.get('shouldSyncAllOrgFiles')).toBe(false);
    store.dispatch(restoreBaseSettings({ shouldStoreSettingsInSyncBackend: false }));
    store.dispatch(setShouldSyncAllOrgFiles(true));
    subscribeToChanges(store)();

    expect(readInitialState().base.get('shouldSyncAllOrgFiles')).toBe(true);
  });

  test('GitLab repository image sync is off by default and persists', () => {
    expect(readInitialState().base.get('shouldSyncGitLabImages')).toBe(false);
    store.dispatch(restoreBaseSettings({ shouldStoreSettingsInSyncBackend: false }));
    store.dispatch(setShouldSyncGitLabImages(true));
    subscribeToChanges(store)();

    expect(readInitialState().base.get('shouldSyncGitLabImages')).toBe(true);
  });

  test('persists folder sync scope separately for each backend', () => {
    store.dispatch(restoreBaseSettings({ shouldStoreSettingsInSyncBackend: false }));
    store.dispatch(
      setOrgSyncFolderScope('GitLab:project', {
        mode: 'include',
        folders: ['/notes'],
      })
    );
    subscribeToChanges(store)();

    expect(
      readInitialState().base.getIn(['orgSyncFolderScopes', 'GitLab:project']).toJS()
    ).toEqual({ mode: 'include', folders: ['/notes'] });
    expect(
      readInitialState().base.getIn(['orgSyncFolderScopes', 'WebDAV:https://example.test'])
    ).toBeUndefined();
  });

  test('GitLab API request limit defaults to 90 and persists the configured value', () => {
    expect(readInitialState().base.get('gitLabRequestsPerMinute')).toBe(90);
    store.dispatch(restoreBaseSettings({ shouldStoreSettingsInSyncBackend: false }));
    store.dispatch(setGitLabRequestsPerMinute(75));
    subscribeToChanges(store)();

    expect(readInitialState().base.get('gitLabRequestsPerMinute')).toBe(75);
  });

  describe('interface and gesture preferences', () => {
    test('defaults to Modern and the Organice One Dark palette with gestures off', () => {
      localStorage.clear();
      const initialBase = readInitialState().base;

      expect(initialBase.get('visualStyle')).toBe('Modern');
      expect(initialBase.get('theme')).toBe('One Dark (Organice)');
      expect(initialBase.get('enableHeaderSwipeActions')).toBe(false);
      expect(initialBase.get('enableHeaderDragReordering')).toBe(false);
    });

    test('persists style, theme, and enabled gesture preferences', () => {
      store.dispatch(restoreBaseSettings({ shouldStoreSettingsInSyncBackend: false }));
      store.dispatch(setVisualStyle('Legacy'));
      store.dispatch(setTheme('Solarized'));
      store.dispatch(setEnableHeaderSwipeActions(true));
      store.dispatch(setEnableHeaderDragReordering(true));
      subscribeToChanges(store)();

      const restoredBase = readInitialState().base;
      expect(restoredBase.get('visualStyle')).toBe('Legacy');
      expect(restoredBase.get('theme')).toBe('Solarized');
      expect(restoredBase.get('enableHeaderSwipeActions')).toBe(true);
      expect(restoredBase.get('enableHeaderDragReordering')).toBe(true);
    });
  });
});
