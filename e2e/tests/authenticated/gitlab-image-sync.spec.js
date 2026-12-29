import { test, expect } from '../../fixtures.js';

test('optionally caches GitLab repository images in the binary cache', async ({ page, sample }) => {
  let branchSha = 'head-1';
  let fileCommitSha = 'file-commit-1';
  let imageBlobId = 'image-blob-1';
  let orgFileRequests = 0;
  let imageMetadataRequests = 0;
  let imageBlobRequests = 0;
  let failImageMetadata = false;

  const corsHeaders = {
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'authorization,content-type',
    'access-control-allow-methods': 'GET,HEAD,POST,OPTIONS',
    'access-control-expose-headers':
      'x-gitlab-last-commit-id,x-gitlab-blob-id,x-gitlab-content-sha256',
  };
  const jsonHeaders = { ...corsHeaders, 'content-type': 'application/json' };
  const orgContents = '* Image\n[[file:images/diagram.svg][GitLab diagram]]\n';
  const imageContents =
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="teal"/></svg>';

  await page.route('https://gitlab.com/api/v4/**', async (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }

    const url = new URL(request.url());
    if (url.pathname === '/api/v4/projects/test-project') {
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify({ default_branch: 'main' }),
      });
    } else if (url.pathname.endsWith('/repository/branches/main')) {
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify({ commit: { id: branchSha } }),
      });
    } else if (url.pathname.endsWith('/repository/tree')) {
      const listing =
        url.searchParams.get('path') === 'images'
          ? [
              {
                id: 'image-blob',
                name: 'diagram.svg',
                type: 'blob',
                path: 'images/diagram.svg',
              },
            ]
          : [
              { id: 'org-blob', name: 'notes.org', type: 'blob', path: 'notes.org' },
              { id: 'images-tree', name: 'images', type: 'tree', path: 'images' },
            ];
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify(listing),
      });
    } else if (
      request.method() === 'HEAD' &&
      url.pathname.endsWith('/repository/files/images%2Fdiagram.svg')
    ) {
      imageMetadataRequests += 1;
      if (failImageMetadata) {
        await route.abort('failed');
        return;
      }
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'x-gitlab-blob-id': imageBlobId },
      });
    } else if (
      request.method() === 'HEAD' &&
      url.pathname.endsWith('/repository/files/notes.org')
    ) {
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'x-gitlab-last-commit-id': fileCommitSha },
      });
    } else if (url.pathname.endsWith('/repository/files/notes.org/raw')) {
      orgFileRequests += 1;
      await route.fulfill({
        status: 200,
        headers: {
          ...corsHeaders,
          'content-type': 'text/plain',
          'x-gitlab-last-commit-id': fileCommitSha,
        },
        body: orgContents,
      });
    } else if (url.pathname.endsWith('/repository/files/images%2Fdiagram.svg/raw')) {
      imageBlobRequests += 1;
      await route.fulfill({
        status: 200,
        headers: {
          ...corsHeaders,
          'content-type': 'image/svg+xml',
          'x-gitlab-blob-id': imageBlobId,
        },
        body: imageContents,
      });
    } else if (url.pathname.endsWith(`/repository/commits/${fileCommitSha}`)) {
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify({
          authored_date: '2026-12-01T00:00:00.000Z',
          committed_date: '2026-12-01T00:00:00.000Z',
        }),
      });
    } else {
      await route.fulfill({
        status: 404,
        headers: jsonHeaders,
        body: JSON.stringify({ message: 'Not found' }),
      });
    }
  });

  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem('authenticatedSyncService', 'GitLab');
    localStorage.setItem('gitLabProject', 'test-project');
    localStorage.setItem('gitLabRequestsPerMinute', '2000');
    localStorage.setItem('shouldStoreSettingsInSyncBackend', 'false');
    localStorage.setItem('shouldSyncAllOrgFiles', 'false');
    localStorage.setItem(
      'oauth2authcodepkce-state',
      JSON.stringify({
        authorizationCode: 'e2e-auth-code',
        hasAuthCodeBeenExchangedForAccessToken: true,
        isHTTPDecoratorActive: true,
        accessToken: {
          value: 'e2e-access-token',
          expiry: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
        },
      })
    );
  });
  await page.goto('/settings');

  const imageSetting = page.getByTestId('gitlab-image-sync-setting');
  await expect(imageSetting).toBeVisible();
  await page.goto('/sample');
  await sample.expand('Syncing');
  await expect(page.getByText('Sync GitLab repository images is off by default.')).toBeVisible();

  await page.goto('/settings');
  await page.getByTestId('sync-all-org-files-setting').locator('.switch').click();
  await expect.poll(() => orgFileRequests).toBe(1);
  await expect(page.getByTestId('sync-all-org-files-status')).toContainText('updated 1');
  expect(imageMetadataRequests).toBe(0);
  expect(imageBlobRequests).toBe(0);

  await imageSetting.locator('.switch').click();
  await expect.poll(() => imageBlobRequests).toBe(1);
  await expect(page.getByTestId('sync-all-org-files-status')).toContainText(
    'Synced 1 GitLab image(s) to the binary cache'
  );
  const cacheContents = await page.evaluate(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('organice');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(['files', 'binaryCache'], 'readonly');
    const imageRequest = transaction
      .objectStore('binaryCache')
      .get(JSON.stringify(['GitLab:test-project', '/images/diagram.svg']));
    const orgFileRequest = transaction.objectStore('files').get('/images/diagram.svg');
    const [imageRecord, orgFileRecord] = await Promise.all([
      new Promise((resolve, reject) => {
        imageRequest.onsuccess = () => resolve(imageRequest.result);
        imageRequest.onerror = () => reject(imageRequest.error);
      }),
      new Promise((resolve, reject) => {
        orgFileRequest.onsuccess = () => resolve(orgFileRequest.result);
        orgFileRequest.onerror = () => reject(orgFileRequest.error);
      }),
    ]);
    database.close();
    return {
      imageIsInBinaryCache: !!imageRecord,
      imageIsInOrgFileStore: !!orgFileRecord,
    };
  });
  expect(cacheContents).toEqual({
    imageIsInBinaryCache: true,
    imageIsInOrgFileStore: false,
  });

  failImageMetadata = true;
  await page.goto('/file/notes.org');
  await page.locator('.title-line-text', { hasText: 'Image' }).click();
  const image = page.getByRole('img', { name: 'GitLab diagram' });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBe(24);
  expect(imageBlobRequests).toBe(1);
});
