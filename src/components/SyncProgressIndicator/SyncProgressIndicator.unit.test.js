import React from 'react';
import { act, cleanup, render } from '@testing-library/react';
import { fromJS } from 'immutable';

import SyncProgressIndicator from './';

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

test('shows a determinate global strip while Org files are being indexed', () => {
  const { getByRole, getByTestId } = render(
    <SyncProgressIndicator
      status={fromJS({ status: 'running', stage: 'indexing', completed: 3, total: 10 })}
    />
  );

  expect(getByRole('progressbar').getAttribute('aria-valuenow')).toBe('30');
  expect(getByRole('progressbar').getAttribute('aria-valuetext')).toBe('3 of 10 Org files');
  expect(getByTestId('global-sync-progress').className).toContain(
    'sync-progress-indicator--determinate'
  );
  expect(getByTestId('global-sync-progress').className).not.toContain(
    'sync-progress-indicator--activity'
  );
});

test('shows image progress in the global strip while GitLab images are syncing', () => {
  const { getByRole, getByTestId } = render(
    <SyncProgressIndicator
      status={fromJS({
        status: 'running',
        stage: 'syncing-images',
        imageCompleted: 2,
        imageTotal: 5,
      })}
    />
  );

  expect(getByRole('progressbar').getAttribute('aria-label')).toBe('Synchronizing GitLab images');
  expect(getByRole('progressbar').getAttribute('aria-valuenow')).toBe('40');
  expect(getByRole('progressbar').getAttribute('aria-valuetext')).toBe('2 of 5 GitLab images');
  expect(getByTestId('global-sync-progress').className).toContain(
    'sync-progress-indicator--determinate'
  );
});

test('uses an indeterminate strip before the file count is known', () => {
  const { getByRole } = render(
    <SyncProgressIndicator status={fromJS({ status: 'running', stage: 'discovering' })} />
  );

  expect(getByRole('progressbar').getAttribute('aria-valuenow')).toBeNull();
  expect(getByRole('progressbar').className).not.toContain('sync-progress-indicator--determinate');
});

test('hides brief activity and completes the bar after longer activity', () => {
  jest.useFakeTimers();
  const { getByRole, getByTestId, queryByTestId, rerender } = render(<SyncProgressIndicator />);

  rerender(<SyncProgressIndicator isLoadingActivity />);
  act(() => jest.advanceTimersByTime(999));
  expect(queryByTestId('activity-progress')).toBeNull();
  rerender(<SyncProgressIndicator />);
  act(() => jest.advanceTimersByTime(200));
  expect(queryByTestId('activity-progress')).toBeNull();

  rerender(<SyncProgressIndicator isLoadingActivity />);
  act(() => jest.advanceTimersByTime(1000));
  const progress = getByTestId('activity-progress');
  expect(getByRole('progressbar').getAttribute('aria-label')).toBe(
    'Loading or syncing files and folders'
  );
  expect(progress.className).toContain('sync-progress-indicator--activity');
  expect(progress.getAttribute('aria-valuenow')).toBeNull();

  rerender(<SyncProgressIndicator />);
  expect(getByTestId('activity-progress').className).toContain(
    'sync-progress-indicator--finishing'
  );
  act(() => jest.advanceTimersByTime(200));
  expect(queryByTestId('activity-progress')).toBeNull();
});

test('hides the strip when no all-file sync is running', () => {
  const { queryByTestId } = render(
    <SyncProgressIndicator status={fromJS({ status: 'complete' })} />
  );

  expect(queryByTestId('global-sync-progress')).toBeNull();
});
