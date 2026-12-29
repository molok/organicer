import React from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';

import Toast from './';

afterEach(cleanup);

test('shows a dismissible success toast', () => {
  const onDismiss = jest.fn();
  const { getByRole, getByTestId } = render(
    <Toast message="File created" messageType="success" messageId={1} onDismiss={onDismiss} />
  );

  expect(getByRole('status').textContent).toContain('File created');
  expect(getByTestId('app-toast').className).toContain('status-toast--success');
  fireEvent.click(getByRole('button', { name: 'Dismiss message' }));
  expect(onDismiss).toHaveBeenCalledTimes(1);
});

test('announces errors assertively', () => {
  const { getByRole } = render(
    <Toast
      message="Could not sync notes.org"
      messageType="error"
      messageId={2}
      onDismiss={jest.fn()}
    />
  );

  expect(getByRole('alert').textContent).toContain('Could not sync notes.org');
});

test('stacks transient toasts above the persistent dirty status', () => {
  const { getByTestId } = render(<Toast message="File synced" isDirty />);

  expect(getByTestId('app-toast').className).toContain('status-toast--above-dirty');
});
