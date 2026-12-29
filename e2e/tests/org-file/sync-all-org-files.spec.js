import { test, expect } from '../../fixtures.js';

test('documents the all-Org-files sync setting in the tutorial', async ({ page, sample }) => {
  await sample.open();
  await expect(sample.header('Syncing')).toBeVisible();
  await sample.expand('Syncing');
  await expect(
    page.getByText('To keep remote Org files cached and current on this device')
  ).toBeVisible();
  await expect(page.getByText('This setting is off by default.', { exact: false })).toBeVisible();
  await expect(
    page.getByText('Folder refreshes keep cached rows visible', { exact: false })
  ).toBeVisible();
  await expect(
    page.getByText('global progress strip at the top, in cyan', { exact: false })
  ).toBeVisible();
  await expect(page.getByText('Only selected folders', { exact: false })).toBeVisible();
  await expect(page.getByText('small icon next to each Org file', { exact: false })).toBeVisible();
});
