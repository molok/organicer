import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { fromJS } from 'immutable';

import SyncProgressIndicator from './';

afterEach(cleanup);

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
});

test('uses an indeterminate strip before the file count is known', () => {
  const { getByRole } = render(
    <SyncProgressIndicator status={fromJS({ status: 'running', stage: 'discovering' })} />
  );

  expect(getByRole('progressbar').getAttribute('aria-valuenow')).toBeNull();
  expect(getByRole('progressbar').className).not.toContain('sync-progress-indicator--determinate');
});

test('hides the strip when no all-file sync is running', () => {
  const { queryByTestId } = render(
    <SyncProgressIndicator status={fromJS({ status: 'complete' })} />
  );

  expect(queryByTestId('global-sync-progress')).toBeNull();
});
