import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { Provider } from 'react-redux';
import { applyMiddleware, createStore } from 'redux';
import thunk from 'redux-thunk';
import { Map } from 'immutable';
import { MemoryRouter } from 'react-router-dom';
import { format } from 'date-fns';

import HeaderBar from './';
import rootReducer from '../../reducers';
import { readInitialState } from '../../util/settings_persister';

afterEach(() => {
  cleanup();
  delete window.testRunner;
});

const renderHeaderBar = ({
  isDirty,
  lastModifiedAt,
  localModifiedAt,
  isAuthenticated = false,
  pathname = '/file/notes/a.org',
}) => {
  const path = '/notes/a.org';
  window.testRunner = true;
  const state = readInitialState();
  state.base = state.base.set('shouldShowTitleInOrgFile', true);
  state.syncBackend = state.syncBackend.set('isAuthenticated', isAuthenticated);
  state.org.present = state.org.present.set('path', path).set(
    'files',
    Map({
      [path]: Map({ isDirty, lastModifiedAt, localModifiedAt }),
    })
  );
  const store = createStore(rootReducer, state, applyMiddleware(thunk));

  return render(
    <MemoryRouter initialEntries={[pathname]}>
      <Provider store={store}>
        <HeaderBar />
      </Provider>
    </MemoryRouter>
  );
};

test('shows the remote modification date for a clean file', () => {
  const remoteDate = '2026-10-09T10:00:00.000Z';
  const { getByTestId } = renderHeaderBar({ isDirty: false, lastModifiedAt: remoteDate });

  expect(getByTestId('header-file-modified-at').textContent).toBe(
    `Modified: ${format(new Date(remoteDate), 'yyyy-MM-dd HH:mm')}`
  );
  expect(getByTestId('header-file-modified-at').title).toBe(
    format(new Date(remoteDate), 'yyyy-MM-dd HH:mm')
  );
});

test('shows the local edit date instead of the remote date for a dirty file', () => {
  const remoteDate = '2026-10-09T10:00:00.000Z';
  const localDate = '2026-10-10T11:00:00.000Z';
  const { getByTestId } = renderHeaderBar({
    isDirty: true,
    lastModifiedAt: remoteDate,
    localModifiedAt: localDate,
  });

  expect(getByTestId('header-file-modified-at').textContent).toBe(
    `Local edit: ${format(new Date(localDate), 'yyyy-MM-dd HH:mm')}`
  );
});

test('keeps the file-browser navigation accessible without its wide text label', () => {
  const { getByRole } = renderHeaderBar({
    isDirty: false,
    lastModifiedAt: '2026-10-09T10:00:00.000Z',
  });
  const fileBrowserLink = getByRole('link', { name: 'File browser' });

  expect(fileBrowserLink.textContent).toBe('');
  expect(fileBrowserLink.title).toBe('File browser');
  expect(fileBrowserLink.querySelector('i').className).toContain('fa-sitemap');
});

test('centers the current directory name separately from the back button', () => {
  const { container, getByTestId } = renderHeaderBar({
    pathname: '/files/notes/sub%20folder',
  });
  const directoryTitle = getByTestId('header-current-directory');
  const backButton = getByTestId('header-file-browser-back');

  expect(directoryTitle.textContent).toBe('sub folder');
  expect(backButton.getAttribute('aria-label')).toBe('Back');
  expect(backButton.textContent).toBe('');
  expect(
    container.querySelector('.header-bar').classList.contains('header-bar--file-browser')
  ).toBe(true);
});

test('labels the root file-browser directory as Files', () => {
  const { getByTestId } = renderHeaderBar({ pathname: '/files' });

  expect(getByTestId('header-current-directory').textContent).toBe('Files');
});

test('omits the Help icon from the authenticated top bar', () => {
  const { queryByTitle, getByTitle } = renderHeaderBar({
    isDirty: false,
    lastModifiedAt: '2026-10-09T10:00:00.000Z',
    isAuthenticated: true,
  });

  expect(queryByTitle('Help')).toBeNull();
  expect(getByTitle('Undo')).toBeTruthy();
  expect(getByTitle('Redo')).toBeTruthy();
});
