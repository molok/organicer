/* global globalThis */

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { applyMiddleware, createStore } from 'redux';
import { fromJS, List, Map } from 'immutable';
import thunk from 'redux-thunk';

import rootReducer from '../reducers';
import {
  getBinaryCacheRecord,
  getFileRecord,
  getListingRecord,
  putBinaryCacheRecord,
  resetFileStoreConnection,
  putFileRecord,
} from '../util/file_store';
import { getOrgSyncCheckpoint, saveOrgSyncCheckpoint } from '../util/org_sync_checkpoint';
import { readInitialState } from '../util/settings_persister';
import { setSearchFilterInformation } from './org';
import {
  setIsOnline,
  setOrgSyncFolderScope,
  setShouldSyncAllOrgFiles,
  setShouldSyncGitLabImages,
} from './base';
import { cancelGlobalSearchIndex, discoverOrgFiles, indexAllOrgFiles } from './search';
import { syncAllOrgFiles } from './sync_all_org_files';
import { getDirectoryListing as loadDirectoryListing } from './sync_backend';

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

const createStoreWithClient = (client) => {
  const initialState = readInitialState();
  initialState.syncBackend = Map({ client });
  initialState.base = initialState.base.set('searchAllOrgFiles', true).set('online', true);
  initialState.org.present = initialState.org.present
    .set('path', '/current.org')
    .set('fileSettings', List());
  const store = createStore(rootReducer, initialState, applyMiddleware(thunk));
  store.dispatch({ type: 'PARSE_FILE', path: '/current.org', contents: '* Current file\n' });
  store.dispatch(setSearchFilterInformation('needle', 0, 'search', true));
  return store;
};

const listing = (entries, hasMore = false, cursor = null) => ({
  listing: fromJS(entries),
  hasMore,
  additionalSyncBackendState: Map({ cursor }),
});

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  if (typeof globalThis.structuredClone === 'undefined') {
    globalThis.structuredClone = cloneForFakeIndexedDb;
  }
  resetFileStoreConnection();
  localStorage.clear();
});

afterEach(() => {
  resetFileStoreConnection();
});

describe('global Org search', () => {
  test('discovers nested .org files across listing pages and skips archives', async () => {
    const client = {
      type: 'WebDAV',
      getDirectoryListing: jest.fn((path) =>
        Promise.resolve(
          path === '/'
            ? listing(
                [
                  { path: '/first.org', isDirectory: false },
                  { path: '/notes', isDirectory: true },
                  { path: '/old.org_archive', isDirectory: false },
                ],
                true,
                'next-page'
              )
            : listing([{ path: '/notes/nested.org', isDirectory: false }])
        )
      ),
      getMoreDirectoryListing: jest
        .fn()
        .mockResolvedValue(listing([{ path: '/second.org', isDirectory: false }])),
    };

    const { paths, issues } = await discoverOrgFiles(client, undefined, {}, '', {
      saveListings: true,
    });

    expect(paths).toEqual(['/first.org', '/notes/nested.org', '/second.org']);
    expect(issues).toEqual([]);
    expect(client.getMoreDirectoryListing).toHaveBeenCalledTimes(1);
    expect(await getListingRecord('/')).toMatchObject({
      listing: expect.arrayContaining([
        { path: '/first.org', isDirectory: false },
        { path: '/notes', isDirectory: true },
        { path: '/second.org', isDirectory: false },
      ]),
    });
  });

  test('scans selected folder subtrees and caches their parent listings', async () => {
    const client = {
      type: 'WebDAV',
      getDirectoryListing: jest.fn((path) => {
        const listings = {
          '/': [
            { path: '/notes', isDirectory: true },
            { path: '/outside', isDirectory: true },
          ],
          '/notes': [
            { path: '/notes/work', isDirectory: true },
            { path: '/notes/private', isDirectory: true },
            { path: '/notes/readme.org', isDirectory: false },
          ],
          '/notes/work': [{ path: '/notes/work/today.org', isDirectory: false }],
        };
        return Promise.resolve(listing(listings[path] || []));
      }),
      getMoreDirectoryListing: jest.fn(),
    };

    const result = await discoverOrgFiles(client, undefined, {}, '/', {
      saveListings: true,
      folderScope: { mode: 'include', folders: ['/notes/work'] },
    });

    expect(result.paths).toEqual(['/notes/work/today.org']);
    expect(client.getDirectoryListing.mock.calls.map(([path]) => path)).toEqual([
      '/',
      '/notes',
      '/notes/work',
    ]);
    expect(await getListingRecord('/')).toBeTruthy();
    expect(await getListingRecord('/notes')).toBeTruthy();
    expect(await getListingRecord('/notes/work')).toBeTruthy();
    expect(await getListingRecord('/notes/private')).toBeUndefined();
  });

  test('discovers only Org files within the selected root folder', async () => {
    const client = {
      type: 'WebDAV',
      getDirectoryListing: jest.fn((path) =>
        Promise.resolve(
          path === '/personal'
            ? listing([
                { path: '/personal/dinner.org', isDirectory: false },
                { path: '/personal/desserts', isDirectory: true },
                { path: '/elsewhere/escape.org', isDirectory: false },
              ])
            : listing([{ path: '/personal/desserts/cake.org', isDirectory: false }])
        )
      ),
      getMoreDirectoryListing: jest.fn(),
    };

    const { paths, issues } = await discoverOrgFiles(client, undefined, {}, 'personal');

    expect(client.getDirectoryListing.mock.calls.map(([path]) => path)).toEqual([
      '/personal',
      '/personal/desserts',
    ]);
    expect(paths).toEqual(['/personal/desserts/cake.org', '/personal/dinner.org']);
    expect(issues).toEqual([]);
  });

  test('retries a rate-limited directory listing', async () => {
    const rateLimitError = Object.assign(new Error('rate limited'), {
      status: 429,
      retryAfter: '0',
    });
    const client = {
      type: 'WebDAV',
      getDirectoryListing: jest
        .fn()
        .mockRejectedValueOnce(rateLimitError)
        .mockResolvedValue(listing([{ path: '/after-retry.org', isDirectory: false }])),
      getMoreDirectoryListing: jest.fn(),
    };

    const { paths, issues } = await discoverOrgFiles(client);

    expect(paths).toEqual(['/after-retry.org']);
    expect(issues).toEqual([]);
    expect(client.getDirectoryListing).toHaveBeenCalledTimes(2);
  });

  test('downloads and searches a nested Org file that was never opened', async () => {
    const client = {
      type: 'WebDAV',
      binaryCacheNamespace: 'WebDAV:test',
      getDirectoryListing: jest.fn((path) =>
        Promise.resolve(
          path === '/'
            ? listing([{ path: '/notes', isDirectory: true }])
            : listing([{ path: '/notes/unopened.org', isDirectory: false }])
        )
      ),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn().mockResolvedValue({
        contents: '* Needle from unopened note\n',
        lastModifiedAt: '2026-01-01T00:00:00.000Z',
        remoteValidator: 'etag-1',
      }),
    };
    const store = createStoreWithClient(client);

    await store.dispatch(indexAllOrgFiles('notes'));

    expect(client.getDirectoryListing).toHaveBeenCalledWith('/notes');
    expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith('/notes/unopened.org');
    expect(client.getFileMetadata).not.toHaveBeenCalled();
    expect(
      store
        .getState()
        .org.present.getIn(['search', 'filteredHeaders', '/notes/unopened.org'])
        .map((header) => header.getIn(['titleLine', 'rawTitle']))
        .toJS()
    ).toEqual(['Needle from unopened note']);
    expect(
      store.getState().org.present.getIn(['search', 'filteredHeaders']).has('/current.org')
    ).toBe(false);
    expect(store.getState().org.present.getIn(['search', 'globalIndex', 'status'])).toBe(
      'complete'
    );
    expect(store.getState().org.present.getIn(['search', 'globalIndex', 'rootPath'])).toBe(
      '/notes'
    );
  });

  test('retries a rate-limited file download and indexes the result', async () => {
    const client = {
      type: 'WebDAV',
      getDirectoryListing: jest
        .fn()
        .mockResolvedValue(listing([{ path: '/retry.org', isDirectory: false }])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new Error('rate limited'), {
            response: { status: 429, headers: { 'retry-after': '0' } },
          })
        )
        .mockResolvedValue({
          contents: '* Needle after retry\n',
          lastModifiedAt: '2026-01-01T00:00:00.000Z',
          remoteValidator: 'etag-retry',
        }),
    };
    const store = createStoreWithClient(client);

    await store.dispatch(indexAllOrgFiles());

    expect(client.getFileContentsAndMetadata).toHaveBeenCalledTimes(2);
    expect(store.getState().org.present.hasIn(['files', '/retry.org', 'headers'])).toBe(true);
    expect(store.getState().org.present.getIn(['search', 'globalIndex', 'issueCount'])).toBe(0);
  });

  test('retries a rate-limited metadata check and still reuses an unchanged cached file', async () => {
    await putFileRecord({
      path: '/metadata-retry.org',
      contents: '* Needle from cache\n',
      isDirty: false,
      lastSyncAt: '2026-01-01T00:00:00.000Z',
      remoteValidator: { namespace: 'WebDAV:test', value: 'etag-1' },
    });
    const client = {
      type: 'WebDAV',
      binaryCacheNamespace: 'WebDAV:test',
      getDirectoryListing: jest
        .fn()
        .mockResolvedValue(listing([{ path: '/metadata-retry.org', isDirectory: false }])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest
        .fn()
        .mockRejectedValueOnce(
          Object.assign(new Error('rate limited'), { status: 429, retryAfter: '0' })
        )
        .mockResolvedValue({ validator: 'etag-1' }),
      getFileContentsAndMetadata: jest.fn(),
    };
    const store = createStoreWithClient(client);

    await store.dispatch(indexAllOrgFiles());

    expect(client.getFileMetadata).toHaveBeenCalledTimes(2);
    expect(client.getFileContentsAndMetadata).not.toHaveBeenCalled();
    expect(store.getState().org.present.getIn(['search', 'globalIndex', 'issueCount'])).toBe(0);
  });

  test('reuses cached content when the remote validator is unchanged', async () => {
    await putFileRecord({
      path: '/saved.org',
      contents: '* Needle from cache\n',
      isDirty: false,
      lastSyncAt: '2026-01-01T00:00:00.000Z',
      remoteValidator: { namespace: 'WebDAV:test', value: 'etag-1' },
    });
    const client = {
      type: 'WebDAV',
      binaryCacheNamespace: 'WebDAV:test',
      getDirectoryListing: jest
        .fn()
        .mockResolvedValue(listing([{ path: '/saved.org', isDirectory: false }])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn().mockResolvedValue({ validator: 'etag-1' }),
      getFileContentsAndMetadata: jest.fn(),
    };
    const store = createStoreWithClient(client);

    await store.dispatch(indexAllOrgFiles());

    expect(client.getFileMetadata).toHaveBeenCalledWith('/saved.org');
    expect(client.getFileContentsAndMetadata).not.toHaveBeenCalled();
    expect(
      store
        .getState()
        .org.present.getIn(['search', 'filteredHeaders', '/saved.org'])
        .first()
        .getIn(['titleLine', 'rawTitle'])
    ).toBe('Needle from cache');
  });

  test('continues indexing after one remote file fails', async () => {
    const client = {
      type: 'WebDAV',
      binaryCacheNamespace: 'WebDAV:test',
      getDirectoryListing: jest.fn().mockResolvedValue(
        listing([
          { path: '/broken.org', isDirectory: false },
          { path: '/good.org', isDirectory: false },
        ])
      ),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn((path) =>
        path === '/broken.org'
          ? Promise.reject(new Error('network unavailable'))
          : Promise.resolve({
              contents: '* Needle from good file\n',
              lastModifiedAt: '2026-01-01T00:00:00.000Z',
              remoteValidator: 'etag-good',
            })
      ),
    };
    const store = createStoreWithClient(client);

    await store.dispatch(indexAllOrgFiles());

    expect(store.getState().org.present.getIn(['search', 'globalIndex', 'completed'])).toBe(2);
    expect(store.getState().org.present.getIn(['search', 'globalIndex', 'issueCount'])).toBe(1);
    expect(store.getState().org.present.hasIn(['files', '/good.org', 'headers'])).toBe(true);
    expect(store.getState().org.present.hasIn(['files', '/broken.org', 'headers'])).toBe(false);
    expect(
      client.getFileContentsAndMetadata.mock.calls.filter(([path]) => path === '/broken.org')
    ).toHaveLength(1);
  });

  test('keeps an unsynced local copy and does not fetch over it', async () => {
    await putFileRecord({
      path: '/dirty.org',
      contents: '* Needle from unsynced local copy\n',
      isDirty: true,
      lastSyncAt: '2026-01-01T00:00:00.000Z',
      remoteValidator: { namespace: 'WebDAV:test', value: 'etag-old' },
    });
    const client = {
      type: 'WebDAV',
      binaryCacheNamespace: 'WebDAV:test',
      getDirectoryListing: jest
        .fn()
        .mockResolvedValue(listing([{ path: '/dirty.org', isDirectory: false }])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn(),
    };
    const store = createStoreWithClient(client);

    await store.dispatch(indexAllOrgFiles());

    expect(client.getFileMetadata).not.toHaveBeenCalled();
    expect(client.getFileContentsAndMetadata).not.toHaveBeenCalled();
    expect(
      store
        .getState()
        .org.present.getIn(['search', 'filteredHeaders', '/dirty.org'])
        .first()
        .getIn(['titleLine', 'rawTitle'])
    ).toBe('Needle from unsynced local copy');
    expect(store.getState().org.present.getIn(['search', 'globalIndex', 'unsyncedCount'])).toBe(1);
  });

  test('cancels an in-flight scan without parsing a late response', async () => {
    let resolveFileRequest;
    let notifyFileRequestStarted;
    const fileRequestStarted = new Promise((resolve) => {
      notifyFileRequestStarted = resolve;
    });
    const client = {
      type: 'WebDAV',
      getDirectoryListing: jest
        .fn()
        .mockResolvedValue(listing([{ path: '/slow.org', isDirectory: false }])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn(
        () =>
          new Promise((resolve) => {
            resolveFileRequest = resolve;
            notifyFileRequestStarted();
          })
      ),
    };
    const store = createStoreWithClient(client);
    const scan = store.dispatch(indexAllOrgFiles());
    await fileRequestStarted;

    store.dispatch(cancelGlobalSearchIndex());
    resolveFileRequest({
      contents: '* Needle from late response\n',
      lastModifiedAt: '2026-01-01T00:00:00.000Z',
      remoteValidator: 'etag-slow',
    });
    await scan;

    expect(store.getState().org.present.getIn(['search', 'globalIndex', 'status'])).toBe(
      'cancelled'
    );
    expect(store.getState().org.present.hasIn(['files', '/slow.org', 'headers'])).toBe(false);
  });
});

describe('keep all Org files synchronized', () => {
  const enableAutomaticSync = (store) => store.dispatch(setShouldSyncAllOrgFiles(true));

  test('applies a changed include scope with a full scan and preserves out-of-scope cache', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-1' }),
      getRepositoryChanges: jest.fn(),
      getDirectoryListing: jest.fn((path) => {
        const listings = {
          '/': [
            { path: '/notes', isDirectory: true },
            { path: '/archive', isDirectory: true },
          ],
          '/notes': [
            { path: '/notes/selected', isDirectory: true },
            { path: '/notes/unselected', isDirectory: true },
          ],
          '/notes/selected': [{ path: '/notes/selected/current.org', isDirectory: false }],
        };
        return Promise.resolve(listing(listings[path] || []));
      }),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn().mockResolvedValue({
        contents: '* Current selection\n',
        lastModifiedAt: '2026-01-02T00:00:00.000Z',
        remoteValidator: 'current-commit',
      }),
    };
    const store = createStoreWithClient(client);
    saveOrgSyncCheckpoint(client, {
      branch: 'main',
      sha: 'head-1',
      scopeKey: 'all',
      offlineListingCacheVersion: 1,
      fileModificationMetadataVersion: 1,
    });
    store.dispatch(
      setOrgSyncFolderScope('GitLab:test-project', {
        mode: 'include',
        folders: ['/notes/selected'],
      })
    );
    await putFileRecord({
      path: '/notes/selected/old.org',
      contents: '* Removed in this folder\n',
      isDirty: false,
      remoteValidator: { namespace: 'GitLab:test-project', value: 'old' },
    });
    await putFileRecord({
      path: '/archive/clean.org',
      contents: '* Outside scope\n',
      isDirty: false,
      remoteValidator: { namespace: 'GitLab:test-project', value: 'outside' },
    });
    await putFileRecord({
      path: '/archive/dirty.org',
      contents: '* Local edit outside scope\n',
      isDirty: true,
      remoteValidator: { namespace: 'GitLab:test-project', value: 'dirty' },
    });
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getRepositoryChanges).not.toHaveBeenCalled();
    expect(client.getDirectoryListing.mock.calls.map(([path]) => path)).toEqual([
      '/',
      '/notes',
      '/notes/selected',
    ]);
    expect(client.getFileContentsAndMetadata).toHaveBeenCalledTimes(1);
    expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith('/notes/selected/current.org', {
      signal: expect.any(AbortSignal),
    });
    expect(await getFileRecord('/notes/selected/old.org')).toBeUndefined();
    expect(await getFileRecord('/archive/clean.org')).toMatchObject({
      contents: '* Outside scope\n',
    });
    expect(await getFileRecord('/archive/dirty.org')).toMatchObject({
      contents: '* Local edit outside scope\n',
      isDirty: true,
    });
    expect(getOrgSyncCheckpoint(client)).toMatchObject({
      sha: 'head-1',
      scopeKey: '{"mode":"include","folders":["/notes/selected"]}',
    });
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'message'])).toContain(
      'in selected folders'
    );
  });

  test('backfills offline folder listings for an existing GitLab checkpoint', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-1' }),
      getRepositoryChanges: jest.fn(),
      getDirectoryListing: jest
        .fn()
        .mockResolvedValue(listing([{ path: '/legacy.org', isDirectory: false }])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn().mockResolvedValue({
        validator: 'file-commit-1',
        lastModifiedAt: '2026-10-09T10:00:00.000Z',
      }),
      getFileContentsAndMetadata: jest.fn(),
    };
    await putFileRecord({
      path: '/legacy.org',
      contents: '* Previously synchronized\n',
      isDirty: false,
      remoteValidator: { namespace: 'GitLab:test-project', value: 'file-commit-1' },
    });
    const store = createStoreWithClient(client);
    saveOrgSyncCheckpoint(client, { branch: 'main', sha: 'head-1' });
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getRepositoryChanges).not.toHaveBeenCalled();
    expect(client.getDirectoryListing).toHaveBeenCalledWith('/', {
      signal: expect.any(AbortSignal),
    });
    expect(client.getFileMetadata).toHaveBeenCalledWith('/legacy.org', {
      includeLastModifiedAt: true,
      signal: expect.any(AbortSignal),
    });
    expect(client.getFileContentsAndMetadata).not.toHaveBeenCalled();
    expect(await getFileRecord('/legacy.org')).toMatchObject({
      contents: '* Previously synchronized\n',
      lastModifiedAt: '2026-10-09T10:00:00.000Z',
    });
    expect(await getListingRecord('/')).toMatchObject({
      listing: [{ path: '/legacy.org', isDirectory: false }],
    });
    expect(getOrgSyncCheckpoint(client)).toMatchObject({
      sha: 'head-1',
      offlineListingCacheVersion: 1,
      fileModificationMetadataVersion: 1,
    });
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'message'])).toContain(
      'file contents were not rechecked'
    );
  });

  test('backfills cached GitLab commit dates without downloading file contents', async () => {
    const lastModifiedAt = '2026-10-09T10:00:00.000Z';
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-1' }),
      getRepositoryChanges: jest.fn(),
      getDirectoryListing: jest.fn(),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn().mockResolvedValue({
        validator: 'file-commit-1',
        lastModifiedAt,
      }),
      getFileContentsAndMetadata: jest.fn(),
    };
    await putFileRecord({
      path: '/cached.org',
      contents: '* Cached note\n',
      isDirty: false,
      remoteValidator: { namespace: 'GitLab:test-project', value: 'file-commit-1' },
    });
    const store = createStoreWithClient(client);
    saveOrgSyncCheckpoint(client, {
      branch: 'main',
      sha: 'head-1',
      offlineListingCacheVersion: 1,
    });
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getRepositoryChanges).not.toHaveBeenCalled();
    expect(client.getDirectoryListing).not.toHaveBeenCalled();
    expect(client.getFileMetadata).toHaveBeenCalledWith('/cached.org', {
      includeLastModifiedAt: true,
      signal: expect.any(AbortSignal),
    });
    expect(client.getFileContentsAndMetadata).not.toHaveBeenCalled();
    expect(await getFileRecord('/cached.org')).toMatchObject({ lastModifiedAt });
    expect(store.getState().org.present.getIn(['files', '/cached.org', 'lastModifiedAt'])).toBe(
      lastModifiedAt
    );
    expect(getOrgSyncCheckpoint(client)).toMatchObject({
      fileModificationMetadataVersion: 1,
    });
  });

  test('skips discovery and per-file checks when the GitLab branch head is unchanged', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-1' }),
      getRepositoryChanges: jest.fn(),
      getDirectoryListing: jest.fn(),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn(),
    };
    const store = createStoreWithClient(client);
    saveOrgSyncCheckpoint(client, {
      branch: 'main',
      sha: 'head-1',
      offlineListingCacheVersion: 1,
      fileModificationMetadataVersion: 1,
    });
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getRepositorySnapshot).toHaveBeenCalledTimes(1);
    expect(client.getRepositoryChanges).not.toHaveBeenCalled();
    expect(client.getDirectoryListing).not.toHaveBeenCalled();
    expect(client.getFileMetadata).not.toHaveBeenCalled();
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'status'])).toBe('up-to-date');
  });

  test('uses GitLab compare paths instead of listing the whole repository', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-2' }),
      getRepositoryChanges: jest.fn().mockResolvedValue({
        complete: true,
        changes: [
          { path: '/notes/changed.org', deleted: false },
          { path: '/archive/ignored.org', deleted: false },
        ],
      }),
      getDirectoryListing: jest.fn().mockResolvedValue(listing([])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn().mockResolvedValue({
        contents: '* Updated note\n',
        lastModifiedAt: '2026-01-02T00:00:00.000Z',
        remoteValidator: 'commit-2',
      }),
    };
    const store = createStoreWithClient(client);
    store.dispatch(
      setOrgSyncFolderScope('GitLab:test-project', {
        mode: 'exclude',
        folders: ['/archive'],
      })
    );
    saveOrgSyncCheckpoint(client, {
      branch: 'main',
      sha: 'head-1',
      scopeKey: '{"mode":"exclude","folders":["/archive"]}',
      offlineListingCacheVersion: 1,
    });
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getRepositoryChanges).toHaveBeenCalledWith('head-1', 'head-2', {
      signal: expect.any(AbortSignal),
    });
    expect(client.getDirectoryListing.mock.calls.map(([path]) => path)).toEqual(['/', '/notes']);
    expect(await getListingRecord('/')).toMatchObject({ listing: [] });
    expect(await getListingRecord('/notes')).toMatchObject({ listing: [] });
    expect(client.getFileContentsAndMetadata).toHaveBeenCalledTimes(1);
    expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith('/notes/changed.org', {
      signal: expect.any(AbortSignal),
    });
    expect(getOrgSyncCheckpoint(client)).toMatchObject({ branch: 'main', sha: 'head-2' });
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'status'])).toBe('complete');
  });

  test('saves traversed folder listings so synchronized files can be browsed offline', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-1' }),
      getRepositoryChanges: jest.fn(),
      getDirectoryListing: jest.fn((path) =>
        Promise.resolve(
          path === '/'
            ? listing([{ path: '/notes', isDirectory: true }])
            : path === '/notes'
            ? listing([{ path: '/notes/deep', isDirectory: true }])
            : listing([{ path: '/notes/deep/offline.org', isDirectory: false }])
        )
      ),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn().mockResolvedValue({
        contents: '* Available offline\n',
        lastModifiedAt: '2026-01-01T00:00:00.000Z',
        remoteValidator: 'file-commit-1',
      }),
    };
    const store = createStoreWithClient(client);
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(await getListingRecord('/')).toMatchObject({
      listing: [{ path: '/notes', isDirectory: true }],
    });
    expect(await getListingRecord('/notes')).toMatchObject({
      listing: [{ path: '/notes/deep', isDirectory: true }],
    });
    expect(await getListingRecord('/notes/deep')).toMatchObject({
      listing: [{ path: '/notes/deep/offline.org', isDirectory: false }],
    });

    store.dispatch(setIsOnline(false));
    await store.dispatch(loadDirectoryListing('/'));
    await store.dispatch(loadDirectoryListing('/notes'));
    await store.dispatch(loadDirectoryListing('/notes/deep'));

    const offlineListing = store.getState().syncBackend.get('currentFileBrowserDirectoryListing');
    expect(offlineListing.getIn(['offline', 'savedAt'])).toBeTruthy();
    expect(offlineListing.getIn(['offline', 'availablePaths']).has('/notes/deep/offline.org')).toBe(
      true
    );
  });

  test('keeps a dirty file and does not advance the checkpoint after a remote conflict', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-2' }),
      getRepositoryChanges: jest.fn().mockResolvedValue({
        complete: true,
        changes: [{ path: '/notes/dirty.org', deleted: false }],
      }),
      getDirectoryListing: jest.fn().mockResolvedValue(listing([])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn(),
    };
    const store = createStoreWithClient(client);
    saveOrgSyncCheckpoint(client, {
      branch: 'main',
      sha: 'head-1',
      offlineListingCacheVersion: 1,
    });
    await putFileRecord({
      path: '/notes/dirty.org',
      contents: '* Local edit\n',
      isDirty: true,
      lastSyncAt: '2026-01-01T00:00:00.000Z',
      remoteValidator: { namespace: 'GitLab:test-project', value: 'old-commit' },
    });
    expect(getOrgSyncCheckpoint(client)).toMatchObject({ branch: 'main', sha: 'head-1' });
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getFileMetadata).not.toHaveBeenCalled();
    expect(client.getFileContentsAndMetadata).not.toHaveBeenCalled();
    expect(client.getRepositoryChanges).toHaveBeenCalledTimes(1);
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'total'])).toBe(1);
    expect(store.getState().base.get('syncAllOrgFilesStatus').toJS()).toMatchObject({
      status: 'attention',
      conflictCount: 1,
    });
    expect(getOrgSyncCheckpoint(client)).toMatchObject({ branch: 'main', sha: 'head-1' });
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'conflicts'])).toContain(
      '/notes/dirty.org'
    );
  });

  test('keeps the old checkpoint if the GitLab branch moves during reconciliation', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest
        .fn()
        .mockResolvedValueOnce({ branch: 'main', sha: 'head-2' })
        .mockResolvedValueOnce({ branch: 'main', sha: 'head-3' }),
      getRepositoryChanges: jest.fn().mockResolvedValue({
        complete: true,
        changes: [{ path: '/notes/changed.org', deleted: false }],
      }),
      getDirectoryListing: jest.fn().mockResolvedValue(listing([])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn().mockResolvedValue({
        contents: '* Updated note\n',
        lastModifiedAt: '2026-01-02T00:00:00.000Z',
        remoteValidator: 'commit-2',
      }),
    };
    const store = createStoreWithClient(client);
    saveOrgSyncCheckpoint(client, {
      branch: 'main',
      sha: 'head-1',
      offlineListingCacheVersion: 1,
    });
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getRepositorySnapshot).toHaveBeenCalledTimes(2);
    expect(client.getRepositoryChanges).toHaveBeenCalledTimes(2);
    expect(getOrgSyncCheckpoint(client)).toMatchObject({ branch: 'main', sha: 'head-1' });
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'status'])).toBe('attention');
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'message'])).toContain(
      'branch changed during synchronization'
    );
  });

  test('advances the checkpoint when only non-Org settings change during synchronization', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest
        .fn()
        .mockResolvedValueOnce({ branch: 'main', sha: 'head-1' })
        .mockResolvedValueOnce({ branch: 'main', sha: 'head-2' }),
      getRepositoryChanges: jest.fn().mockResolvedValue({ complete: true, changes: [] }),
      getDirectoryListing: jest.fn().mockResolvedValue(listing([])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn(),
    };
    const store = createStoreWithClient(client);
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getRepositoryChanges).toHaveBeenCalledWith('head-1', 'head-2', {
      signal: expect.any(AbortSignal),
    });
    expect(getOrgSyncCheckpoint(client)).toMatchObject({ branch: 'main', sha: 'head-2' });
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'status'])).toBe('up-to-date');
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'checkpointSaved'])).toBe(true);
  });

  test('falls back to a full scan when GitLab comparison is incomplete', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-2' }),
      getRepositoryChanges: jest.fn().mockResolvedValue({ complete: false, changes: [] }),
      getDirectoryListing: jest
        .fn()
        .mockResolvedValue(listing([{ path: '/notes/full.org', isDirectory: false }])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn().mockResolvedValue({
        contents: '* Full scan fallback\n',
        lastModifiedAt: '2026-01-02T00:00:00.000Z',
        remoteValidator: 'commit-2',
      }),
    };
    const store = createStoreWithClient(client);
    saveOrgSyncCheckpoint(client, {
      branch: 'main',
      sha: 'head-1',
      offlineListingCacheVersion: 1,
    });
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getDirectoryListing).toHaveBeenCalledWith('/', {
      signal: expect.any(AbortSignal),
    });
    expect(client.getFileContentsAndMetadata).toHaveBeenCalledWith('/notes/full.org', {
      signal: expect.any(AbortSignal),
    });
    expect(getOrgSyncCheckpoint(client)).toMatchObject({ branch: 'main', sha: 'head-2' });
  });

  test('falls back to a full scan when GitLab cannot compare the saved commit', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-2' }),
      getRepositoryChanges: jest.fn().mockRejectedValue(new Error('saved commit is unavailable')),
      getDirectoryListing: jest
        .fn()
        .mockResolvedValue(listing([{ path: '/notes/full.org', isDirectory: false }])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn().mockResolvedValue({
        contents: '* Full scan after compare error\n',
        lastModifiedAt: '2026-01-02T00:00:00.000Z',
        remoteValidator: 'commit-2',
      }),
    };
    const store = createStoreWithClient(client);
    saveOrgSyncCheckpoint(client, {
      branch: 'main',
      sha: 'head-1',
      offlineListingCacheVersion: 1,
    });
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(client.getDirectoryListing).toHaveBeenCalledWith('/', {
      signal: expect.any(AbortSignal),
    });
    expect(getOrgSyncCheckpoint(client)).toMatchObject({ branch: 'main', sha: 'head-2' });
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'message'])).toContain(
      'GitLab comparison failed; a full scan was used instead'
    );
  });

  test('removes clean cached Org files that disappeared from the repository', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-1' }),
      getRepositoryChanges: jest.fn(),
      getDirectoryListing: jest.fn().mockResolvedValue(listing([])),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn(),
    };
    await putFileRecord({
      path: '/notes/removed.org',
      contents: '* Removed remotely\n',
      isDirty: false,
      lastSyncAt: '2026-01-01T00:00:00.000Z',
      remoteValidator: { namespace: 'GitLab:test-project', value: 'old-commit' },
    });
    const store = createStoreWithClient(client);
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    expect(await getOrgSyncCheckpoint(client)).toMatchObject({ branch: 'main', sha: 'head-1' });
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'removedCount'])).toBe(1);
    expect(await getFileRecord('/notes/removed.org')).toBeUndefined();
    expect(store.getState().org.present.hasIn(['files', '/notes/removed.org'])).toBe(false);
  });

  test('stores opted-in GitLab images in the binary cache, not the Org file store', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-1' }),
      getRepositoryChanges: jest.fn(),
      getDirectoryListing: jest.fn().mockResolvedValue(
        listing([
          { path: '/notes.org', isDirectory: false },
          { path: '/diagram.svg', isDirectory: false },
        ])
      ),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn().mockResolvedValue({
        contents: '* Notes\n[[file:diagram.svg]]\n',
        lastModifiedAt: '2026-01-02T00:00:00.000Z',
        remoteValidator: 'org-revision-1',
      }),
      getBinaryFileMetadata: jest.fn().mockResolvedValue('image-revision-1'),
      getFileContentsAsBlob: jest
        .fn()
        .mockResolvedValue(new Blob(['<svg></svg>'], { type: 'image/svg+xml' })),
    };
    const store = createStoreWithClient(client);
    store.dispatch(setShouldSyncGitLabImages(true));
    enableAutomaticSync(store);

    await store.dispatch(syncAllOrgFiles());

    const imageRecord = await getBinaryCacheRecord(
      JSON.stringify(['GitLab:test-project', '/diagram.svg'])
    );
    expect(client.getDirectoryListing).toHaveBeenCalledWith('/', {
      includeImages: true,
      signal: expect.any(AbortSignal),
    });
    expect(client.getFileContentsAsBlob).toHaveBeenCalledWith('/diagram.svg', {
      signal: expect.any(AbortSignal),
    });
    expect(imageRecord).toMatchObject({ validator: 'image-revision-1' });
    expect(imageRecord.blob).toBeInstanceOf(Blob);
    expect(await getFileRecord('/diagram.svg')).toBeUndefined();
    expect(await getListingRecord('/')).toMatchObject({
      listing: [{ path: '/notes.org', isDirectory: false }],
    });
    expect(getOrgSyncCheckpoint(client)).toMatchObject({
      sha: 'head-1',
      imageSyncVersion: 1,
      imageSyncSha: 'head-1',
      imageSyncScopeKey: 'all',
    });
    expect(store.getState().base.getIn(['syncAllOrgFilesStatus', 'message'])).toContain(
      'Synced 1 GitLab image(s) to the binary cache'
    );
  });

  test('updates changed GitLab images and evicts deleted ones from the binary cache', async () => {
    const client = {
      type: 'GitLab',
      binaryCacheNamespace: 'GitLab:test-project',
      getRepositorySnapshot: jest.fn().mockResolvedValue({ branch: 'main', sha: 'head-2' }),
      getRepositoryChanges: jest.fn().mockResolvedValue({
        complete: true,
        changes: [],
        imageChanges: [
          { path: '/diagram.svg', deleted: false },
          { path: '/removed.png', deleted: true },
        ],
      }),
      getDirectoryListing: jest.fn(),
      getMoreDirectoryListing: jest.fn(),
      getFileMetadata: jest.fn(),
      getFileContentsAndMetadata: jest.fn(),
      getBinaryFileMetadata: jest.fn().mockResolvedValue('image-revision-2'),
      getFileContentsAsBlob: jest
        .fn()
        .mockResolvedValue(new Blob(['<svg>updated</svg>'], { type: 'image/svg+xml' })),
    };
    const store = createStoreWithClient(client);
    store.dispatch(setShouldSyncGitLabImages(true));
    enableAutomaticSync(store);
    saveOrgSyncCheckpoint(client, {
      branch: 'main',
      sha: 'head-1',
      scopeKey: 'all',
      offlineListingCacheVersion: 1,
      fileModificationMetadataVersion: 1,
      imageSyncVersion: 1,
      imageSyncSha: 'head-1',
      imageSyncScopeKey: 'all',
    });
    await putBinaryCacheRecord({
      cacheKey: JSON.stringify(['GitLab:test-project', '/diagram.svg']),
      blob: new Blob(['<svg>old</svg>'], { type: 'image/svg+xml' }),
      validator: 'image-revision-1',
    });
    await putBinaryCacheRecord({
      cacheKey: JSON.stringify(['GitLab:test-project', '/removed.png']),
      blob: new Blob(['removed'], { type: 'image/png' }),
      validator: 'image-revision-old',
    });

    await store.dispatch(syncAllOrgFiles());

    expect(client.getRepositoryChanges).toHaveBeenCalledWith('head-1', 'head-2', {
      signal: expect.any(AbortSignal),
      includeImages: true,
    });
    expect(client.getFileContentsAsBlob).toHaveBeenCalledTimes(1);
    expect(
      await getBinaryCacheRecord(JSON.stringify(['GitLab:test-project', '/diagram.svg']))
    ).toMatchObject({ validator: 'image-revision-2' });
    expect(
      await getBinaryCacheRecord(JSON.stringify(['GitLab:test-project', '/removed.png']))
    ).toBeUndefined();
    expect(getOrgSyncCheckpoint(client)).toMatchObject({
      sha: 'head-2',
      imageSyncSha: 'head-2',
    });
  });
});
