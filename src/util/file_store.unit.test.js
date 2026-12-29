/* global globalThis */
import { fromJS, List, Map } from 'immutable';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';

import * as fileStore from './file_store';
import {
  readCachedFiles,
  loadCachedFiles,
  saveFileContents,
  persistIsDirty,
  saveSyncedFile,
  saveEditedFileDebounced,
} from './file_persister';
import { parseFile as parseFileReducer } from '../reducers/org';
import { downloadFile, getDirectoryListing } from '../actions/sync_backend';
import migrateFilesToIndexedDB from '../migrations/migrate_files_to_indexeddb';
import { applyMiddleware, createStore } from 'redux';
import thunk from 'redux-thunk';
import rootReducer from '../reducers';
import { readInitialState } from './settings_persister';

const cloneForFakeIndexedDb = (value) => {
  if (value instanceof Blob) {
    return value.slice(0, value.size, value.type);
  }
  if (Array.isArray(value)) {
    return value.map(cloneForFakeIndexedDb);
  }
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, nestedValue]) => [key, cloneForFakeIndexedDb(nestedValue)])
    );
  }
  return value;
};

// jsdom may not provide structuredClone, which fake-indexeddb uses when storing.
if (typeof globalThis.structuredClone === 'undefined') {
  globalThis.structuredClone = cloneForFakeIndexedDb;
}

const readBlobAsText = (blob) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('loadend', () => resolve(reader.result));
    reader.addEventListener('error', () => reject(reader.error));
    reader.readAsText(blob);
  });

const stateWith = ({ loadedPaths = [], startupPaths = [] } = {}) => ({
  org: {
    present: fromJS({
      files: Object.fromEntries(loadedPaths.map((path) => [path, { headers: [] }])),
      fileSettings: startupPaths.map((path) => ({ path, loadOnStartup: true })),
    }),
  },
});

const setLegacyFile = (path, contents, { lastSyncAt, isDirty } = {}) => {
  localStorage.setItem('files__' + path, contents);
  const persistedFiles = JSON.parse(localStorage.getItem('persistedFiles')) || {};
  persistedFiles[path] = lastSyncAt || '2026-01-01T00:00:00.000Z';
  localStorage.setItem('persistedFiles', JSON.stringify(persistedFiles));
  if (isDirty !== undefined) {
    const dirtyFlags = JSON.parse(localStorage.getItem('isDirty')) || {};
    dirtyFlags[path] = isDirty;
    localStorage.setItem('isDirty', JSON.stringify(dirtyFlags));
  }
};

beforeEach(() => {
  // A fresh, empty database for every test.
  globalThis.indexedDB = new IDBFactory();
  fileStore.resetFileStoreConnection();
  localStorage.clear();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  fileStore.resetFileStoreConnection();
  jest.restoreAllMocks();
});

describe('file store', () => {
  test('stores and reads a record', async () => {
    await fileStore.putFileRecord({ path: '/a.org', contents: '* A', isDirty: false });

    const record = await fileStore.getFileRecord('/a.org');
    expect(record).toMatchObject({ path: '/a.org', contents: '* A', isDirty: false });
    expect(record.updatedAt).toBeTruthy();
  });

  test('stores favorites locally by backend namespace', async () => {
    await fileStore.saveFavoriteFile('GitLab:project-a', '/notes.org');
    await fileStore.saveFavoriteFile('GitLab:project-b', '/notes.org');

    expect(await fileStore.getFavoriteFiles('GitLab:project-a')).toEqual([
      expect.objectContaining({
        namespace: 'GitLab:project-a',
        path: '/notes.org',
      }),
    ]);

    await fileStore.deleteFavoriteFile('GitLab:project-a', '/notes.org');

    expect(await fileStore.getFavoriteFiles('GitLab:project-a')).toEqual([]);
    expect(await fileStore.getFavoriteFiles('GitLab:project-b')).toHaveLength(1);
  });

  test('reads selected file records in one batch', async () => {
    await fileStore.putFileRecord({ path: '/a.org', contents: '* A', isDirty: false });
    await fileStore.putFileRecord({ path: '/b.org', contents: '* B', isDirty: true });

    expect(await fileStore.getFileRecords(['/b.org', '/missing.org', '/a.org'])).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: '/a.org', isDirty: false }),
        expect.objectContaining({ path: '/b.org', isDirty: true }),
      ])
    );
  });

  test('stores binary Blobs in the cache store', async () => {
    const blob = new Blob(['image bytes'], { type: 'image/png' });
    await fileStore.putBinaryCacheRecord({ cacheKey: 'GitLab:project:/image.png', blob });

    const record = await fileStore.getBinaryCacheRecord('GitLab:project:/image.png');
    expect(record.blob.type).toBe('image/png');
    expect(await readBlobAsText(record.blob)).toBe('image bytes');
    expect(record.lastAccessedAt).toBeTruthy();
  });

  test('lists binary cache keys without loading the cached Blobs', async () => {
    await fileStore.putBinaryCacheRecord({
      cacheKey: 'GitLab:project:/image.png',
      blob: new Blob(['image bytes']),
    });

    await expect(fileStore.getAllBinaryCacheKeys()).resolves.toEqual(['GitLab:project:/image.png']);
  });

  test('summarizes binary cache size without changing access times', async () => {
    await fileStore.putBinaryCacheRecord({
      cacheKey: 'GitLab:project:/small.svg',
      blob: new Blob(['image']),
    });
    await fileStore.putBinaryCacheRecord({
      cacheKey: 'GitLab:project:/large.svg',
      blob: new Blob(['another image']),
    });
    const accessTimesBefore = (
      await fileStore.getAllBinaryCacheRecords()
    ).map(({ cacheKey, lastAccessedAt }) => [cacheKey, lastAccessedAt]);

    const summary = await fileStore.getBinaryCacheSummary();

    expect(summary).toEqual({ count: 2, totalBytes: 18 });
    expect(
      (await fileStore.getAllBinaryCacheRecords()).map(({ cacheKey, lastAccessedAt }) => [
        cacheKey,
        lastAccessedAt,
      ])
    ).toEqual(accessTimesBefore);
  });

  test('updates fields of an existing record and keeps the rest', async () => {
    await fileStore.putFileRecord({ path: '/a.org', contents: '* A', isDirty: false });

    await fileStore.updateFileRecord('/a.org', { isDirty: true });

    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({
      contents: '* A',
      isDirty: true,
    });
  });

  test('does not create a record when updating a missing one', async () => {
    await fileStore.updateFileRecord('/missing.org', { isDirty: true });
    expect(await fileStore.getFileRecord('/missing.org')).toBeUndefined();
  });

  test('deletes a clean file record but preserves one with unsynced edits', async () => {
    await fileStore.putFileRecord({ path: '/clean.org', contents: '* Clean', isDirty: false });
    await fileStore.putFileRecord({ path: '/dirty.org', contents: '* Dirty', isDirty: true });

    await expect(fileStore.deleteFileRecordIfClean('/clean.org')).resolves.toBe(true);
    await expect(fileStore.deleteFileRecordIfClean('/dirty.org')).resolves.toBe(false);
    expect(await fileStore.getFileRecord('/clean.org')).toBeUndefined();
    expect(await fileStore.getFileRecord('/dirty.org')).toMatchObject({ isDirty: true });
  });

  test('clears all records', async () => {
    await fileStore.putFileRecord({ path: '/a.org', contents: '* A' });
    await fileStore.saveFavoriteFile('GitLab:project', '/a.org');
    await fileStore.putBinaryCacheRecord({
      cacheKey: 'GitLab:project:/image.png',
      blob: new Blob(['image']),
    });
    await fileStore.clearFileStore();
    expect(await fileStore.getAllFileRecords()).toEqual([]);
    expect(await fileStore.getFavoriteFiles('GitLab:project')).toEqual([]);
    expect(await fileStore.getBinaryCacheRecord('GitLab:project:/image.png')).toBeUndefined();
  });

  test('clears only the binary cache and keeps Org files and folder listings', async () => {
    await fileStore.putFileRecord({
      path: '/notes.org',
      contents: '* Unsynced\n',
      isDirty: true,
    });
    await fileStore.putListingRecord({ path: '/', listing: [] });
    await fileStore.putBinaryCacheRecord({
      cacheKey: 'GitLab:project:/image.png',
      blob: new Blob(['image']),
    });

    await fileStore.clearBinaryCacheStore();

    expect(await fileStore.getAllBinaryCacheRecords()).toEqual([]);
    expect(await fileStore.getFileRecord('/notes.org')).toMatchObject({
      contents: '* Unsynced\n',
      isDirty: true,
    });
    expect(await fileStore.getListingRecord('/')).toMatchObject({ listing: [] });
  });
});

describe('folder listings', () => {
  const entry = (path, isDirectory = false) => ({
    id: path,
    name: path.split('/').pop(),
    isDirectory,
    path,
  });

  test('stores and reads a listing', async () => {
    await fileStore.putListingRecord({ path: '/notes', listing: [entry('/notes/a.org')] });

    const record = await fileStore.getListingRecord('/notes');
    expect(record.listing).toEqual([entry('/notes/a.org')]);
    expect(record.savedAt).toBeTruthy();
  });

  test('lists the paths available offline without reading contents', async () => {
    await fileStore.putFileRecord({ path: '/notes/a.org', contents: '* A' });
    await fileStore.putListingRecord({ path: '/notes', listing: [] });

    expect(await fileStore.getOfflinePaths()).toEqual({
      files: ['/notes/a.org'],
      folders: ['/notes'],
    });
  });

  test('clearing the store also deletes listings', async () => {
    await fileStore.putListingRecord({ path: '/notes', listing: [] });
    await fileStore.clearFileStore();
    expect(await fileStore.getListingRecord('/notes')).toBeUndefined();
  });

  test('upgrading from version 1 keeps the local copies', async () => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('organice', 1);
      request.onupgradeneeded = () =>
        request.result.createObjectStore('files', { keyPath: 'path' }).put({
          path: '/a.org',
          contents: '* A',
        });
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });

    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({ contents: '* A' });
    await fileStore.putListingRecord({ path: '', listing: [] });
    expect(await fileStore.getListingRecord('')).toBeTruthy();
  });

  test('upgrading from version 2 adds the binary cache without losing records', async () => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('organice', 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        database.createObjectStore('files', { keyPath: 'path' });
        database.createObjectStore('listings', { keyPath: 'path' });
      };
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction(['files', 'listings'], 'readwrite');
        transaction.objectStore('files').put({ path: '/a.org', contents: '* A' });
        transaction.objectStore('listings').put({ path: '/', listing: [] });
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
      request.onerror = () => reject(request.error);
    });

    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({ contents: '* A' });
    expect(await fileStore.getListingRecord('/')).toMatchObject({ listing: [] });
    await fileStore.putBinaryCacheRecord({
      cacheKey: 'GitLab:project:/image.png',
      blob: new Blob(['image']),
    });
    expect(await fileStore.getBinaryCacheRecord('GitLab:project:/image.png')).toBeTruthy();
  });

  test('upgrading from version 3 adds favorites without losing local files', async () => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.open('organice', 3);
      request.onupgradeneeded = () => {
        const database = request.result;
        database.createObjectStore('files', { keyPath: 'path' });
        database.createObjectStore('listings', { keyPath: 'path' });
        database.createObjectStore('binaryCache', { keyPath: 'cacheKey' });
      };
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction('files', 'readwrite');
        transaction.objectStore('files').put({ path: '/a.org', contents: '* A' });
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
      request.onerror = () => reject(request.error);
    });

    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({ contents: '* A' });
    await fileStore.saveFavoriteFile('GitLab:project', '/a.org');
    expect(await fileStore.getFavoriteFiles('GitLab:project')).toHaveLength(1);
  });

  describe('getDirectoryListing', () => {
    const createListingStore = ({ online, client }) => {
      const state = readInitialState();
      state.base = state.base.set('online', online);
      state.syncBackend = state.syncBackend.set('client', client);
      return createStore(rootReducer, state, applyMiddleware(thunk));
    };
    const currentListing = (store) =>
      store.getState().syncBackend.get('currentFileBrowserDirectoryListing');

    test('saves a fetched listing', async () => {
      const client = {
        getDirectoryListing: jest.fn(() =>
          Promise.resolve({ listing: fromJS([entry('/notes/a.org')]) })
        ),
      };
      const store = createListingStore({ online: true, client });

      await store.dispatch(getDirectoryListing('/notes'));
      await new Promise((resolve) => setTimeout(resolve, 50));

      expect(currentListing(store).get('offline')).toBeFalsy();
      expect((await fileStore.getListingRecord('/notes')).listing).toEqual([entry('/notes/a.org')]);
    });

    test('shows the saved listing when offline, without asking the back-end', async () => {
      await fileStore.putListingRecord({
        path: '/notes',
        listing: [entry('/notes/a.org'), entry('/notes/b.org'), entry('/notes/sub', true)],
      });
      await fileStore.putFileRecord({ path: '/notes/a.org', contents: '* A' });
      const client = { getDirectoryListing: jest.fn() };
      const store = createListingStore({ online: false, client });

      await store.dispatch(getDirectoryListing('/notes'));

      expect(client.getDirectoryListing).not.toHaveBeenCalled();
      const listing = currentListing(store);
      expect(
        listing
          .get('listing')
          .map((file) => file.get('name'))
          .toJS()
      ).toEqual(['a.org', 'b.org', 'sub']);
      expect(listing.get('hasMore')).toBe(false);
      expect(listing.getIn(['offline', 'savedAt'])).toBeTruthy();
      const availablePaths = listing.getIn(['offline', 'availablePaths']);
      expect(availablePaths.has('/notes/a.org')).toBe(true);
      expect(availablePaths.has('/notes/b.org')).toBe(false);
      expect(availablePaths.has('/notes/sub')).toBe(false);
    });

    test('falls back to the saved listing when fetching fails', async () => {
      await fileStore.putListingRecord({ path: '/notes', listing: [entry('/notes/a.org')] });
      jest.spyOn(console, 'error').mockImplementation(() => {});
      const client = {
        getDirectoryListing: jest.fn(() => Promise.reject(new Error('Network Error'))),
      };
      const store = createListingStore({ online: true, client });

      await store.dispatch(getDirectoryListing('/notes'));

      expect(currentListing(store).get('listing').size).toBe(1);
      expect(currentListing(store).getIn(['offline', 'savedAt'])).toBeTruthy();
      expect(store.getState().syncBackend.get('currentPath')).toBe('/notes');
    });

    test('reports a folder that was never visited', async () => {
      const store = createListingStore({ online: false, client: {} });

      await store.dispatch(getDirectoryListing('/never'));

      expect(currentListing(store).get('listing')).toBeNull();
      expect(currentListing(store).getIn(['offline', 'savedAt'])).toBeNull();
    });
  });
});

describe('migration from localStorage', () => {
  test('moves contents, sync time and dirty flag, then frees localStorage', async () => {
    setLegacyFile('/a.org', '* A', { lastSyncAt: '2026-05-01T00:00:00.000Z', isDirty: true });
    setLegacyFile('/b.org', '* B', { isDirty: false });

    await migrateFilesToIndexedDB();

    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({
      contents: '* A',
      isDirty: true,
      lastSyncAt: '2026-05-01T00:00:00.000Z',
    });
    expect(await fileStore.getFileRecord('/b.org')).toMatchObject({
      contents: '* B',
      isDirty: false,
    });
    expect(localStorage.getItem('files__/a.org')).toBeNull();
    expect(localStorage.getItem('files__/b.org')).toBeNull();
    expect(localStorage.getItem('persistedFiles')).toBeNull();
    expect(localStorage.getItem('isDirty')).toBeNull();
  });

  test('running it twice changes nothing', async () => {
    setLegacyFile('/a.org', '* A', { isDirty: true });

    await migrateFilesToIndexedDB();
    await migrateFilesToIndexedDB();

    expect(await fileStore.getAllFileRecords()).toHaveLength(1);
    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({
      contents: '* A',
      isDirty: true,
    });
  });

  test('an existing record wins over a leftover localStorage copy', async () => {
    await fileStore.putFileRecord({ path: '/a.org', contents: '* newer', isDirty: true });
    setLegacyFile('/a.org', '* older', { isDirty: false });

    await migrateFilesToIndexedDB();

    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({
      contents: '* newer',
      isDirty: true,
    });
    expect(localStorage.getItem('files__/a.org')).toBeNull();
  });

  test('a file that fails stays in localStorage, the others are migrated', async () => {
    setLegacyFile('/fails.org', '* unsynced edits', { isDirty: true });
    setLegacyFile('/works.org', '* B');
    const putFileRecord = fileStore.putFileRecord;
    jest
      .spyOn(fileStore, 'putFileRecord')
      .mockImplementation((record, options) =>
        record.path === '/fails.org'
          ? Promise.reject(new Error('disk full'))
          : putFileRecord(record, options)
      );

    await migrateFilesToIndexedDB();

    expect(localStorage.getItem('files__/fails.org')).toBe('* unsynced edits');
    expect(JSON.parse(localStorage.getItem('isDirty'))).toEqual({ '/fails.org': true });
    expect(await fileStore.getFileRecord('/fails.org')).toBeUndefined();
    expect(localStorage.getItem('files__/works.org')).toBeNull();
    expect(await fileStore.getFileRecord('/works.org')).toMatchObject({ contents: '* B' });
  });
});

describe('reading local copies at startup', () => {
  test('returns migrated records and files whose migration failed', async () => {
    setLegacyFile('/fails.org', '* unsynced edits', { isDirty: true });
    setLegacyFile('/works.org', '* B');
    const putFileRecord = fileStore.putFileRecord;
    jest
      .spyOn(fileStore, 'putFileRecord')
      .mockImplementation((record, options) =>
        record.path === '/fails.org'
          ? Promise.reject(new Error('disk full'))
          : putFileRecord(record, options)
      );

    const { files, fileStoreAvailable } = await readCachedFiles();

    expect(fileStoreAvailable).toBe(true);
    const byPath = Object.fromEntries(files.map((file) => [file.path, file]));
    expect(byPath['/works.org']).toMatchObject({ contents: '* B', isDirty: false });
    expect(byPath['/fails.org']).toMatchObject({ contents: '* unsynced edits', isDirty: true });
  });

  test('loads a persisted remote validator into the Org file state', async () => {
    const state = readInitialState();
    const remoteValidator = { namespace: 'GitLab:test-project', value: 'rev-123' };

    loadCachedFiles(state, [
      {
        path: '/a.org',
        contents: '* A\n',
        isDirty: false,
        lastSyncAt: '2026-01-01T00:00:00.000Z',
        remoteValidator,
      },
    ]);

    expect(state.org.present.getIn(['files', '/a.org', 'remoteValidator']).toJS()).toEqual(
      remoteValidator
    );
  });

  test('ignores offline cached file records without a path', () => {
    const state = readInitialState();

    loadCachedFiles(state, [
      { contents: '* Missing path\n', isDirty: true },
      { path: null, contents: '* Null path\n', isDirty: true },
      { path: '/valid.org', contents: '* Valid file\n', isDirty: false },
    ]);

    expect(state.org.present.get('files').has(null)).toBe(false);
    expect(state.org.present.getIn(['files', '/valid.org', 'headers']).size).toBe(1);
  });

  test('loads empty cached files and both remote and local modification timestamps', () => {
    const state = readInitialState();
    const lastModifiedAt = '2026-10-09T10:00:00.000Z';
    const localModifiedAt = '2026-10-10T11:00:00.000Z';

    loadCachedFiles(state, [
      { path: '/empty.org', contents: '', isDirty: false, lastModifiedAt },
      {
        path: '/dirty.org',
        contents: '* Local\n',
        isDirty: true,
        lastModifiedAt,
        localModifiedAt,
      },
    ]);

    expect(state.org.present.hasIn(['files', '/empty.org', 'headers'])).toBe(true);
    expect(state.org.present.getIn(['files', '/empty.org', 'lastModifiedAt'])).toBe(lastModifiedAt);
    expect(state.org.present.getIn(['files', '/dirty.org', 'lastModifiedAt'])).toBe(lastModifiedAt);
    expect(state.org.present.getIn(['files', '/dirty.org', 'localModifiedAt'])).toBe(
      localModifiedAt
    );
  });

  test('prunes fold state of files that are neither configured nor cached', async () => {
    setLegacyFile('/cached.org', '* A');
    localStorage.setItem('fileSettings', JSON.stringify([{ path: '/configured.org' }]));
    localStorage.setItem(
      'headerOpenness',
      JSON.stringify({ '/cached.org': [], '/configured.org': [], '/gone.org': [] })
    );

    await readCachedFiles();

    expect(Object.keys(JSON.parse(localStorage.getItem('headerOpenness'))).sort()).toEqual([
      '/cached.org',
      '/configured.org',
    ]);
  });
});

describe('saving local copies', () => {
  test('a downloaded file replaces the local copy of a loaded file', async () => {
    await fileStore.putFileRecord({ path: '/a.org', contents: '* old', isDirty: true });
    const remoteValidator = { namespace: 'GitLab:test-project', value: 'rev-123' };
    const lastModifiedAt = '2026-10-09T10:00:00.000Z';

    await saveFileContents(
      stateWith({ loadedPaths: ['/a.org'] }),
      '/a.org',
      '* remote',
      remoteValidator,
      lastModifiedAt
    );

    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({
      contents: '* remote',
      isDirty: false,
      remoteValidator,
      lastModifiedAt,
      localModifiedAt: null,
    });
  });

  test('never overwrites unsynced edits of a file that is not loaded', async () => {
    await fileStore.putFileRecord({ path: '/a.org', contents: '* edits', isDirty: true });

    await saveFileContents(stateWith(), '/a.org', '* remote');

    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({
      contents: '* edits',
      isDirty: true,
    });
  });

  test('persistIsDirty updates the record and a not yet migrated copy', async () => {
    await fileStore.putFileRecord({ path: '/a.org', contents: '* A', isDirty: false });
    setLegacyFile('/legacy.org', '* L', { isDirty: false });

    await persistIsDirty(true, '/a.org');
    await persistIsDirty(true, '/legacy.org');

    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({ isDirty: true });
    expect(JSON.parse(localStorage.getItem('isDirty'))).toEqual({ '/legacy.org': true });
  });

  test('a failed write never throws', async () => {
    jest.spyOn(fileStore, 'putFileRecord').mockRejectedValue(new Error('disk full'));

    await expect(
      saveFileContents(stateWith({ loadedPaths: ['/a.org'] }), '/a.org', '* A')
    ).resolves.toBeUndefined();
  });
});

describe('eviction', () => {
  test('deletes a clean record but keeps one with unsynced edits', async () => {
    await fileStore.putFileRecord({ path: '/clean.org', contents: '* A', isDirty: false });
    await fileStore.putFileRecord({ path: '/dirty.org', contents: '* B', isDirty: true });

    await fileStore.deleteFileRecordIfClean('/clean.org');
    await fileStore.deleteFileRecordIfClean('/dirty.org');

    expect(await fileStore.getFileRecord('/clean.org')).toBeUndefined();
    expect(await fileStore.getFileRecord('/dirty.org')).toMatchObject({ contents: '* B' });
  });
});

// A state with `path` loaded from `contents`.
const loadedState = (path, contents, { isDirty, lastSyncAt }) => {
  let org = fromJS({ files: {}, fileSettings: [] });
  org = parseFileReducer(org, { path, contents });
  org = org
    .setIn(['files', path, 'isDirty'], isDirty)
    .setIn(['files', path, 'lastSyncAt'], lastSyncAt);
  return { org: { present: org }, base: Map({ shouldNotIndentOnExport: false }) };
};

describe('saving edits', () => {
  test('preserves the remote validator when a locally edited file is saved', async () => {
    const path = '/a.org';
    const remoteValidator = { namespace: 'GitLab:test-project', value: 'rev-123' };
    const state = loadedState(path, '* A\n', {
      isDirty: true,
      lastSyncAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    state.org.present = state.org.present.setIn(
      ['files', path, 'remoteValidator'],
      fromJS(remoteValidator)
    );

    await saveSyncedFile(state, path);

    expect(await fileStore.getFileRecord(path)).toMatchObject({ remoteValidator });
  });

  test('a save scheduled before a push stores the state after the push', async () => {
    const path = '/a.org';
    let state = loadedState(path, '* A\n', {
      isDirty: true,
      lastSyncAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    saveEditedFileDebounced(() => state, path);
    saveEditedFileDebounced(() => state, path);

    // The push finishes before the debounced save runs.
    const pushedAt = new Date('2026-10-09T12:00:00.000Z');
    state = loadedState(path, '* A\n', { isDirty: false, lastSyncAt: pushedAt });
    await new Promise((resolve) => setTimeout(resolve, 3500));

    expect(await fileStore.getFileRecord(path)).toMatchObject({
      isDirty: false,
      lastSyncAt: pushedAt.toISOString(),
    });
  }, 10000);
});

describe('opening a file whose unsynced local copy was not loaded', () => {
  // Minimal store: runs thunks, records plain actions.
  const createStore = (client) => {
    const state = {
      org: { present: fromJS({ files: {}, fileSettings: [], path: '/other.org' }) },
      syncBackend: Map({ client }),
      base: Map({ online: true, isLoading: List() }),
    };
    const actions = [];
    const dispatch = (action) =>
      typeof action === 'function' ? action(dispatch, () => state) : actions.push(action);
    return { dispatch, actions };
  };

  test('loads the local copy instead of downloading the remote version', async () => {
    await fileStore.putFileRecord({
      path: '/a.org',
      contents: '* Unsynced edits\n',
      isDirty: true,
      lastSyncAt: '2026-01-01T00:00:00.000Z',
    });
    const client = {
      getFileContents: jest.fn(() => Promise.resolve('* Remote\n')),
      getFileContentsAndMetadata: jest.fn(() => new Promise(() => {})),
    };
    const { dispatch, actions } = createStore(client);

    dispatch(downloadFile('/a.org'));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(client.getFileContents).not.toHaveBeenCalled();
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: 'PARSE_FILE',
        path: '/a.org',
        contents: '* Unsynced edits\n',
        remoteValidator: null,
      })
    );
    expect(actions).toContainEqual(
      expect.objectContaining({
        type: 'SET_DIRTY',
        isDirty: true,
        path: '/a.org',
        localModifiedAt: expect.any(String),
      })
    );
    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({
      contents: '* Unsynced edits\n',
      isDirty: true,
    });
  });

  test('downloads as usual when the local copy has no unsynced edits', async () => {
    await fileStore.putFileRecord({ path: '/a.org', contents: '* Old\n', isDirty: false });
    const client = {
      getFileContentsAndMetadata: jest.fn(() =>
        Promise.resolve({ contents: '* Remote\n', remoteValidator: 'rev-123' })
      ),
      createFile: jest.fn(() => Promise.resolve()),
    };
    const { dispatch } = createStore(client);

    dispatch(downloadFile('/a.org'));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith('/a.org');
    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({
      remoteValidator: null,
    });
  });
});

describe('downloads with the real store', () => {
  const createRealStore = (client) => {
    const state = readInitialState();
    state.base = state.base.set('online', true);
    state.syncBackend = state.syncBackend.set('client', client);
    state.org.present = state.org.present.set('path', '/a.org');
    return createStore(rootReducer, state, applyMiddleware(thunk));
  };
  const titlesOf = (store, path) =>
    store
      .getState()
      .org.present.getIn(['files', path, 'headers'])
      .map((header) => header.getIn(['titleLine', 'rawTitle']))
      .toJS();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  // E.g. the opened file is also loaded on startup: `OrgFile` and `Entry`
  // both download it.
  test('a second download does not replace a restored unsynced copy', async () => {
    await fileStore.putFileRecord({
      path: '/a.org',
      contents: '* Unsynced edits\n',
      isDirty: true,
      lastSyncAt: '2026-01-01T00:00:00.000Z',
    });
    const client = {
      getFileContents: jest.fn(() => Promise.resolve('* Remote\n')),
      getFileContentsAndMetadata: jest.fn(() => new Promise(() => {})),
      createFile: jest.fn(() => Promise.resolve()),
    };
    const store = createRealStore(client);

    store.dispatch(downloadFile('/a.org'));
    store.dispatch(downloadFile('/a.org'));
    await wait(100);

    expect(client.getFileContents).not.toHaveBeenCalled();
    expect(titlesOf(store, '/a.org')).toEqual(['Unsynced edits']);
    expect(store.getState().org.present.getIn(['files', '/a.org', 'isDirty'])).toBe(true);
    expect(await fileStore.getFileRecord('/a.org')).toMatchObject({
      contents: '* Unsynced edits\n',
      isDirty: true,
    });
  });

  test('a download that arrives after unsynced edits were loaded does not replace them', async () => {
    let finishDownload;
    const client = {
      getFileContents: jest.fn(
        () =>
          new Promise((resolve) => {
            finishDownload = resolve;
          })
      ),
      getFileContentsAndMetadata: jest.fn(
        () =>
          new Promise((resolve) => {
            finishDownload = resolve;
          })
      ),
      createFile: jest.fn(() => Promise.resolve()),
    };
    const store = createRealStore(client);

    store.dispatch(downloadFile('/a.org'));
    await wait(50);
    expect(client.getFileContentsAndMetadata).toHaveBeenCalled();
    // Meanwhile, unsynced edits of the file are loaded.
    store.dispatch({ type: 'PARSE_FILE', path: '/a.org', contents: '* Unsynced edits\n' });
    store.dispatch({ type: 'SET_DIRTY', isDirty: true, path: '/a.org' });
    finishDownload({ contents: '* Remote\n' });
    await wait(50);

    expect(titlesOf(store, '/a.org')).toEqual(['Unsynced edits']);
    expect(store.getState().org.present.getIn(['files', '/a.org', 'isDirty'])).toBe(true);
  });

  test('coalesces concurrent remote downloads for the same file', async () => {
    let finishDownload;
    const client = {
      type: 'GitLab',
      getFileContentsAndMetadata: jest.fn(
        () =>
          new Promise((resolve) => {
            finishDownload = resolve;
          })
      ),
    };
    const store = createRealStore(client);

    const firstDownload = store.dispatch(downloadFile('/a.org'));
    const secondDownload = store.dispatch(downloadFile('/a.org'));
    await wait(50);

    expect(client.getFileContentsAndMetadata).toHaveBeenCalledTimes(1);
    finishDownload({
      contents: '* Remote\n',
      lastModifiedAt: '2026-10-09T10:00:00.000Z',
    });
    await Promise.all([firstDownload, secondDownload]);

    expect(titlesOf(store, '/a.org')).toEqual(['Remote']);
  });

  test('shows a load error when the backend throws before returning a promise', async () => {
    const client = {
      getFileContentsAndMetadata: jest.fn(() => {
        throw new Error('request setup failed');
      }),
    };
    const store = createRealStore(client);
    jest.spyOn(console, 'error').mockImplementation(() => {});

    await store.dispatch(downloadFile('/a.org'));

    expect(store.getState().org.present.get('orgFileErrorPath')).toBe('/a.org');
    expect(store.getState().org.present.get('orgFileErrorMessage')).toContain(
      'Could not load /a.org'
    );
    expect(store.getState().org.present.hasIn(['files', '/a.org', 'headers'])).toBe(false);
    expect(store.getState().base.get('isLoading').includes('/a.org')).toBe(false);
  });
});
