import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { fromJS } from 'immutable';
import { MemoryRouter } from 'react-router-dom';

import { FileBrowserView } from './';

jest.mock('./components/ActionDrawer', () => () => null);

afterEach(() => {
  cleanup();
  jest.restoreAllMocks();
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
