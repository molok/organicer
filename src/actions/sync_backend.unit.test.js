import { Map } from 'immutable';

import { getDirectoryListing, isAuthenticationErrorForSyncBackend } from './sync_backend';

describe('getDirectoryListing', () => {
  test('shows the saved listing when there is no authenticated sync client', () => {
    const dispatch = jest.fn();
    const getState = () => ({
      base: Map({ online: true }),
      syncBackend: Map({ client: null }),
    });

    getDirectoryListing('')(dispatch, getState);

    expect(dispatch).toHaveBeenCalledWith(expect.any(Function));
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
