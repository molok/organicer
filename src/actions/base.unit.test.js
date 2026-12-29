import { Map } from 'immutable';

import { hideLoadingMessage, setDisappearingLoadingMessage } from './base';
import baseReducer from '../reducers/base';

test('an older toast timer cannot dismiss a newer message', () => {
  jest.useFakeTimers();
  let state = Map();
  const dispatch = (action) => {
    if (typeof action === 'function') return action(dispatch);
    state = baseReducer(state, action);
    return action;
  };

  dispatch(setDisappearingLoadingMessage('First', 100));
  dispatch(setDisappearingLoadingMessage('Second', 300));
  jest.advanceTimersByTime(100);
  expect(state.get('loadingMessage')).toBe('Second');

  jest.advanceTimersByTime(200);
  expect(state.get('loadingMessage')).toBeNull();
  expect(state.get('loadingMessageType')).toBeNull();

  jest.useRealTimers();
  expect(baseReducer(state, hideLoadingMessage()).get('loadingMessage')).toBeNull();
});

test('error toasts stay visible until dismissed', () => {
  jest.useFakeTimers();
  let state = Map();
  const dispatch = (action) => {
    if (typeof action === 'function') return action(dispatch);
    state = baseReducer(state, action);
    return action;
  };

  dispatch(setDisappearingLoadingMessage('Could not save', null, 'error'));
  jest.advanceTimersByTime(10000);
  expect(state.get('loadingMessage')).toBe('Could not save');

  dispatch(hideLoadingMessage());
  expect(state.get('loadingMessage')).toBeNull();
  jest.useRealTimers();
});
