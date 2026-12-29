import { Map as ImmutableMap } from 'immutable';

import liveSync from './live_sync';
import orgReducer from '../reducers/org';

afterEach(() => {
  jest.restoreAllMocks();
});

test('timestamps local edits before the Org reducer marks a file dirty', () => {
  jest.spyOn(window, 'setTimeout').mockImplementation(() => 0);

  const path = '/a.org';
  const orgState = ImmutableMap({
    path,
    files: ImmutableMap({ [path]: ImmutableMap() }),
  });
  const store = {
    getState: () => ({
      org: { present: orgState },
      base: ImmutableMap({ shouldLiveSync: false }),
    }),
    dispatch: jest.fn(),
  };
  const action = liveSync(store)((nextAction) => nextAction)({
    type: 'LOCAL_EDIT',
    dirtying: true,
  });
  const updatedOrgState = orgReducer(orgState, action);

  expect(Number.isNaN(Date.parse(action.localModifiedAt))).toBe(false);
  expect(updatedOrgState.getIn(['files', path, 'isDirty'])).toBe(true);
  expect(updatedOrgState.getIn(['files', path, 'localModifiedAt'])).toBe(action.localModifiedAt);
});
