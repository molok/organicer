/* global globalThis */

import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import {
  clearCachedBinaryFiles,
  clearInFlightBinaryFileRequests,
  getCachedBinaryFile,
} from './binary_file_cache';
import * as fileStore from './file_store';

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

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  fileStore.resetFileStoreConnection();
});

afterEach(() => {
  fileStore.resetFileStoreConnection();
});

describe('binary file cache', () => {
  test('refreshes cached files on every online open when the backend has no revision metadata', async () => {
    const cacheKey = 'GitLab:project:/image.png';
    await fileStore.putBinaryCacheRecord({
      cacheKey,
      blob: new Blob(['old bytes']),
    });
    const fetchFile = jest.fn().mockResolvedValue(new Blob(['new bytes']));

    const result = await getCachedBinaryFile(cacheKey, { fetchFile });

    expect(await readBlobAsText(result)).toBe('new bytes');
    expect(fetchFile).toHaveBeenCalledTimes(1);
    expect(await readBlobAsText((await fileStore.getBinaryCacheRecord(cacheKey)).blob)).toBe(
      'new bytes'
    );
  });

  test('uses a cached Blob without downloading when the revision is unchanged', async () => {
    const cacheKey = 'GitLab:project:/image.png';
    const cachedBlob = new Blob(['cached bytes']);
    const fetchFile = jest.fn();
    await fileStore.putBinaryCacheRecord({
      cacheKey,
      blob: cachedBlob,
      validator: 'blob-revision-1',
    });

    const result = await getCachedBinaryFile(cacheKey, {
      fetchFile,
      fetchMetadata: jest.fn().mockResolvedValue('blob-revision-1'),
    });

    expect(await readBlobAsText(result)).toBe('cached bytes');
    expect(fetchFile).not.toHaveBeenCalled();
  });

  test('downloads and stores a new Blob when the revision changes', async () => {
    const cacheKey = 'GitLab:project:/image.png';
    await fileStore.putBinaryCacheRecord({
      cacheKey,
      blob: new Blob(['old bytes']),
      validator: 'blob-revision-1',
    });
    const fetchFile = jest.fn().mockResolvedValue(new Blob(['new bytes']));

    const result = await getCachedBinaryFile(cacheKey, {
      fetchFile,
      fetchMetadata: jest.fn().mockResolvedValue('blob-revision-2'),
    });

    expect(await readBlobAsText(result)).toBe('new bytes');
    expect(fetchFile).toHaveBeenCalledTimes(1);
    const cachedRecord = await fileStore.getBinaryCacheRecord(cacheKey);
    expect(await readBlobAsText(cachedRecord.blob)).toBe('new bytes');
    expect(cachedRecord.validator).toBe('blob-revision-2');
  });

  test('serves a cached file when an online refresh fails because of network loss', async () => {
    const cacheKey = 'GitLab:project:/image.png';
    await fileStore.putBinaryCacheRecord({
      cacheKey,
      blob: new Blob(['cached bytes']),
    });

    const result = await getCachedBinaryFile(cacheKey, {
      fetchFile: jest.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    });

    expect(await readBlobAsText(result)).toBe('cached bytes');
  });

  test('uses a cached file when its metadata cannot be checked offline', async () => {
    const cacheKey = 'GitLab:project:/image.png';
    const fetchFile = jest.fn();
    await fileStore.putBinaryCacheRecord({
      cacheKey,
      blob: new Blob(['cached bytes']),
      validator: 'blob-revision-1',
    });

    const result = await getCachedBinaryFile(cacheKey, {
      fetchFile,
      fetchMetadata: jest.fn().mockRejectedValue(new TypeError('Failed to fetch')),
    });

    expect(await readBlobAsText(result)).toBe('cached bytes');
    expect(fetchFile).not.toHaveBeenCalled();
  });

  test.each([401, 403, 404])(
    'does not use stale cache when the backend returns %i',
    async (status) => {
      const cacheKey = 'GitLab:project:/image.png';
      await fileStore.putBinaryCacheRecord({
        cacheKey,
        blob: new Blob(['cached bytes']),
      });
      const responseError = Object.assign(new Error('Backend rejected the request'), { status });

      await expect(
        getCachedBinaryFile(cacheKey, { fetchFile: jest.fn().mockRejectedValue(responseError) })
      ).rejects.toBe(responseError);
      expect(await fileStore.getBinaryCacheRecord(cacheKey)).toBeUndefined();
    }
  );

  test('does not use stale cache for a server error but keeps it for a later offline open', async () => {
    const cacheKey = 'GitLab:project:/image.png';
    const cachedBlob = new Blob(['cached bytes']);
    const serverError = Object.assign(new Error('Server error'), { status: 503 });
    await fileStore.putBinaryCacheRecord({ cacheKey, blob: cachedBlob });

    await expect(
      getCachedBinaryFile(cacheKey, {
        fetchFile: jest.fn().mockRejectedValue(serverError),
      })
    ).rejects.toBe(serverError);
    const cachedRecord = await fileStore.getBinaryCacheRecord(cacheKey);
    expect(await readBlobAsText(cachedRecord.blob)).toBe('cached bytes');
  });

  test('does not cache a request that completes after sign-out', async () => {
    const cacheKey = 'GitLab:project:/image.png';
    let completeFetch;
    let signalFetchStarted;
    const fetchStarted = new Promise((resolve) => {
      signalFetchStarted = resolve;
    });
    const request = getCachedBinaryFile(cacheKey, {
      fetchFile: () =>
        new Promise((resolve) => {
          completeFetch = resolve;
          signalFetchStarted();
        }),
    });
    await fetchStarted;

    clearInFlightBinaryFileRequests();
    completeFetch(new Blob(['private image']));
    await request;

    expect(await fileStore.getBinaryCacheRecord(cacheKey)).toBeUndefined();
  });

  test('clearing the binary cache keeps Org files and blocks pending image writes', async () => {
    const cacheKey = 'GitLab:project:/image.png';
    await fileStore.putFileRecord({
      path: '/notes.org',
      contents: '* Unsynced\n',
      isDirty: true,
    });
    let completeFetch;
    let signalFetchStarted;
    const fetchStarted = new Promise((resolve) => {
      signalFetchStarted = resolve;
    });
    const request = getCachedBinaryFile(cacheKey, {
      fetchFile: () =>
        new Promise((resolve) => {
          completeFetch = resolve;
          signalFetchStarted();
        }),
    });
    await fetchStarted;

    await clearCachedBinaryFiles();
    completeFetch(new Blob(['image']));
    await request;

    expect(await fileStore.getAllBinaryCacheRecords()).toEqual([]);
    expect(await fileStore.getFileRecord('/notes.org')).toMatchObject({
      contents: '* Unsynced\n',
      isDirty: true,
    });
  });
});
