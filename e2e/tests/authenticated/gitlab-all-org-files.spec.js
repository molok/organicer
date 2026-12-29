import { test, expect } from '../../fixtures.js';

test('uses GitLab commit checkpoints and fetches only changed Org files', async ({
  page,
  sample,
}, testInfo) => {
  let branchSha = 'head-1';
  let fileCommitSha = 'file-commit-1';
  let fileContents = '* First GitLab version\n';
  let branchRequests = 0;
  let treeRequests = 0;
  let compareRequests = 0;
  let metadataRequests = 0;
  let contentRequests = 0;
  let notifyFirstContent;
  let releaseFirstContent;
  let holdFirstContent = true;
  const firstContentRequested = new Promise((resolve) => {
    notifyFirstContent = resolve;
  });

  await page.route('https://gitlab.com/api/v4/**', async (route) => {
    const request = route.request();
    const corsHeaders = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization,content-type',
      'access-control-allow-methods': 'GET,HEAD,POST,OPTIONS',
      'access-control-expose-headers':
        'x-gitlab-last-commit-id,x-gitlab-blob-id,x-gitlab-content-sha256',
    };

    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }

    const url = new URL(request.url());
    const jsonHeaders = { ...corsHeaders, 'content-type': 'application/json' };
    if (url.pathname === '/api/v4/projects/test-project') {
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify({ default_branch: 'main' }),
      });
    } else if (url.pathname.endsWith('/repository/branches/main')) {
      branchRequests += 1;
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify({ commit: { id: branchSha } }),
      });
    } else if (url.pathname.endsWith('/repository/compare')) {
      compareRequests += 1;
      expect(url.searchParams.get('from')).toBe('head-1');
      expect(url.searchParams.get('to')).toBe('head-2');
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify({
          compare_timeout: false,
          diffs: [{ old_path: 'notes.org', new_path: 'notes.org' }],
        }),
      });
    } else if (url.pathname.endsWith('/repository/tree')) {
      treeRequests += 1;
      await route.fulfill({
        status: 200,
        headers: jsonHeaders,
        body: JSON.stringify([
          { id: 'blob-1', name: 'notes.org', type: 'blob', path: 'notes.org' },
        ]),
      });
    } else if (url.pathname.endsWith('/repository/files/.organice-config.json/raw')) {
      await route.fulfill({ status: 404, headers: jsonHeaders, body: '{"message":"Not found"}' });
    } else if (
      url.pathname.endsWith('/repository/files/notes.org') &&
      request.method() === 'HEAD'
    ) {
      metadataRequests += 1;
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'x-gitlab-last-commit-id': fileCommitSha },
      });
    } else if (url.pathname.endsWith('/repository/files/notes.org/raw')) {
      contentRequests += 1;
      if (holdFirstContent) {
        holdFirstContent = false;
        notifyFirstContent();
        await new Promise((resolve) => {
          releaseFirstContent = resolve;
        });
      }
      await route.fulfill({
        status: 200,
        headers: {
          ...corsHeaders,
          'content-type': 'text/plain',
          'x-gitlab-last-commit-id': fileCommitSha,
        },
        body: fileContents,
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

  const setting = page.getByTestId('sync-all-org-files-setting');
  await expect(setting).toBeVisible();
  await page.goto('/sample');
  await sample.expand('Syncing');
  await expect(
    page.getByText('To keep every remote Org file cached and current on this device')
  ).toBeVisible();
  await expect(
    page.getByText('While this sync runs, a thin progress strip stays at the top of the app')
  ).toBeVisible();
  await page.goto('/settings');
  await setting.locator('.switch').click();

  await expect.poll(() => contentRequests).toBe(1);
  await firstContentRequested;
  try {
    await expect(page.getByTestId('global-sync-progress')).toBeVisible();
    await expect(page.getByTestId('sync-all-org-files-status')).toContainText(
      'Checking Org files: 0/1'
    );
  } finally {
    if (releaseFirstContent) releaseFirstContent();
  }

  await expect.poll(() => treeRequests).toBe(1);
  await expect.poll(() => contentRequests).toBe(1);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem('orgSyncCheckpoint:GitLab%3Atest-project'))
    )
    .toContain('head-1');
  await expect(page.getByTestId('sync-all-org-files-status')).toContainText('updated 1');
  await testInfo.attach('keep-all-org-files-setting.png', {
    body: await setting.screenshot(),
    contentType: 'image/png',
  });

  const branchRequestsBeforeNoOp = branchRequests;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => branchRequests).toBe(branchRequestsBeforeNoOp + 1);
  expect(treeRequests).toBe(1);
  expect(contentRequests).toBe(1);
  expect(compareRequests).toBe(0);

  branchSha = 'head-2';
  fileCommitSha = 'file-commit-2';
  fileContents = '* Updated from GitLab\n';
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => compareRequests).toBe(1);
  await expect.poll(() => contentRequests).toBe(2);
  expect(treeRequests).toBe(2);
  expect(metadataRequests).toBe(1);
  await expect(page.getByTestId('sync-all-org-files-status')).toContainText('updated 1');

  await page.goto('/file/notes.org');
  await expect(page.locator('.title-line-text')).toContainText('Updated from GitLab');
  await expect(page.locator('.header-bar__last-modified')).toContainText('Modified:');
  const titleLayout = await page.locator('.header-bar__title').evaluate((title) => {
    const titleText = title.querySelector('.header-bar__title-text');
    const modifiedAt = title.querySelector('.header-bar__last-modified');
    return {
      titleWidth: title.getBoundingClientRect().width,
      headerWidth: title.parentElement.getBoundingClientRect().width,
      titleWhiteSpace: window.getComputedStyle(titleText).whiteSpace,
      modifiedAtWhiteSpace: window.getComputedStyle(modifiedAt).whiteSpace,
    };
  });
  expect(titleLayout.titleWidth).toBeGreaterThan(titleLayout.headerWidth * 0.6);
  expect(titleLayout.titleWhiteSpace).toBe('nowrap');
  expect(titleLayout.modifiedAtWhiteSpace).toBe('nowrap');
});
