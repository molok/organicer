import React from 'react';
import thunk from 'redux-thunk';
import { applyMiddleware, createStore } from 'redux';
import { MemoryRouter } from 'react-router-dom';
import { Provider } from 'react-redux';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';

import OrgFile from './';
import rootReducer from '../../reducers';
import { readInitialState } from '../../util/settings_persister';

afterEach(cleanup);

test('shows a retry action instead of an empty file when loading fails', async () => {
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const path = '/broken.org';
  const client = {
    getFileContentsAndMetadata: jest.fn().mockRejectedValue(new Error('Network Error')),
  };
  const initialState = readInitialState();
  initialState.base = initialState.base.set('online', true);
  initialState.org.present = initialState.org.present.set('path', path);
  initialState.syncBackend = initialState.syncBackend.set('client', client);
  const store = createStore(rootReducer, initialState, applyMiddleware(thunk));

  const { findByRole, getByTestId } = render(
    <MemoryRouter initialEntries={['/file/broken.org']}>
      <Provider store={store}>
        <OrgFile path={path} />
      </Provider>
    </MemoryRouter>
  );

  const error = await findByRole('alert');
  expect(error.textContent).toContain('Could not load /broken.org');
  expect(getByTestId('org-file-retry').textContent).toBe('Retry loading file');

  fireEvent.click(getByTestId('org-file-retry'));
  await waitFor(() => expect(client.getFileContentsAndMetadata).toHaveBeenCalledTimes(2));
});
