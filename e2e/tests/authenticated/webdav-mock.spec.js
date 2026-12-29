/* global Buffer */

import { test, expect } from '@playwright/test';
import WebDAVMockHelper from '../../helpers/webdav-mock-helper';

// Sample org file content for testing
const SAMPLE_ORG_CONTENT = `* Sample File
** TODO Some task
   SCHEDULED: <2026-01-09 Thu>
** DONE Another task
   CLOSED: [2026-01-09 Fri]
* Notes
  Some notes here
`;

// Default credentials for testing
const DEFAULT_CREDENTIALS = {
  url: 'https://example.com/webdav',
  username: 'testuser',
  password: 'testpass',
};

test.describe('WebDAV Mock Tests', () => {
  let webdavMock;

  // Set up fresh mocks for each test
  test.beforeEach(async ({ page }) => {
    webdavMock = new WebDAVMockHelper(page);
    await webdavMock.setupMocks();
    webdavMock.addMockFile('/test.org', SAMPLE_ORG_CONTENT);
  });

  // Clean up after each test to prevent state leakage
  test.afterEach(async ({ page }) => {
    if (webdavMock) {
      await webdavMock.clearAllRoutes();
      webdavMock.clearMockFiles();
    }
    // Clear storage state for test isolation
    await page.evaluate(() => {
      localStorage.clear();
      sessionStorage.clear();
    });
  });

  // Helper to sign in via localStorage
  // Sets localStorage, then reloads the page to apply authentication
  async function signInViaLocalStorage(page) {
    await page.goto('/');

    // Set localStorage directly
    await page.evaluate(({ url, username, password }) => {
      localStorage.setItem('authenticatedSyncService', 'WebDAV');
      localStorage.setItem('webdavEndpoint', url);
      localStorage.setItem('webdavUsername', username);
      localStorage.setItem('webdavPassword', password);
    }, DEFAULT_CREDENTIALS);

    // Reload to apply the authentication
    // Use 'load' instead of 'networkidle' for CI reliability
    await page.reload({ waitUntil: 'load' });

    // The file listing appears once authentication succeeded
    await expect(page.locator('.file-browser-container')).toContainText('test.org');
  }

  test.describe('Authentication', () => {
    test('1. should sign in via UI', async ({ page }) => {
      // Note: mocks are already set up in beforeEach
      // Navigate to the sign-in page first
      await page.goto('/sign_in');
      await page.click('a[href="#webdav"]');
      await page.waitForSelector('#webdavLogin', { state: 'visible' });

      await page.fill('#input-webdav-url', DEFAULT_CREDENTIALS.url);
      await page.fill('#input-webdav-user', DEFAULT_CREDENTIALS.username);
      await page.fill('#input-webdav-password', DEFAULT_CREDENTIALS.password);

      await page.click('text=Sign-in');

      // Wait for file browser to appear (sync should complete)
      await expect(page.locator('.file-browser-container')).toBeVisible({
        timeout: 15000,
      });
    });

    test('2. should sign in via localStorage (direct)', async ({ page }) => {
      await signInViaLocalStorage(page);

      // Verify file browser is visible
      await expect(page.locator('.file-browser-container')).toBeVisible();
    });

    test('6. should sign out', async ({ page }) => {
      await signInViaLocalStorage(page);
      await expect(page.locator('.file-browser-container')).toBeVisible();

      // Navigate to settings (where sign out button is)
      await page.click('a[href="/settings"]');
      await page.waitForSelector('.settings-container', { state: 'visible' });

      // Set up dialog handler BEFORE clicking sign out
      page.on('dialog', (dialog) => dialog.accept());

      // Click sign out
      const signOutButton = page.locator('button:has-text("Sign out")');
      await signOutButton.click();

      // Verify we're back on the landing page
      await expect(page).toHaveURL('/', { timeout: 10000 });
      await expect(page.locator('.file-browser-container')).not.toBeVisible();
    });
  });

  test('shows underscores in file and folder names', async ({ page }) => {
    webdavMock.addMockFile('/under_score.org', SAMPLE_ORG_CONTENT);
    webdavMock.addMockFile('/folder_name/note.org', SAMPLE_ORG_CONTENT);

    await signInViaLocalStorage(page);

    const fileName = page
      .locator('.file-browser__file-name')
      .filter({ hasText: 'under_score.org' });
    const folderRow = page
      .locator('.file-browser__file-list__element')
      .filter({ hasText: 'folder_name/' });
    await expect(fileName).toHaveText('under_score.org');
    await expect(folderRow).toBeVisible();

    const fileLineHeight = await fileName.evaluate((element) => {
      const style = window.getComputedStyle(element);
      return parseFloat(style.lineHeight) / parseFloat(style.fontSize);
    });
    const folderLineHeight = await folderRow.evaluate((element) => {
      const style = window.getComputedStyle(element);
      return parseFloat(style.lineHeight) / parseFloat(style.fontSize);
    });
    expect(fileLineHeight).toBeGreaterThanOrEqual(1.2);
    expect(folderLineHeight).toBeGreaterThanOrEqual(1.2);
  });

  test('renders a relative image file link through WebDAV', async ({ page }) => {
    let imageRequests = 0;
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (request.method() === 'GET' && url.pathname.endsWith('/webdav/notes/images/example.svg')) {
        imageRequests += 1;
      }
    });
    const imageOrg = `* Image
[[file:images/example.svg][WebDAV image]]
[[file:images/example.svg]]
`;
    const imageSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10" fill="#287a70"/></svg>';
    webdavMock.addMockFile('/notes/image.org', imageOrg);
    webdavMock.addMockFile('/notes/images/example.svg', Buffer.from(imageSvg));

    await signInViaLocalStorage(page);
    await page.goto('/file/notes/image.org');
    await page.locator('.title-line-text', { hasText: 'Image' }).click();

    const image = page.getByRole('img', { name: 'WebDAV image' });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBe(24);
    await expect.poll(() => imageRequests).toBe(1);

    await page.getByRole('link', { name: 'File browser' }).click();
    await expect(page.locator('.file-browser-container')).toBeVisible();
    await page.click('text=image.org');
    await expect(page.locator('.org-file-container')).toBeVisible();
    const reloadedImage = page.getByRole('img', { name: 'WebDAV image' });
    if (!(await reloadedImage.isVisible())) {
      await page.locator('.header').filter({ hasText: 'Image' }).first().click();
    }
    await expect(reloadedImage).toBeVisible();
    await expect.poll(() => reloadedImage.evaluate((element) => element.naturalWidth)).toBe(24);
    await expect.poll(() => imageRequests).toBe(2);

    await page.route('**/webdav/notes/images/example.svg', (route) => route.abort('failed'));
    await page.getByRole('link', { name: 'File browser' }).click();
    await expect(page.locator('.file-browser-container')).toBeVisible();
    await page.click('text=image.org');
    await expect(page.locator('.org-file-container')).toBeVisible();
    const offlineImage = page.getByRole('img', { name: 'WebDAV image' });
    if (!(await offlineImage.isVisible())) {
      await page.locator('.header').filter({ hasText: 'Image' }).first().click();
    }
    await expect(offlineImage).toBeVisible();
    await expect.poll(() => offlineImage.evaluate((element) => element.naturalWidth)).toBe(24);
    expect(imageRequests).toBe(3);

    const untitledImageResizeHandle = page.getByRole('button', {
      name: /^Resize image: \[file:images\/example\.svg\];/,
    });
    await untitledImageResizeHandle.click();
    const pathTextToggle = page.getByRole('button', {
      name: 'Show image: [file:images/example.svg]',
    });
    await expect(pathTextToggle).toHaveText('[file:images/example.svg]');
  });

  test('clears the binary image cache separately from the Org file cache', async ({ page }) => {
    const imageOrg = '* Image\n[[file:images/example.svg][Cached image]]\n';
    const imageSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><circle cx="12" cy="12" r="10" fill="#287a70"/></svg>';
    webdavMock.addMockFile('/notes/image.org', imageOrg);
    webdavMock.addMockFile('/notes/images/example.svg', Buffer.from(imageSvg));

    await signInViaLocalStorage(page);
    await page.goto('/file/notes/image.org');
    await page.locator('.title-line-text', { hasText: 'Image' }).click();
    const image = page.getByRole('img', { name: 'Cached image' });
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBe(24);

    await page.click('a[href="/settings"]');
    const cacheSettings = page.getByTestId('binary-cache-manager');
    await expect(cacheSettings.getByTestId('binary-cache-summary')).toContainText('1 cached item');
    await expect(cacheSettings.getByTestId('binary-cache-summary')).toContainText('B)');

    page.once('dialog', (dialog) => dialog.accept());
    await cacheSettings.getByTestId('binary-cache-clear').click();
    await expect(cacheSettings.getByTestId('binary-cache-summary')).toHaveText(
      '0 cached items (0 B)'
    );
  });

  test('uploads images beside the Org file and inserts links in title and body', async ({
    page,
  }) => {
    const orgContent = '* Heading\nBody text\n';
    const oldImage =
      '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12"><circle cx="6" cy="6" r="5" fill="#999"/></svg>';
    const newImage =
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="7" fill="#287a70"/></svg>';
    webdavMock.addMockFile('/notes/image.org', orgContent);
    webdavMock.addMockFile('/notes/photo test.svg', oldImage);

    await signInViaLocalStorage(page);
    await page.goto('/file/notes/image.org');
    await page.locator('.title-line-text', { hasText: 'Heading' }).click();
    await page.getByTestId('modern-edit-description').click();

    const buttonAppearance = (button) =>
      button.evaluate((element) => {
        const style = window.getComputedStyle(element);
        return {
          backgroundColor: style.backgroundColor,
          border: style.border,
          color: style.color,
          fontFamily: style.fontFamily,
          fontSize: style.fontSize,
          minHeight: style.minHeight,
          padding: style.padding,
        };
      });
    await expect(page.getByRole('button', { name: 'Add image' })).toBeVisible();
    expect(await buttonAppearance(page.getByRole('button', { name: 'Add image' }))).toEqual(
      await buttonAppearance(page.getByRole('button', { name: 'Insert timestamp' }))
    );

    const description = page.getByTestId('description-textarea');
    await description.evaluate((textarea) => {
      textarea.focus();
      textarea.setSelectionRange(textarea.value.length, textarea.value.length);
    });
    await page.getByTestId('add-image-description').click();
    await page.getByTestId('image-file-input').setInputFiles({
      name: 'photo test.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from(newImage),
    });
    const bodyLinkText = page.getByTestId('image-attachment-link-text');
    await expect(bodyLinkText).toHaveValue('photo test.svg');
    await bodyLinkText.fill('Body diagram');
    await page.getByTestId('insert-image-confirm').click();

    await expect(page.getByTestId('app-toast')).toContainText('Image uploaded');
    await expect(description).toHaveValue(
      'Body text\n[[file:photo%20test%20(2).svg][Body diagram]]'
    );
    await page
      .locator('[data-testid="drawer-outer-container"]')
      .click({ position: { x: 5, y: 5 } });
    await expect(page.locator('[data-testid="drawer-outer-container"]')).not.toBeVisible();
    await expect
      .poll(() => webdavMock.mockFiles.get('/notes/image.org'))
      .toContain('[[file:photo%20test%20(2).svg][Body diagram]]');
    expect(webdavMock.mockFiles.get('/notes/photo test.svg')).toBe(oldImage);
    expect(webdavMock.mockFiles.get('/notes/photo test (2).svg')).toBe(newImage);

    const bodyImage = page.getByRole('img', { name: 'Body diagram' });
    await expect(bodyImage).toBeVisible();
    await expect.poll(() => bodyImage.evaluate((element) => element.naturalWidth)).toBe(16);

    await page.locator('.title-line-text', { hasText: 'Heading' }).click();
    await page.getByTestId('modern-edit-title').click();
    await page.getByTestId('add-image-title').click();
    await page.getByTestId('image-file-input').setInputFiles({
      name: 'title diagram.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from(newImage),
    });
    const titleLinkText = page.getByTestId('image-attachment-link-text');
    await expect(titleLinkText).toHaveValue('title diagram.svg');
    await titleLinkText.fill('Title diagram');
    await page.getByTestId('insert-image-confirm').click();

    const title = page.getByTestId('titleLineInput');
    await expect(title).toHaveValue('Heading[[file:title%20diagram.svg][Title diagram]]');
    await title.press('Enter');
    await expect(page.locator('[data-testid="drawer-outer-container"]')).not.toBeVisible();
    await expect(page.getByRole('img', { name: 'Title diagram' })).toBeVisible();
    await expect.poll(() => webdavMock.mockFiles.get('/notes/title diagram.svg')).toBe(newImage);
  });

  test.describe('Settings', () => {
    test('persists interface style and independent header gesture preferences', async ({
      page,
    }) => {
      await signInViaLocalStorage(page);
      await page.click('a[href="/settings"]');
      await expect(page.getByTestId('setting-visual-style')).toBeVisible();

      const visualStyleSetting = page.getByTestId('setting-visual-style');
      await expect(visualStyleSetting.locator('.tab-buttons__btn--selected')).toHaveText('Modern');

      const swipeSetting = page.getByTestId('setting-header-swipe-actions');
      const dragSetting = page.getByTestId('setting-header-drag-reordering');
      await expect(swipeSetting.locator('.switch')).toHaveCSS('width', '48px');
      await expect(swipeSetting.locator('.switch')).toHaveCSS('height', '28px');
      await expect(swipeSetting.locator('.switch__grabber')).toHaveCSS('width', '22px');
      await swipeSetting.locator('.switch').click();
      await dragSetting.locator('.switch').click();

      await expect
        .poll(() =>
          page.evaluate(() => ({
            visualStyle: localStorage.getItem('visualStyle'),
            swipe: localStorage.getItem('enableHeaderSwipeActions'),
            drag: localStorage.getItem('enableHeaderDragReordering'),
          }))
        )
        .toEqual({ visualStyle: 'Modern', swipe: 'true', drag: 'true' });

      const expectedModernColor = await page.evaluate(() => {
        const probe = document.createElement('span');
        probe.style.backgroundColor = 'var(--blue)';
        document.body.appendChild(probe);
        const color = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return color;
      });
      await expect(swipeSetting.locator('.switch')).toHaveCSS(
        'background-color',
        expectedModernColor
      );

      await visualStyleSetting.getByText('Legacy').click();
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('visualStyle')))
        .toBe('Legacy');

      await page.reload({ waitUntil: 'load' });
      await expect(
        page.getByTestId('setting-visual-style').locator('.tab-buttons__btn--selected')
      ).toHaveText('Legacy');
      await expect(page.getByTestId('setting-header-swipe-actions').locator('.switch')).toHaveCSS(
        'background-color',
        'rgb(238, 232, 213)'
      );
      await expect(page.getByTestId('setting-header-drag-reordering').locator('.switch')).toHaveCSS(
        'background-color',
        'rgb(238, 232, 213)'
      );
      await expect(page.getByTestId('setting-header-swipe-actions').locator('.switch')).toHaveCSS(
        'width',
        '90px'
      );
      await expect(
        page.getByTestId('setting-header-swipe-actions').locator('.switch__grabber')
      ).toHaveCSS('width', '42px');
    });

    test('configures and persists an exact Org text size', async ({ page }) => {
      await signInViaLocalStorage(page);
      await page.click('a[href="/settings"]');

      const slider = page.getByTestId('org-font-size-slider');
      const sizeValue = page.getByTestId('org-font-size-value');
      await expect(slider).toHaveValue('15');
      await expect(sizeValue).toHaveText('15 px');
      await expect(page.locator('.entry-container')).toHaveCSS('font-size', '15px');

      await slider.focus();
      await slider.press('ArrowRight');
      await slider.press('ArrowRight');

      await expect(slider).toHaveValue('17');
      await expect(sizeValue).toHaveText('17 px');
      await expect(page.locator('.entry-container')).toHaveCSS('font-size', '17px');
      await expect.poll(() => page.evaluate(() => localStorage.getItem('fontSize'))).toBe('17');

      await page.reload({ waitUntil: 'load' });
      await expect(page.getByTestId('org-font-size-slider')).toHaveValue('17');
      await expect(page.locator('.entry-container')).toHaveCSS('font-size', '17px');
    });

    test('gives top-bar back and Settings controls 44px hit targets', async ({ page }) => {
      await signInViaLocalStorage(page);

      const header = page.locator('.header-bar');
      const fileBrowserBack = page.getByTestId('header-file-browser-back');
      const fileBrowserBackBounds = await fileBrowserBack.boundingBox();
      const fileBrowserBackIconBounds = await fileBrowserBack.locator('i').boundingBox();
      const headerBounds = await header.boundingBox();
      expect(headerBounds.height).toBe(60);
      const settingsLink = page.locator('a[href="/settings"]');
      const fileBrowserSettingsBounds = await settingsLink.boundingBox();
      expect(fileBrowserBackBounds.width).toBe(44);
      expect(fileBrowserBackBounds.height).toBe(44);
      expect(fileBrowserSettingsBounds.width).toBeGreaterThanOrEqual(44);
      expect(fileBrowserSettingsBounds.height).toBeGreaterThanOrEqual(44);
      const fileBrowserTitleBounds = await page
        .getByTestId('header-current-directory')
        .boundingBox();
      expect(
        Math.abs(
          headerBounds.x +
            headerBounds.width / 2 -
            (fileBrowserTitleBounds.x + fileBrowserTitleBounds.width / 2)
        )
      ).toBeLessThan(1);
      expect(fileBrowserBackBounds.x - headerBounds.x).toBeCloseTo(
        headerBounds.x +
          headerBounds.width -
          (fileBrowserSettingsBounds.x + fileBrowserSettingsBounds.width),
        0
      );

      await settingsLink.click();
      const backButton = page.getByTestId('header-file-browser-back');
      const backBounds = await backButton.boundingBox();
      expect(backBounds.width).toBeGreaterThanOrEqual(44);
      expect(backBounds.height).toBeGreaterThanOrEqual(44);
      const settingsHeaderBounds = await header.boundingBox();
      const settingsTitleBounds = await page.locator('.header-bar__title').boundingBox();
      expect(settingsHeaderBounds.height).toBe(60);
      expect(settingsHeaderBounds.height).toBe(headerBounds.height);
      expect(
        Math.abs(
          settingsHeaderBounds.x +
            settingsHeaderBounds.width / 2 -
            (settingsTitleBounds.x + settingsTitleBounds.width / 2)
        )
      ).toBeLessThan(1);

      await backButton.click();
      await expect(page.locator('.file-browser-container')).toBeVisible();
      await page.getByText('test.org', { exact: true }).click();
      await expect(page.locator('.org-file-container')).toBeVisible();
      const orgFileBack = page.getByTestId('header-org-file-browser-back');
      const orgFileBackBounds = await orgFileBack.boundingBox();
      const orgFileBackIconBounds = await orgFileBack.locator('i').boundingBox();
      expect(orgFileBackBounds.width).toBe(44);
      expect(orgFileBackBounds.height).toBe(44);
      expect(orgFileBackBounds.x).toBe(fileBrowserBackBounds.x);
      expect(orgFileBackBounds.y).toBe(fileBrowserBackBounds.y);
      expect(
        Math.abs(
          orgFileBackIconBounds.x +
            orgFileBackIconBounds.width / 2 -
            (fileBrowserBackIconBounds.x + fileBrowserBackIconBounds.width / 2)
        )
      ).toBeLessThan(1);
    });

    test('does not make the open file name a header-selection control', async ({ page }) => {
      await signInViaLocalStorage(page);
      await page.evaluate(() => localStorage.setItem('shouldShowTitleInOrgFile', 'true'));
      await page.reload({ waitUntil: 'load' });
      await page.click('text=test.org');
      await expect(page.locator('.org-file-container')).toBeVisible();

      const fileTitle = page.getByTestId('header-file-title');
      await expect(fileTitle.locator('.header-bar__title-text')).toHaveText('test');
      await expect(fileTitle).toHaveCSS('cursor', 'default');

      await page.locator('.title-line-text', { hasText: 'Sample File' }).click();
      const editTitleButton = page.getByTestId('modern-edit-title');
      await expect(editTitleButton).not.toHaveClass(/btn--disabled/);
      await fileTitle.click();
      await expect(editTitleButton).not.toHaveClass(/btn--disabled/);
    });

    test('uses available header width for a long Org filename', async ({ page }) => {
      const fileName = 'project-notes-for-the-comprehensive-quarterly-review';
      webdavMock.addMockFile(`/${fileName}.org`, SAMPLE_ORG_CONTENT);
      await signInViaLocalStorage(page);
      await page.evaluate(() => localStorage.setItem('shouldShowTitleInOrgFile', 'true'));
      await page.reload({ waitUntil: 'load' });
      await page.getByText(`${fileName}.org`, { exact: true }).click();
      await expect(page.locator('.org-file-container')).toBeVisible();

      const titleText = page.getByTestId('header-file-title').locator('.header-bar__title-text');
      await expect(titleText).toHaveText(fileName);
      const titleMetrics = await titleText.evaluate((element) => ({
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
      }));
      expect(titleMetrics.scrollWidth).toBeLessThanOrEqual(titleMetrics.clientWidth);
    });
  });

  test.describe('File Operations', () => {
    test('uses the global progress bar without moving file or folder titles', async ({ page }) => {
      webdavMock.addMockFile('/notes/greetings/greetings.org', '* Inside\n');
      let releaseDirectoryResponse;
      const directoryResponse = new Promise((resolve) => {
        releaseDirectoryResponse = resolve;
      });
      await page.route('**/webdav/notes/greetings**', async (route) => {
        if (route.request().method() === 'PROPFIND') {
          await directoryResponse;
        }
        await route.fallback();
      });
      let releaseFileResponse;
      const fileResponse = new Promise((resolve) => {
        releaseFileResponse = resolve;
      });
      await page.route('**/webdav/notes/greetings/greetings.org', async (route) => {
        if (route.request().method() === 'GET') {
          await fileResponse;
        }
        await route.fallback();
      });
      await signInViaLocalStorage(page);
      await page.evaluate(() => localStorage.setItem('shouldShowTitleInOrgFile', 'true'));
      await page.reload({ waitUntil: 'load' });
      await page.goto('/files/notes/greetings');

      const directoryName = page.getByTestId('header-current-directory');
      const backButton = page.getByTestId('header-file-browser-back');
      await expect(directoryName).toHaveText('greetings');
      const activityProgress = page.getByTestId('activity-progress');
      await expect(activityProgress).toBeVisible();
      await expect(activityProgress).toHaveCSS('position', 'fixed');
      await expect(activityProgress).toHaveCSS('height', '2px');
      await expect(directoryName.locator('.header-bar__title-text')).toHaveText('greetings');
      await expect(page.getByTestId('header-directory-loading')).toHaveCount(0);
      releaseDirectoryResponse();
      await expect(activityProgress).toHaveClass(/sync-progress-indicator--finishing/);
      const finishingBar = activityProgress.locator('.sync-progress-indicator__bar');
      await expect(finishingBar).toHaveCSS('animation-name', 'sync-progress-finish');
      const [trackWidth, barWidth] = await Promise.all([
        activityProgress.evaluate((element) => getComputedStyle(element).width),
        finishingBar.evaluate((element) => getComputedStyle(element).width),
      ]);
      expect(barWidth).toBe(trackWidth);
      await expect(backButton).toHaveAttribute('aria-label', 'Back');
      await expect(backButton).not.toContainText('notes');

      const getTitleLineHeightRatio = (title) =>
        title.evaluate((element) => {
          const style = window.getComputedStyle(element);
          return parseFloat(style.lineHeight) / parseFloat(style.fontSize);
        });
      const centerOffset = await directoryName.evaluate((title) => {
        const headerBounds = title.closest('.header-bar').getBoundingClientRect();
        const titleBounds = title.getBoundingClientRect();
        return Math.abs(
          headerBounds.left + headerBounds.width / 2 - (titleBounds.left + titleBounds.width / 2)
        );
      });
      expect(centerOffset).toBeLessThan(1);
      expect(
        await getTitleLineHeightRatio(directoryName.locator('.header-bar__title-text'))
      ).toBeGreaterThanOrEqual(1.29);

      await expect(activityProgress).toHaveCount(0);
      await page.goto('/file/notes/greetings/greetings.org');
      const orgFileTitle = page.locator('.header-bar__title-text');
      await expect(orgFileTitle).toHaveText('greetings');
      await expect(activityProgress).toBeVisible();
      await expect(page.getByTestId('header-file-loading')).toHaveCount(0);
      releaseFileResponse();
      expect(await getTitleLineHeightRatio(orgFileTitle)).toBeGreaterThanOrEqual(1.29);
    });

    test('syncs selected folders and marks per-file offline status', async ({ page }) => {
      webdavMock.addMockFile('/notes/keep/cached.org', '* Kept offline\n');
      webdavMock.addMockFile('/notes/outside/not-cached.org', '* Outside the scope\n');
      await signInViaLocalStorage(page);
      await page.goto('/settings');

      const scope = page.getByTestId('org-sync-folder-scope');
      await scope.getByTestId('org-sync-folder-scope-mode').selectOption('include');
      await scope.getByTestId('org-sync-folder-scope-browse').click();
      await scope
        .locator('[data-testid="org-sync-folder-row"][data-folder-path="/notes"]')
        .getByTestId('org-sync-folder-open')
        .click();
      await scope
        .locator('[data-testid="org-sync-folder-row"][data-folder-path="/notes/keep"]')
        .getByTestId('org-sync-folder-checkbox')
        .check();
      await scope.getByTestId('org-sync-folder-scope-apply').click();

      const setting = page.getByTestId('sync-all-org-files-setting');
      await setting.locator('.switch').click();
      await expect(page.getByTestId('sync-all-org-files-status')).toContainText(
        'Checked 1 remote Org file(s) in selected folders; updated 1'
      );

      await page.goto('/files/notes/keep');
      await expect(
        page.getByRole('img', {
          name: 'Cached for offline use and included in automatic sync.',
        })
      ).toBeVisible();

      await page.goto('/files/notes/outside');
      await expect(
        page.getByRole('img', {
          name: 'Not cached for offline use; outside automatic all-file sync scope.',
        })
      ).toBeVisible();
    });

    test('shows action feedback in a small bottom toast', async ({ page }) => {
      await signInViaLocalStorage(page);
      await expect(page.getByTestId('app-toast')).toHaveCount(0);

      await page.evaluate(() => {
        window.prompt = () => 'created';
      });
      await page.getByTitle('Add new Org file').click();

      const toast = page.getByTestId('app-toast');
      await expect(toast).toContainText('File created');
      await expect(toast).toHaveCSS('position', 'fixed');
      await expect(toast).toHaveCSS('bottom', '84px');
      await expect(page.getByText('created.org')).toBeVisible();
    });

    test('3. should display file listing', async ({ page }) => {
      await signInViaLocalStorage(page);

      // Wait for file browser to be visible
      await expect(page.locator('.file-browser-container')).toBeVisible();

      // Verify the sample file appears in the listing
      await expect(page.locator('text=test.org')).toBeVisible();
    });

    test('4. should open file from WebDAV', async ({ page }) => {
      await signInViaLocalStorage(page);

      // Wait for file browser
      await expect(page.locator('.file-browser-container')).toBeVisible();

      // Click on the test file
      await page.click('text=test.org');

      // Wait for org file container to appear
      await expect(page.locator('.org-file-container')).toBeVisible({
        timeout: 20000,
      });

      // Verify content is loaded - top level headers should be visible
      await expect(page.locator('text=Sample File')).toBeVisible();
      await expect(page.locator('text=Notes')).toBeVisible();

      // Expand "Sample File" to show nested headers
      const sampleFileHeader = page.locator('.header').filter({ hasText: 'Sample File' }).first();
      await sampleFileHeader.click();

      // Now nested headers should be visible
      await expect(page.locator('text=Some task')).toBeVisible();
    });

    test('reuses a cached Org file after reload when its ETag is unchanged', async ({ page }) => {
      let fileGets = 0;
      let fileStats = 0;
      page.on('request', (request) => {
        const url = new URL(request.url());
        if (!url.pathname.endsWith('/webdav/test.org')) return;
        if (request.method() === 'GET') fileGets += 1;
        if (request.method() === 'PROPFIND') fileStats += 1;
      });

      await signInViaLocalStorage(page);
      await expect(page.locator('.file-browser-container')).toBeVisible();
      await page.click('text=test.org');
      await expect(page.locator('.org-file-container')).toBeVisible();
      await expect(page.locator('text=Sample File')).toBeVisible();
      await expect.poll(() => fileGets).toBe(1);

      await page.reload({ waitUntil: 'load' });
      await expect(page.locator('.org-file-container')).toBeVisible();
      await expect(page.locator('text=Sample File')).toBeVisible();
      await expect.poll(() => fileStats).toBe(2);
      expect(fileGets).toBe(1);
    });

    test('searches an unopened nested Org file when global search is enabled', async ({ page }) => {
      webdavMock.addMockFile('/notes/unopened.org', '* Outside selected folder\n');
      webdavMock.addMockFile('/notes/italiane/secondi/unopened.org', '* GlobalSearchNeedle\n');
      webdavMock.addMockFile('/outside.org', '* GlobalSearchNeedle\n');
      webdavMock.rateLimitNextGet('/notes/italiane/secondi/unopened.org');
      let selectedFileGets = 0;
      let siblingFileGets = 0;
      let outsideFileGets = 0;
      page.on('request', (request) => {
        if (request.method() !== 'GET') return;
        const path = new URL(request.url()).pathname;
        if (path.endsWith('/webdav/notes/italiane/secondi/unopened.org')) selectedFileGets += 1;
        if (path.endsWith('/webdav/notes/unopened.org')) siblingFileGets += 1;
        if (path.endsWith('/webdav/outside.org')) outsideFileGets += 1;
      });

      await signInViaLocalStorage(page);
      await page.click('text=test.org');
      await expect(page.locator('.org-file-container')).toBeVisible();
      await page.getByTitle('Show Search / Task List').click();
      const globalSearchToggle = page.getByTestId('global-search-options-toggle');
      const globalSearchPanel = page.locator('#global-search-options');
      await expect(globalSearchToggle).toHaveAttribute('aria-expanded', 'false');
      await expect(globalSearchPanel).toBeHidden();
      const filterPrecedesGlobalSearch = await page.evaluate(() => {
        const filter = document.querySelector('[data-testid="search-filter-input"]');
        const toggle = document.querySelector('[data-testid="global-search-options-toggle"]');
        return !!(filter.compareDocumentPosition(toggle) & Node.DOCUMENT_POSITION_FOLLOWING);
      });
      expect(filterPrecedesGlobalSearch).toBe(true);
      await globalSearchToggle.click();
      await expect(globalSearchPanel).toBeVisible();
      await expect(page.getByTestId('search-all-org-files')).not.toBeChecked();
      await expect(page.getByTestId('search-all-org-files')).toBeDisabled();
      await globalSearchToggle.click();
      await expect(globalSearchPanel).toBeHidden();
      await globalSearchToggle.click();
      await expect(globalSearchPanel).toBeVisible();
      await page.getByTestId('search-filter-input').fill('GlobalSearchNeedle');
      await expect(page.getByTestId('search-all-org-files')).toBeEnabled();
      const rootInput = page.getByTestId('search-root-folder');
      await rootInput.fill('no');
      await expect(
        page.locator('#global-search-folder-suggestions option[value="notes/"]')
      ).toHaveCount(1);
      await rootInput.fill('notes/');
      await expect(
        page.locator('#global-search-folder-suggestions option[value="notes/"]')
      ).toHaveCount(1);
      await expect(
        page.getByText('No matching folders found; you can still enter the path manually.')
      ).toHaveCount(0);
      await rootInput.fill('notes/it');
      await expect(
        page.locator('#global-search-folder-suggestions option[value="notes/italiane/"]')
      ).toHaveCount(1);
      await rootInput.fill('notes/italiane/');
      await expect(
        page.locator('#global-search-folder-suggestions option[value="notes/italiane/"]')
      ).toHaveCount(1);
      await rootInput.fill('notes/italiane/se');
      await expect(
        page.locator('#global-search-folder-suggestions option[value="notes/italiane/secondi/"]')
      ).toHaveCount(1);
      await rootInput.fill('notes/italiane/secondi/');
      await page.getByTestId('search-all-org-files').check();

      await expect(
        page.getByText('The backend is rate limiting requests; retrying automatically.')
      ).toBeVisible();
      await expect(
        page.getByText('Indexed 1 Org file(s) under /notes/italiane/secondi.')
      ).toBeVisible({ timeout: 20000 });
      await expect(page.getByText('GlobalSearchNeedle', { exact: true })).toBeVisible();
      expect(selectedFileGets).toBe(2);
      expect(siblingFileGets).toBe(0);
      expect(outsideFileGets).toBe(0);

      await page.getByTestId('search-filter-input').fill('NextQuery');
      await expect(page.getByTestId('search-all-org-files')).not.toBeChecked();
    });

    test('5. should save file changes', async ({ page }) => {
      await signInViaLocalStorage(page);

      // Wait for file browser and click on test file
      await expect(page.locator('.file-browser-container')).toBeVisible();
      await page.click('text=test.org');

      // Wait for org file to load
      await expect(page.locator('.org-file-container')).toBeVisible({
        timeout: 10000,
      });

      // Click on a header to select it
      const header = page.locator('.header').filter({ hasText: 'Sample File' }).first();
      await header.click();

      // Modern keeps title editing in the global bottom toolbar.
      await expect(page.getByTestId('modern-edit-title')).not.toHaveClass(/btn--disabled/);
      await page.getByTestId('modern-edit-title').click();

      // Wait for title editor modal
      await expect(page.locator('.drawer-modal__title:has-text("Edit title")')).toBeVisible();

      // Change the title
      const titleInput = page.locator('[data-testid="titleLineInput"]');
      await titleInput.fill('* Modified Sample File');
      await titleInput.press('Enter'); // Press Enter to save

      // Wait for drawer to close (save happened)
      await expect(page.locator('[data-testid="drawer-outer-container"]')).not.toBeVisible();

      // Verify the title was changed in the UI
      await expect(page.locator('text=Modified Sample File')).toBeVisible();

      // The change is pushed to the server, after a backup of the original
      await expect
        .poll(() => webdavMock.mockFiles.get('/test.org'))
        .toContain('* Modified Sample File');
      expect(webdavMock.mockFiles.get('/test.org.organice-bak')).toBe(SAMPLE_ORG_CONTENT);
    });
  });

  test.describe('Error Handling', () => {
    test('7. should handle auth failure', async ({ page }) => {
      // Clear the default mocks first
      await webdavMock.clearAllRoutes();

      // Set up mock to return 401 for auth check
      await page.route('**/webdav/**', async (route) => {
        await route.fulfill({
          status: 401,
          body: 'Unauthorized',
        });
      });

      // Try to sign in - this should fail
      await page.goto('/sign_in');
      await page.click('a[href="#webdav"]');
      await page.waitForSelector('#webdavLogin', { state: 'visible' });

      await page.fill('#input-webdav-url', DEFAULT_CREDENTIALS.url);
      await page.fill('#input-webdav-user', 'wronguser');
      await page.fill('#input-webdav-password', 'wrongpass');
      await page.click('text=Sign-in');

      // A rejected login signs out again and returns to the landing page
      await expect(page.getByTestId('landing-sign-in-hero')).toBeVisible();
      await expect
        .poll(() => page.evaluate(() => localStorage.getItem('authenticatedSyncService')))
        .toBeNull();
      await expect(page.locator('.file-browser-container')).toHaveCount(0);
    });

    test('8. should handle network errors', async ({ page }) => {
      await signInViaLocalStorage(page);
      await expect(page.locator('.file-browser-container')).toBeVisible();

      // Now override the route to fail
      await webdavMock.clearAllRoutes();
      await page.route('**/webdav/**', async (route) => {
        await route.abort('failed');
      });

      // Opening a file now fails with an error message instead of a crash
      await page.click('text=test.org');
      await expect(page.getByText('Could not load /test.org: Error: Network Error')).toBeVisible();
    });
  });
});
