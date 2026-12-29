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
