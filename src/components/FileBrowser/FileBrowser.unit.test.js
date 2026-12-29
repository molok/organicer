import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { fromJS, Map, Set } from 'immutable';
import { MemoryRouter } from 'react-router-dom';

import * as fileStore from '../../util/file_store';
import { FileBrowserView, getOrgFileSyncIndicator } from './';

jest.mock('../../util/file_store', () => ({
  ...jest.requireActual('../../util/file_store'),
  getFavoriteFiles: jest.fn(),
}));
jest.mock('./components/ActionDrawer', () => () => null);

beforeEach(() => {
  fileStore.getFavoriteFiles.mockImplementation(() => new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
});

test('renders folder links inside list rows', () => {
  const { getByTestId, container } = render(
    <MemoryRouter>
      <FileBrowserView
        path="/notes"
        currentPath="/notes"
        listing={fromJS([
          { id: 'archive', name: 'archive', path: '/notes/archive', isDirectory: true },
        ])}
        hasMore={false}
        isLoadingMore={false}
        offline={null}
        isOnline
        syncBackendType="WebDAV"
        syncBackend={{ getDirectoryListing: jest.fn() }}
      />
    </MemoryRouter>
  );

  const list = getByTestId('file-browser-list');
  const folderLinks = container.querySelectorAll('a[href^="/files"]');
  expect(folderLinks).toHaveLength(2);
  folderLinks.forEach((link) => {
    expect(link.parentElement.tagName).toBe('LI');
    expect(link.parentElement.parentElement).toBe(list);
  });
});

test('uses file paths as React keys when backend object IDs are shared', () => {
  const consoleError = jest.spyOn(console, 'error').mockImplementation(() => {});

  const { getByText } = render(
    <MemoryRouter>
      <FileBrowserView
        path=""
        currentPath=""
        listing={fromJS([
          { id: 'shared-blob-id', name: 'first.org', path: '/first.org', isDirectory: false },
          { id: 'shared-blob-id', name: 'second.org', path: '/second.org', isDirectory: false },
        ])}
        hasMore={false}
        isLoadingMore={false}
        offline={null}
        isOnline
        syncBackendType="GitLab"
        syncBackend={{ getDirectoryListing: jest.fn() }}
      />
    </MemoryRouter>
  );

  expect(getByText('first.org')).toBeTruthy();
  expect(getByText('second.org')).toBeTruthy();
  expect(consoleError.mock.calls.some(([message]) => String(message).includes('same key'))).toBe(
    false
  );
});

test('shows inline placeholders for a first directory load', () => {
  const { getByTestId, container } = render(
    <MemoryRouter>
      <FileBrowserView
        path="/notes"
        currentPath="/notes"
        listing={null}
        hasMore={false}
        isLoadingMore={false}
        isLoadingDirectoryListing
        offline={null}
        isOnline
        syncBackendType="WebDAV"
        syncBackend={{ getDirectoryListing: jest.fn() }}
      />
    </MemoryRouter>
  );

  expect(getByTestId('file-browser-list').getAttribute('aria-busy')).toBe('true');
  expect(container.querySelectorAll('.file-browser__file-list__skeleton')).toHaveLength(4);
  expect(container.textContent).not.toContain('Getting listing');
});

test('shows a concise offline notice with the exact saved time', () => {
  const { getByText } = render(
    <MemoryRouter>
      <FileBrowserView
        path="/notes"
        currentPath="/notes"
        listing={fromJS([])}
        hasMore={false}
        isLoadingMore={false}
        offline={Map({
          savedAt: '2026-01-02T03:04:05',
          availablePaths: Set(),
        })}
        isOnline={false}
        syncBackendType="WebDAV"
        syncBackend={{ getDirectoryListing: jest.fn() }}
      />
    </MemoryRouter>
  );

  expect(getByText('Offline; saved at 2026-01-02 03:04:05.')).toBeTruthy();
});

test('shows offline availability and sync scope on Org file rows', () => {
  const { getByRole } = render(
    <MemoryRouter>
      <FileBrowserView
        path="/notes"
        currentPath="/notes"
        listing={fromJS([
          { id: 'ready', name: 'ready.org', path: '/notes/ready.org', isDirectory: false },
          { id: 'pending', name: 'pending.org', path: '/notes/pending.org', isDirectory: false },
        ])}
        hasMore={false}
        isLoadingMore={false}
        offline={Map({ availablePaths: Set(['/notes/ready.org']) })}
        isOnline={false}
        syncBackendType="WebDAV"
        shouldSyncAllOrgFiles
        orgSyncFolderScope={{ mode: 'include', folders: ['/notes'] }}
        orgFiles={Map()}
        loadingFilePaths={Set()}
        syncBackend={{ getDirectoryListing: jest.fn() }}
      />
    </MemoryRouter>
  );

  expect(
    getByRole('img', { name: 'Cached for offline use and included in automatic sync.' })
  ).toBeTruthy();
  expect(
    getByRole('img', {
      name: 'Included in automatic sync; not cached on this device yet.',
    })
  ).toBeTruthy();
});

test('prioritizes file conflicts and local edits in the sync status', () => {
  const folderScope = { mode: 'include', folders: ['/notes'] };
  const conflict = getOrgFileSyncIndicator({
    path: '/notes/conflict.org',
    isSyncEnabled: true,
    folderScope,
    loadingFilePaths: Set(),
    syncStatus: fromJS({ conflicts: ['/notes/conflict.org'] }),
  });
  const dirty = getOrgFileSyncIndicator({
    path: '/notes/dirty.org',
    loadedFile: Map({ isDirty: true }),
    isSyncEnabled: true,
    folderScope,
    loadingFilePaths: Set(),
  });

  expect(conflict.className).toContain('file-browser__sync-status--attention');
  expect(conflict.label).toContain('Sync needs attention');
  expect(dirty.className).toContain('file-browser__sync-status--pending');
  expect(dirty.label).toContain('Local edits are waiting to sync');
});

test('hides the previous folder while retaining a saved listing during refresh', () => {
  const oldFolder = render(
    <MemoryRouter>
      <FileBrowserView
        path="/notes/next"
        currentPath="/notes"
        listing={fromJS([
          { id: 'old', name: 'old.org', path: '/notes/old.org', isDirectory: false },
        ])}
        hasMore={false}
        isLoadingMore={false}
        isLoadingDirectoryListing={false}
        offline={null}
        isOnline
        syncBackendType="WebDAV"
        syncBackend={{ getDirectoryListing: jest.fn() }}
      />
    </MemoryRouter>
  );

  expect(oldFolder.queryByText('old.org')).toBeNull();
  expect(oldFolder.getByTestId('file-browser-list').getAttribute('aria-busy')).toBe('true');

  oldFolder.unmount();
  const refreshedFolder = render(
    <MemoryRouter>
      <FileBrowserView
        path="/notes"
        currentPath="/notes"
        listing={fromJS([
          { id: 'cached', name: 'cached.org', path: '/notes/cached.org', isDirectory: false },
        ])}
        hasMore={false}
        isLoadingMore={false}
        isLoadingDirectoryListing
        offline={null}
        isOnline
        syncBackend={{ getDirectoryListing: jest.fn() }}
      />
    </MemoryRouter>
  );

  expect(refreshedFolder.getByText('cached.org')).toBeTruthy();
  expect(refreshedFolder.container.querySelector('.file-browser__file-list__skeleton')).toBeNull();
});
