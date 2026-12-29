import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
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
  hasUndo = false,
  hasRedo = false,
  selectedHeaderId = null,
  pathname = '/file/notes/a.org',
}) => {
  const path = '/notes/a.org';
  window.testRunner = true;
  const state = readInitialState();
  state.base = state.base.set('shouldShowTitleInOrgFile', true);
  state.syncBackend = state.syncBackend.set('isAuthenticated', isAuthenticated);
  state.org.present = state.org.present
    .set('path', path)
    .set(
      'files',
      Map({
        [path]: Map({ isDirty, lastModifiedAt, localModifiedAt }),
      })
    )
    .set('selectedHeaderId', selectedHeaderId);
  state.org.past = hasUndo ? [state.org.present] : [];
  state.org.future = hasRedo ? [state.org.present] : [];
  const store = createStore(rootReducer, state, applyMiddleware(thunk));

  const rendered = render(
    <MemoryRouter initialEntries={[pathname]}>
      <Provider store={store}>
        <HeaderBar />
      </Provider>
    </MemoryRouter>
  );

  return { ...rendered, store };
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
  expect(fileBrowserLink.querySelector('i').className).toContain('fa-folder-open');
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

test('keeps the open file title static instead of using it to clear header selection', () => {
  const { getByTestId, store } = renderHeaderBar({ selectedHeaderId: 'selected-header' });
  const fileTitle = getByTestId('header-file-title');

  expect(fileTitle.classList.contains('header-bar__title--static')).toBe(true);
  fireEvent.click(fileTitle);
  expect(store.getState().org.present.get('selectedHeaderId')).toBe('selected-header');
});

test('labels the root file-browser directory as Files', () => {
  const { getByTestId } = renderHeaderBar({ pathname: '/files' });

  expect(getByTestId('header-current-directory').textContent).toBe('Files');
});

test('hides undo and redo while browsing files', () => {
  const { queryByTitle } = renderHeaderBar({
    isAuthenticated: true,
    pathname: '/files/notes',
  });

  expect(queryByTitle('Undo')).toBeNull();
  expect(queryByTitle('Redo')).toBeNull();
});

test('hides undo and redo until there is edit history', () => {
  const { queryByTitle, getByTitle } = renderHeaderBar({
    isDirty: false,
    lastModifiedAt: '2026-10-09T10:00:00.000Z',
    isAuthenticated: true,
  });

  expect(queryByTitle('Help')).toBeNull();
  expect(queryByTitle('Undo')).toBeNull();
  expect(queryByTitle('Redo')).toBeNull();
  expect(getByTitle('Settings')).toBeTruthy();
});

test('shows Undo when an edit can be undone', () => {
  const { getByTitle, queryByTitle } = renderHeaderBar({
    isAuthenticated: true,
    hasUndo: true,
  });

  expect(getByTitle('Undo')).toBeTruthy();
  expect(queryByTitle('Redo')).toBeNull();
});

test('shows only Redo after undoing the sole edit', () => {
  const { getByTitle, queryByTitle } = renderHeaderBar({
    isAuthenticated: true,
    hasRedo: true,
  });

  expect(queryByTitle('Undo')).toBeNull();
  expect(getByTitle('Redo')).toBeTruthy();
});
