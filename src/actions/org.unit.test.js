import { Map, Set, fromJS } from 'immutable';
import { applyMiddleware, createStore } from 'redux';
import thunk from 'redux-thunk';

import rootReducer from '../reducers';
import { parseOrg } from '../lib/parse_org';
import { readInitialState } from '../util/settings_persister';
import { STATIC_FILE_PREFIX } from '../lib/org_utils';
import { removeNativeCapture } from '../lib/native_captures';
import {
  captureFromNative,
  insertCaptureFromHeader,
  insertPendingCapture,
  selectHeaderWithRawTitle,
  setPendingCapture,
  sync,
  updateHeaderTitle,
} from './org';
import { downloadFile } from './sync_backend';

jest.mock('../lib/native_captures', () => ({ removeNativeCapture: jest.fn() }));

// Sync first checks for an unsynced local copy (asynchronously) before
// fetching the file.
const flushPromises = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('org actions', () => {
  describe('sync', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    const createSyncStore = ({
      client,
      isDirty = false,
      path = '/a.org',
      storedRevision = 'rev-1',
    }) => {
      const state = readInitialState();
      state.base = state.base.set('online', true);
      state.syncBackend = state.syncBackend.set('client', client);
      state.org.present = state.org.present.set('path', path).set(
        'files',
        Map({
          [path]: parseOrg('* Main\n')
            .set('isDirty', isDirty)
            .set('lastSyncAt', new Date('2026-01-01T00:00:00.000Z'))
            .set(
              'remoteValidator',
              storedRevision
                ? fromJS({ namespace: 'GitLab:test-project', value: storedRevision })
                : null
            ),
        })
      );
      return createStore(rootReducer, state, applyMiddleware(thunk));
    };

    it('syncs the dirty file instead of falling back to the currently viewed file', async () => {
      jest.useFakeTimers();

      const client = {
        getFileContentsAndMetadata: jest.fn(() => new Promise(() => {})),
      };
      const state = {
        base: Map({
          online: true,
          isLoading: Set(),
        }),
        syncBackend: Map({ client }),
        org: {
          present: Map({
            path: '/a.org',
            files: Map({
              '/a.org': Map({ isDirty: false }),
              '/b.org': Map({ isDirty: true }),
            }),
          }),
        },
      };
      const dispatch = (action) => {
        if (typeof action === 'function') {
          action(dispatch, () => state);
        }
      };

      dispatch(sync({ successMessage: 'Item captured' }));
      await flushPromises();

      expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith('/b.org');
      expect(client.getFileContentsAndMetadata).not.toHaveBeenCalledWith('/a.org');
    });

    it('limits a manual sync to its requested file and ignores repeated clicks while loading', async () => {
      jest.useFakeTimers();
      let finishMetadata;
      const client = {
        type: 'GitLab',
        binaryCacheNamespace: 'GitLab:test-project',
        getFileMetadata: jest.fn(
          () =>
            new Promise((resolve) => {
              finishMetadata = resolve;
            })
        ),
      };
      const state = readInitialState();
      const revision = fromJS({ namespace: 'GitLab:test-project', value: 'rev-1' });
      state.base = state.base.set('online', true);
      state.syncBackend = state.syncBackend.set('client', client);
      state.org.present = state.org.present.set('path', '/a.org').set(
        'files',
        Map({
          '/a.org': parseOrg('* A\n').set('remoteValidator', revision),
          '/b.org': parseOrg('* B\n').set('remoteValidator', revision),
        })
      );
      const store = createStore(rootReducer, state, applyMiddleware(thunk));

      store.dispatch(sync({ forceAction: 'manual', path: '/a.org' }));
      store.dispatch(sync({ forceAction: 'manual', path: '/a.org' }));
      await flushPromises();

      expect(client.getFileMetadata).toHaveBeenCalledTimes(1);
      expect(client.getFileMetadata).toHaveBeenCalledWith('/a.org', {
        includeLastModifiedAt: true,
      });
      expect(client.getFileMetadata).not.toHaveBeenCalledWith('/b.org', expect.anything());

      finishMetadata({ validator: 'rev-1' });
      await flushPromises();
      expect(store.getState().base.get('isLoading').includes('/a.org')).toBe(false);
    });

    it('skips downloading a clean file when its remote revision is unchanged', async () => {
      jest.useFakeTimers();
      const client = {
        type: 'GitLab',
        binaryCacheNamespace: 'GitLab:test-project',
        getFileMetadata: jest.fn().mockResolvedValue({ validator: 'rev-1' }),
        getFileContentsAndMetadata: jest.fn(),
      };
      const path = '/unchanged-clean.org';
      const store = createSyncStore({ client, path });

      store.dispatch(sync({ path }));
      await flushPromises();

      expect(client.getFileMetadata).toHaveBeenCalledWith(path, {
        includeLastModifiedAt: true,
      });
      expect(client.getFileContentsAndMetadata).not.toHaveBeenCalled();
      expect(store.getState().base.get('isLoading').includes(path)).toBe(false);
      expect(store.getState().base.get('loadingMessage')).toBeFalsy();
    });

    it('pushes dirty edits without downloading when the remote revision is unchanged', async () => {
      jest.useFakeTimers();
      jest.spyOn(console, 'warn').mockImplementation(() => {});
      const client = {
        type: 'GitLab',
        binaryCacheNamespace: 'GitLab:test-project',
        getFileMetadata: jest
          .fn()
          .mockResolvedValueOnce({ validator: 'rev-1' })
          .mockResolvedValueOnce({ validator: 'rev-2' }),
        getFileContentsAndMetadata: jest.fn(),
        updateFile: jest.fn().mockResolvedValue(),
      };
      const path = '/unchanged-dirty.org';
      const store = createSyncStore({ client, isDirty: true, path });

      store.dispatch(sync({ path }));
      await flushPromises();

      expect(client.getFileContentsAndMetadata).not.toHaveBeenCalled();
      expect(client.updateFile).toHaveBeenCalledWith(path, expect.any(String));
      expect(store.getState().org.present.getIn(['files', path, 'isDirty'])).toBe(false);
      expect(store.getState().org.present.getIn(['files', path, 'remoteValidator', 'value'])).toBe(
        'rev-2'
      );
    });

    it('downloads the file when its remote revision changes', async () => {
      jest.useFakeTimers();
      const client = {
        type: 'GitLab',
        binaryCacheNamespace: 'GitLab:test-project',
        getFileMetadata: jest.fn().mockResolvedValue({ validator: 'rev-2' }),
        getFileContentsAndMetadata: jest.fn().mockResolvedValue({
          contents: '* Remote\n',
          lastModifiedAt: '2025-12-01T00:00:00.000Z',
          remoteValidator: 'rev-2',
        }),
      };
      const path = '/changed.org';
      const store = createSyncStore({ client, path });

      store.dispatch(sync({ path }));
      await flushPromises();

      expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith(path);
      expect(store.getState().org.present.getIn(['files', path, 'remoteValidator', 'value'])).toBe(
        'rev-2'
      );
      expect(
        store.getState().org.present.getIn(['files', path, 'headers', 0, 'titleLine', 'rawTitle'])
      ).toBe('Remote');
      expect(store.getState().org.present.getIn(['files', path, 'lastModifiedAt'])).toBe(
        '2025-12-01T00:00:00.000Z'
      );
    });

    it('saves a validator after refreshing a legacy cache without one', async () => {
      jest.useFakeTimers();
      const client = {
        type: 'GitLab',
        binaryCacheNamespace: 'GitLab:test-project',
        getFileMetadata: jest.fn(),
        getFileContentsAndMetadata: jest.fn().mockResolvedValue({
          contents: '* Main\n',
          lastModifiedAt: '2025-12-01T00:00:00.000Z',
          remoteValidator: 'rev-1',
        }),
      };
      const path = '/legacy-cache.org';
      const store = createSyncStore({ client, path, storedRevision: null });

      store.dispatch(sync({ path }));
      await flushPromises();

      expect(client.getFileMetadata).not.toHaveBeenCalled();
      expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith(path);
      expect(store.getState().org.present.getIn(['files', path, 'remoteValidator', 'value'])).toBe(
        'rev-1'
      );
    });

    it('asks about conflicts when the remote revision changes despite an older server date', async () => {
      jest.useFakeTimers();
      const client = {
        type: 'GitLab',
        binaryCacheNamespace: 'GitLab:test-project',
        getFileMetadata: jest.fn().mockResolvedValue({ validator: 'rev-2' }),
        getFileContentsAndMetadata: jest.fn().mockResolvedValue({
          contents: '* Remote\n',
          lastModifiedAt: '2025-12-01T00:00:00.000Z',
          remoteValidator: 'rev-2',
        }),
        updateFile: jest.fn(),
      };
      const path = '/changed-dirty.org';
      const store = createSyncStore({ client, isDirty: true, path });

      store.dispatch(sync({ path }));
      await flushPromises();

      expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith(path);
      expect(client.updateFile).not.toHaveBeenCalled();
      expect(store.getState().base.getIn(['activePopup', 'type'])).toBe('sync-confirmation');
    });

    it('downloads on an explicit pull of dirty edits despite a matching revision', async () => {
      jest.useFakeTimers();
      const client = {
        type: 'GitLab',
        binaryCacheNamespace: 'GitLab:test-project',
        getFileMetadata: jest.fn().mockResolvedValue({ validator: 'rev-1' }),
        getFileContentsAndMetadata: jest.fn().mockResolvedValue({
          contents: '* Remote version\n',
          lastModifiedAt: '2025-12-01T00:00:00.000Z',
          remoteValidator: 'rev-1',
        }),
        updateFile: jest.fn(),
      };
      const path = '/forced-pull.org';
      const store = createSyncStore({ client, isDirty: true, path });

      store.dispatch(sync({ path, forceAction: 'pull' }));
      await flushPromises();

      expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith(path);
      expect(client.updateFile).not.toHaveBeenCalled();
      expect(store.getState().org.present.getIn(['files', path, 'isDirty'])).toBe(false);
    });
  });

  describe('editing while a push is in progress', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('keeps the file unsynced and pushes the edits afterwards', async () => {
      jest.useFakeTimers();

      let finishPush;
      const client = {
        getFileContentsAndMetadata: jest.fn(() =>
          Promise.resolve({ contents: '* Main\n', lastModifiedAt: '2020-01-01T00:00:00.000Z' })
        ),
        updateFile: jest.fn(
          () =>
            new Promise((resolve) => {
              finishPush = resolve;
            })
        ),
      };
      const state = readInitialState();
      state.base = state.base.set('online', true);
      state.syncBackend = state.syncBackend.set('client', client);
      state.org.present = state.org.present.set('path', '/a.org').set(
        'files',
        Map({
          '/a.org': parseOrg('* Main\n')
            .set('isDirty', true)
            .set('lastSyncAt', new Date('2026-01-01T00:00:00.000Z')),
        })
      );
      const store = createStore(rootReducer, state, applyMiddleware(thunk));

      store.dispatch(sync({ path: '/a.org' }));
      await flushPromises();
      expect(client.updateFile).toHaveBeenCalledTimes(1);

      // Edit while the push is in progress, then let the push succeed.
      const headerId = store.getState().org.present.getIn(['files', '/a.org', 'headers', 0, 'id']);
      store.dispatch(updateHeaderTitle(headerId, 'Edited during push'));
      finishPush();
      await flushPromises();

      expect(store.getState().org.present.getIn(['files', '/a.org', 'isDirty'])).toBe(true);

      // The edits are pushed with the next sync.
      jest.advanceTimersByTime(3500);
      await flushPromises();
      expect(client.updateFile).toHaveBeenCalledTimes(2);
      expect(client.updateFile).toHaveBeenLastCalledWith(
        '/a.org',
        expect.stringContaining('Edited during push')
      );
    });
  });

  describe('insertPendingCapture', () => {
    it('inserts into the template target file even when another file is open', () => {
      const state = readInitialState();
      const template = fromJS({
        description: 'Inbox',
        headerPaths: ['Inbox'],
        iconName: 'inbox',
        id: 'capture-to-b',
        isAvailableInAllOrgFiles: false,
        letter: '',
        file: '/b.org',
        orgFilesWhereAvailable: ['/a.org'],
        shouldPrepend: false,
        template: '* TODO %?',
      });

      state.base = state.base.set('online', false);
      state.org.present = state.org.present
        .set('path', '/a.org')
        .set(
          'pendingCapture',
          Map({
            capturePath: '/a.org',
            captureTemplateName: 'Inbox',
            captureContent: 'Captured in B',
            customCaptureVariables: Map(),
          })
        )
        .set(
          'files',
          Map({
            '/a.org': parseOrg('* Main\n'),
            '/b.org': parseOrg('* Inbox\n'),
          })
        );
      state.capture = state.capture.set(
        'captureTemplates',
        state.capture.get('captureTemplates').push(template)
      );

      const store = createStore(rootReducer, state, applyMiddleware(thunk));

      store.dispatch(insertPendingCapture());

      const titlesInA = store
        .getState()
        .org.present.getIn(['files', '/a.org', 'headers'])
        .map((header) => header.getIn(['titleLine', 'rawTitle']))
        .toJS();
      const titlesInB = store
        .getState()
        .org.present.getIn(['files', '/b.org', 'headers'])
        .map((header) => header.getIn(['titleLine', 'rawTitle']))
        .toJS();

      expect(titlesInA).toEqual(['Main']);
      expect(titlesInB).toEqual(['Inbox', 'Captured in B']);
    });
  });

  describe('captures from the iOS app', () => {
    const inboxTemplate = (file, overrides = {}) =>
      fromJS({
        description: 'Inbox',
        headerPaths: ['Inbox'],
        iconName: 'inbox',
        id: 'inbox',
        isAvailableInAllOrgFiles: true,
        letter: '',
        file,
        orgFilesWhereAvailable: [],
        shouldPrepend: false,
        template: '* TODO %?',
        ...overrides,
      });

    const createStoreWith = ({
      template,
      isAuthenticated = true,
      path = '/open.org',
      files = Map(),
      client = null,
    }) => {
      const state = readInitialState();
      state.base = state.base.set('online', false);
      state.syncBackend = state.syncBackend
        .set('isAuthenticated', isAuthenticated)
        .set('client', client);
      state.org.present = state.org.present.set('path', path).set('files', files);
      if (template) {
        state.capture = state.capture.set(
          'captureTemplates',
          state.capture.get('captureTemplates').push(template)
        );
      }
      return createStore(rootReducer, state, applyMiddleware(thunk));
    };

    const capture = { id: 'capture-1', content: 'Buy milk', template: 'Inbox' };
    const pendingCapture = (store) => store.getState().org.present.get('pendingCapture');
    const loadingMessage = (store) => store.getState().base.get('loadingMessage');
    const titlesIn = (store, path) =>
      store
        .getState()
        .org.present.getIn(['files', path, 'headers'])
        .map((header) => header.getIn(['titleLine', 'rawTitle']))
        .toJS();

    beforeEach(() => {
      jest.useFakeTimers();
      removeNativeCapture.mockClear();
    });
    afterEach(() => jest.useRealTimers());

    describe('captureFromNative', () => {
      it('captures into the target file of the template', () => {
        const store = createStoreWith({ template: inboxTemplate('/inbox.org') });

        const failure = store.dispatch(captureFromNative({ ...capture, template: ' Inbox ' }));

        expect(failure).toBeNull();
        expect(pendingCapture(store).toJS()).toEqual({
          capturePath: '/inbox.org',
          captureTemplateName: ' Inbox ',
          captureContent: 'Buy milk',
          customCaptureVariables: {},
          nativeCaptureId: 'capture-1',
        });
      });

      it('captures into the open file when the template has no target file', () => {
        const store = createStoreWith({ template: inboxTemplate('') });

        store.dispatch(captureFromNative(capture));

        expect(pendingCapture(store).get('capturePath')).toEqual('/open.org');
      });

      it.each([
        ['no file is open', null],
        ['the sample is open', `${STATIC_FILE_PREFIX}sample`],
      ])('fails without a target file when %s', (_, path) => {
        const store = createStoreWith({ template: inboxTemplate(''), path });

        const failure = store.dispatch(captureFromNative(capture));

        expect(pendingCapture(store)).toBeFalsy();
        expect(failure).toEqual(
          'Could not capture "Buy milk": the "Inbox" capture template has no target file. Set one in the template. organice tries again the next time it is opened.'
        );
      });

      it('fails when the template is not available in its target file', () => {
        const store = createStoreWith({
          template: inboxTemplate('/inbox.org', {
            isAvailableInAllOrgFiles: false,
            orgFilesWhereAvailable: ['/other.org'],
          }),
        });

        const failure = store.dispatch(captureFromNative(capture));

        expect(pendingCapture(store)).toBeFalsy();
        expect(failure).toContain('"Buy milk"');
        expect(failure).toContain('not available in /inbox.org');
      });

      it('fails when the template does not exist', () => {
        const store = createStoreWith({ template: inboxTemplate('/inbox.org') });

        const failure = store.dispatch(captureFromNative({ ...capture, template: 'Groceries' }));

        expect(pendingCapture(store)).toBeFalsy();
        expect(failure).toContain('"Buy milk"');
        expect(failure).toContain('no capture template named "Groceries"');
      });

      it('asks to sign in first', () => {
        const store = createStoreWith({
          template: inboxTemplate('/inbox.org'),
          isAuthenticated: false,
        });

        const failure = store.dispatch(captureFromNative(capture));

        expect(pendingCapture(store)).toBeFalsy();
        expect(failure).toEqual(
          'Could not capture "Buy milk": sign in first. organice tries again the next time it is opened.'
        );
      });
    });

    describe('insertPendingCapture', () => {
      it('removes the stored capture once it is inserted', () => {
        const store = createStoreWith({
          template: inboxTemplate('/inbox.org'),
          path: '/inbox.org',
          files: Map({ '/inbox.org': parseOrg('* Inbox\n') }),
        });
        store.dispatch(captureFromNative(capture));

        store.dispatch(insertPendingCapture());

        expect(titlesIn(store, '/inbox.org')).toEqual(['Inbox', 'Buy milk']);
        expect(removeNativeCapture).toHaveBeenCalledWith('capture-1');
      });

      it('keeps the stored capture when the header path does not exist', () => {
        const store = createStoreWith({
          template: inboxTemplate('/inbox.org'),
          path: '/inbox.org',
          files: Map({ '/inbox.org': parseOrg('* Other\n') }),
        });
        store.dispatch(captureFromNative(capture));

        store.dispatch(insertPendingCapture());

        expect(titlesIn(store, '/inbox.org')).toEqual(['Other']);
        expect(removeNativeCapture).not.toHaveBeenCalled();
        expect(loadingMessage(store)).toContain('"Buy milk"');
        expect(loadingMessage(store)).toContain('header path');
      });
    });

    describe('when the target file cannot be downloaded', () => {
      const failingClient = () => ({
        getFileContents: jest.fn(() => Promise.reject(new Error('Not found'))),
        getFileContentsAndMetadata: jest.fn(() => Promise.reject(new Error('Not found'))),
      });

      it('gives up the capture, which stays stored', async () => {
        const store = createStoreWith({
          template: inboxTemplate('/inbox.org'),
          client: failingClient(),
        });
        store.dispatch(captureFromNative(capture));

        store.dispatch(downloadFile('/inbox.org'));
        await flushPromises();

        expect(pendingCapture(store)).toBeNull();
        expect(removeNativeCapture).not.toHaveBeenCalled();
        expect(loadingMessage(store)).toContain('"Buy milk"');
        expect(loadingMessage(store)).toContain('/inbox.org could not be loaded');
      });

      it('leaves URL captures alone', async () => {
        const store = createStoreWith({
          template: inboxTemplate('/inbox.org'),
          client: failingClient(),
        });
        const urlCapture = Map({
          capturePath: '/inbox.org',
          captureTemplateName: 'Inbox',
          captureContent: 'From a URL',
          customCaptureVariables: Map(),
        });
        store.dispatch(setPendingCapture(urlCapture));

        store.dispatch(downloadFile('/inbox.org'));
        await flushPromises();

        expect(pendingCapture(store)).toBe(urlCapture);
      });
    });
  });

  describe('insertCaptureFromHeader', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    it('syncs the template target file after capturing from the editor', async () => {
      jest.useFakeTimers();

      const state = readInitialState();
      const client = {
        getFileContentsAndMetadata: jest.fn(() => new Promise(() => {})),
      };
      const template = fromJS({
        description: 'Capture to target',
        headerPaths: [],
        iconName: 'inbox',
        id: 'editor-capture-to-target',
        isAvailableInAllOrgFiles: true,
        letter: '',
        file: '/target.org',
        orgFilesWhereAvailable: [],
        shouldPrepend: false,
        template: '* TODO %?',
      });
      const header = parseOrg('* TODO Captured from editor\n').get('headers').first();

      state.base = state.base.set('online', true);
      state.syncBackend = state.syncBackend.set('client', client);
      state.org.present = state.org.present.set('path', '/a.org').set(
        'files',
        Map({
          '/a.org': parseOrg('* Main\n'),
          '/target.org': parseOrg('* Target\n'),
        })
      );
      state.capture = state.capture.set(
        'captureTemplates',
        state.capture.get('captureTemplates').push(template)
      );

      const store = createStore(rootReducer, state, applyMiddleware(thunk));

      store.dispatch(insertCaptureFromHeader(template.get('id'), header, false));

      await flushPromises();

      expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith('/target.org');
      expect(client.getFileContentsAndMetadata).not.toHaveBeenCalledWith('/a.org');
    });
  });

  describe('selectHeaderWithRawTitle', () => {
    afterEach(() => jest.useRealTimers());

    const storeWithFile = () => {
      const state = readInitialState();
      state.org.present = state.org.present.setIn(
        ['files', '/todo.org'],
        parseOrg('* TODO First\n* Second :tag:\n** TODO Child\n')
      );
      return createStore(rootReducer, state, applyMiddleware(thunk));
    };

    it('opens the file and selects the header with the raw title', () => {
      jest.useFakeTimers();
      const store = storeWithFile();
      const child = store
        .getState()
        .org.present.getIn(['files', '/todo.org', 'headers'])
        .find((header) => header.getIn(['titleLine', 'rawTitle']) === 'Child');

      store.dispatch(selectHeaderWithRawTitle('/todo.org', 'Child'));
      jest.runAllTimers();

      const org = store.getState().org.present;
      expect(org.get('path')).toEqual('/todo.org');
      expect(org.getIn(['files', '/todo.org', 'selectedHeaderId'])).toEqual(child.get('id'));
    });

    it('only opens the file when the header is gone', () => {
      jest.useFakeTimers();
      const store = storeWithFile();

      store.dispatch(selectHeaderWithRawTitle('/todo.org', 'Renamed'));
      jest.runAllTimers();

      const org = store.getState().org.present;
      expect(org.get('path')).toEqual('/todo.org');
      expect(org.getIn(['files', '/todo.org', 'selectedHeaderId'])).toBeUndefined();
    });

    it('opens a file that is not loaded yet', () => {
      const store = storeWithFile();
      store.dispatch(selectHeaderWithRawTitle('/other.org', 'First'));
      expect(store.getState().org.present.get('path')).toEqual('/other.org');
    });
  });
});
