import { test, expect } from '../../fixtures.js';
import WebDAVMockHelper from '../../helpers/webdav-mock-helper';

const credentials = {
  url: 'https://example.com/webdav',
  username: 'favorite-user',
  password: 'favorite-password',
};

test.describe('local file favorites', () => {
  let webdavMock;

  test.beforeEach(async ({ page }) => {
    webdavMock = new WebDAVMockHelper(page);
    await webdavMock.setupMocks();
    webdavMock.addMockFile('/notes.org', '* Notes\n');
    webdavMock.addMockFile('/other.org', '* Other\n');
  });

  test.afterEach(async ({ page }) => {
    if (webdavMock) {
      await webdavMock.clearAllRoutes();
      webdavMock.clearMockFiles();
    }
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
  });

  test('the sample explains how to manage local favorites', async ({ page, sample }) => {
    await page.goto('/sample');
    await sample.expand('Favorite files');

    await expect(
      page.getByText('Favorites are saved only on this device and are not uploaded to the backend.')
    ).toBeVisible();
  });

  test('favorites open from the bottom bar and persist locally across reloads', async ({
    page,
  }) => {
    await page.goto('/');
    await page.evaluate((storedCredentials) => {
      localStorage.setItem('authenticatedSyncService', 'WebDAV');
      localStorage.setItem('webdavEndpoint', storedCredentials.url);
      localStorage.setItem('webdavUsername', storedCredentials.username);
      localStorage.setItem('webdavPassword', storedCredentials.password);
    }, credentials);
    await page.reload({ waitUntil: 'load' });

    await expect(page.getByRole('button', { name: 'Add notes.org to favorites' })).toBeVisible();
    await page.getByRole('button', { name: 'Add notes.org to favorites' }).click();
    await expect(
      page.getByRole('button', { name: 'Remove notes.org from favorites' })
    ).toHaveAttribute('aria-pressed', 'true');

    await page.getByRole('button', { name: 'Show favorites' }).click();
    await expect(page).toHaveURL(/\/files\?view=favorites$/);
    await expect(page.getByRole('heading', { name: 'Favorites' })).toBeVisible();
    await expect(page.getByRole('link', { name: /notes\.org/ })).toBeVisible();
    await expect(page.getByText('other.org')).toHaveCount(0);

    await page.reload({ waitUntil: 'load' });
    await expect(
      page.getByRole('button', { name: 'Remove notes.org from favorites' })
    ).toBeVisible();
    await page.getByRole('button', { name: 'Remove notes.org from favorites' }).click();
    await expect(page.getByTestId('favorites-empty')).toBeVisible();

    expect([...webdavMock.mockFiles.keys()].sort()).toEqual(['/notes.org', '/other.org']);
  });
});
