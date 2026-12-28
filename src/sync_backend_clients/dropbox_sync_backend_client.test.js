/* global globalThis */
import {
  dropboxDirectoryListing,
  dropboxDirectoryListingSorted,
} from './fixtures/directory_listing';
import { Dropbox } from 'dropbox';
import createDropboxSyncBackendClient from './dropbox_sync_backend_client';

jest.mock('dropbox', () => ({ Dropbox: jest.fn() }));

beforeEach(() => {
  globalThis.fetch = jest.fn();
});

afterEach(() => {
  delete globalThis.fetch;
  localStorage.clear();
});

const { filterAndSortDirectoryListing } = require('./dropbox_sync_backend_client');

test('Filters down to Org files and orders alphabetically', () => {
  expect(filterAndSortDirectoryListing(dropboxDirectoryListing)).toEqual(
    dropboxDirectoryListingSorted
  );
});

test('uploads image attachments without overwriting and returns the resolved path', async () => {
  const file = new Blob([new Uint8Array([0, 137, 80, 78, 71])], { type: 'image/png' });
  const filesUpload = jest
    .fn()
    .mockResolvedValue({ result: { path_display: '/notes/photo (2).png' } });
  Dropbox.mockImplementation(() => ({
    auth: {
      setCodeVerifier: jest.fn(),
      setRefreshToken: jest.fn(),
    },
    filesUpload,
  }));

  const client = createDropboxSyncBackendClient();
  await expect(client.createAttachmentFile('/notes/photo.png', file)).resolves.toBe(
    '/notes/photo (2).png'
  );
  expect(filesUpload).toHaveBeenCalledWith({
    path: '/notes/photo.png',
    contents: file,
    mode: { '.tag': 'add' },
    autorename: true,
  });
});

test('reads a file revision from Dropbox metadata without downloading the file', async () => {
  const filesGetMetadata = jest.fn().mockResolvedValue({
    result: {
      '.tag': 'file',
      rev: 'rev-123',
      content_hash: 'sha256-abc',
      server_modified: '2026-10-09T10:00:00Z',
    },
  });
  const filesDownload = jest.fn();
  Dropbox.mockImplementation(() => ({
    auth: {
      setCodeVerifier: jest.fn(),
      setRefreshToken: jest.fn(),
    },
    filesGetMetadata,
    filesDownload,
  }));

  const client = createDropboxSyncBackendClient();

  await expect(client.getBinaryFileMetadata('/images/example.png')).resolves.toBe('rev-123');
  await expect(client.getFileMetadata('/notes/a.org')).resolves.toEqual({
    validator: 'rev-123',
    lastModifiedAt: '2026-10-09T10:00:00Z',
  });
  expect(filesGetMetadata).toHaveBeenCalledWith({ path: '/images/example.png' });
  expect(filesGetMetadata).toHaveBeenCalledWith({ path: '/notes/a.org' });
  expect(filesDownload).not.toHaveBeenCalled();
});

test('returns the Dropbox revision with a downloaded Org file', async () => {
  const filesDownload = jest.fn().mockResolvedValue({
    result: {
      fileBlob: new Blob(['* A\n']),
      rev: 'rev-456',
      server_modified: '2026-10-09T10:00:00Z',
    },
  });
  Dropbox.mockImplementation(() => ({
    auth: {
      setCodeVerifier: jest.fn(),
      setRefreshToken: jest.fn(),
    },
    filesDownload,
  }));

  const client = createDropboxSyncBackendClient();

  await expect(client.getFileContentsAndMetadata('/notes/a.org')).resolves.toMatchObject({
    contents: '* A\n',
    lastModifiedAt: '2026-10-09T10:00:00Z',
    remoteValidator: 'rev-456',
  });
});
