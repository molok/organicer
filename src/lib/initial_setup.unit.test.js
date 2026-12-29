import { fromJS } from 'immutable';

import { syncOnBecomingVisible } from './initial_setup';
import { sync } from '../actions/org';
import { syncAllOrgFiles } from '../actions/sync_backend';

jest.mock('../actions/org', () => ({
  setPath: jest.fn(),
  sync: jest.fn(),
}));
jest.mock('../actions/sync_backend', () => ({
  syncAllOrgFiles: jest.fn(() => ({ type: 'SYNC_ALL_ORG_FILES' })),
}));

let syncAllEnabled = false;
const store = {
  dispatch: jest.fn(),
  getState: () => ({
    syncBackend: fromJS({ client: {} }),
    base: fromJS({
      shouldSyncOnBecomingVisibile: true,
      shouldSyncAllOrgFiles: syncAllEnabled,
    }),
    org: { present: fromJS({ path: '/todo.org', fileSettings: [] }) },
  }),
};

const setHidden = (hidden) => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
  document.dispatchEvent(new Event('visibilitychange'));
};

describe('syncOnBecomingVisible', () => {
  beforeAll(() => syncOnBecomingVisible(store));
  beforeEach(() => {
    jest.useFakeTimers();
    sync.mockReset().mockReturnValue(() => {});
    syncAllOrgFiles.mockReset().mockReturnValue({ type: 'SYNC_ALL_ORG_FILES' });
    syncAllEnabled = false;
    store.dispatch.mockClear();
  });
  afterEach(() => jest.useRealTimers());

  it('syncs the open file when the page becomes visible', () => {
    setHidden(false);
    jest.advanceTimersByTime(1000);
    expect(sync).toHaveBeenCalledWith({ path: '/todo.org', shouldSuppressMessages: true });
  });

  it('does not sync when the page is hidden', () => {
    setHidden(true);
    jest.advanceTimersByTime(1000);
    expect(sync).not.toHaveBeenCalled();
  });

  it('drops a pending sync when the page is hidden again', () => {
    setHidden(false);
    setHidden(true);
    jest.advanceTimersByTime(1000);
    expect(sync).not.toHaveBeenCalled();
  });

  it('synchronizes all Org files when the setting is enabled', () => {
    syncAllEnabled = true;
    setHidden(false);
    jest.advanceTimersByTime(1000);
    expect(syncAllOrgFiles).toHaveBeenCalledTimes(1);
    expect(store.dispatch).toHaveBeenCalledWith({ type: 'SYNC_ALL_ORG_FILES' });
  });
});
