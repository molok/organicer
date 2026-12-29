import { List, Map, Set } from 'immutable';
import { ErrorUnknown } from '@bity/oauth2-auth-code-pkce';

import { getDirectoryListing, isAuthenticationErrorForSyncBackend } from './sync_backend';
import syncBackendReducer from '../reducers/sync_backend';
import { getListingRecord, getOfflinePaths, putListingRecord } from '../util/file_store';

jest.mock('../util/file_store', () => ({
  clearFileStore: jest.fn(),
  getListingRecord: jest.fn(() => Promise.resolve(undefined)),
  getOfflinePaths: jest.fn(() => Promise.resolve({ files: [], folders: [] })),
  putListingRecord: jest.fn(() => Promise.resolve(undefined)),
}));

describe('getDirectoryListing', () => {
  beforeEach(() => {
    getListingRecord.mockResolvedValue(undefined);
    getOfflinePaths.mockResolvedValue({ files: [], folders: [] });
    putListingRecord.mockResolvedValue(undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('shows the saved listing when there is no authenticated sync client', () => {
    const dispatch = jest.fn();
    const getState = () => ({
      base: Map({ online: true }),
      syncBackend: Map({ client: null }),
    });

    getDirectoryListing('')(dispatch, getState);

    expect(dispatch).toHaveBeenCalledWith(expect.any(Function));
  });

  test('tracks refreshes without showing a global loading message', async () => {
    const actions = [];
    const client = {
      type: 'WebDAV',
      getDirectoryListing: jest.fn().mockResolvedValue({
        listing: List(),
        hasMore: false,
        additionalSyncBackendState: null,
      }),
    };
    const state = {
      base: Map({ online: true }),
      syncBackend: Map({ client, currentPath: '/notes' }),
      org: { present: Map({ files: Map() }) },
    };
    const getState = () => state;
    const dispatch = (action) =>
      typeof action === 'function' ? action(dispatch, getState) : (actions.push(action), action);

    await dispatch(getDirectoryListing('/notes'));

    expect(actions).toContainEqual({
      type: 'SET_IS_LOADING_DIRECTORY_LISTING',
      path: '/notes',
      isLoading: true,
    });
    expect(actions).toContainEqual({
      type: 'SET_IS_LOADING_DIRECTORY_LISTING',
      path: '/notes',
      isLoading: false,
    });
    expect(actions.some(({ type }) => type === 'SET_TOAST_MESSAGE')).toBe(false);
  });

  test('logs GitLab OAuth network failures without an unknown HTTP status', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const error = jest.spyOn(console, 'error').mockImplementation(() => {});
    const client = {
      type: 'GitLab',
      getDirectoryListing: jest.fn(() => Promise.reject(new ErrorUnknown())),
    };
    const state = {
      base: Map({ online: true }),
      syncBackend: Map({ client, currentPath: '' }),
      org: { present: Map({ files: Map() }) },
    };
    const getState = () => state;
    const dispatch = (action) =>
      typeof action === 'function' ? action(dispatch, getState) : action;

    await dispatch(getDirectoryListing(''));

    expect(warn).toHaveBeenCalledWith(
      'GitLab could not load the directory listing for / because no API response was received (ErrorUnknown). Using a saved listing if available.'
    );
    expect(error).not.toHaveBeenCalled();
  });

  test('keeps the loading state active when a newer client replaces a request', async () => {
    const actions = [];
    const createDeferred = () => {
      let resolve;
      const promise = new Promise((done) => {
        resolve = done;
      });
      return { promise, resolve };
    };
    const firstListing = createDeferred();
    const secondListing = createDeferred();
    const firstClient = {
      type: 'WebDAV',
      getDirectoryListing: jest.fn(() => firstListing.promise),
    };
    const secondClient = {
      type: 'WebDAV',
      getDirectoryListing: jest.fn(() => secondListing.promise),
    };
    const state = {
      base: Map({ online: true }),
      syncBackend: Map({ client: firstClient, currentPath: '/notes' }),
      org: { present: Map({ files: Map() }) },
    };
    const getState = () => state;
    const dispatch = (action) =>
      typeof action === 'function' ? action(dispatch, getState) : (actions.push(action), action);

    const firstRequest = dispatch(getDirectoryListing('/notes'));
    await Promise.resolve();
    state.syncBackend = state.syncBackend.set('client', secondClient);
    const secondRequest = dispatch(getDirectoryListing('/notes'));
    await Promise.resolve();

    firstListing.resolve({ listing: List(), hasMore: false, additionalSyncBackendState: null });
    await firstRequest;
    expect(
      actions.filter(
        ({ type, isLoading }) => type === 'SET_IS_LOADING_DIRECTORY_LISTING' && !isLoading
      )
    ).toHaveLength(0);

    secondListing.resolve({ listing: List(), hasMore: false, additionalSyncBackendState: null });
    await secondRequest;
    expect(
      actions.filter(
        ({ type, isLoading }) => type === 'SET_IS_LOADING_DIRECTORY_LISTING' && !isLoading
      )
    ).toHaveLength(1);
  });
});

describe('isAuthenticationErrorForSyncBackend', () => {
  test.each([
    ['GitLab', 401, true],
    ['GitLab', 400, false],
    ['GitLab', 403, false],
    ['Dropbox', 400, true],
    ['Forgejo', 400, false],
  ])('%s status %i is an authentication failure: %s', (clientType, status, expected) => {
    expect(isAuthenticationErrorForSyncBackend({ status }, clientType)).toBe(expected);
  });

  test('recognizes a Dropbox expired-token response by its error summary', () => {
    expect(
      isAuthenticationErrorForSyncBackend(
        { status: 400, error: { error_summary: 'expired_access_token/...' } },
        'GitLab'
      )
    ).toBe(true);
  });

  test('does not classify a missing error object as an authentication failure', () => {
    expect(isAuthenticationErrorForSyncBackend(null, 'GitLab')).toBe(false);
  });
});

test('tracks active directory listing paths and clears them on sign-out', () => {
  const loadingState = syncBackendReducer(Map(), {
    type: 'SET_IS_LOADING_DIRECTORY_LISTING',
    path: '/notes',
    isLoading: true,
  });
  expect(loadingState.get('loadingDirectoryPaths')).toEqual(Set(['/notes']));

  const idleState = syncBackendReducer(loadingState, {
    type: 'SET_IS_LOADING_DIRECTORY_LISTING',
    path: '/notes',
    isLoading: false,
  });
  expect(idleState.get('loadingDirectoryPaths')).toEqual(Set());

  const signedOutState = syncBackendReducer(loadingState, { type: 'SIGN_OUT' });
  expect(signedOutState.get('loadingDirectoryPaths')).toEqual(Set());
});
