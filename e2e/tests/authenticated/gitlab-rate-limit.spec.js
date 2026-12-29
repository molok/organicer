import { test, expect } from '@playwright/test';

test('configures and shows the GitLab API request rate', async ({ page }) => {
  await page.route('https://gitlab.com/api/v4/**', async (route) => {
    const request = route.request();
    const corsHeaders = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization,content-type',
      'access-control-allow-methods': 'GET,HEAD,POST,OPTIONS',
    };

    if (request.method() === 'OPTIONS') {
      await route.fulfill({ status: 204, headers: corsHeaders });
      return;
    }

    const url = new URL(request.url());
    if (url.pathname === '/api/v4/projects/test-project') {
      await route.fulfill({
        status: 200,
        headers: { ...corsHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ default_branch: 'main' }),
      });
      return;
    }

    await route.fulfill({
      status: 404,
      headers: { ...corsHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ message: 'Not found' }),
    });
  });

  await page.goto('/');
  await page.evaluate(() => {
    localStorage.setItem('authenticatedSyncService', 'GitLab');
    localStorage.setItem('gitLabProject', 'test-project');
    localStorage.setItem('shouldStoreSettingsInSyncBackend', 'false');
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

  const rateLimitSetting = page.getByTestId('gitlab-requests-per-minute-input');
  await expect(rateLimitSetting).toBeVisible();
  await expect(rateLimitSetting).toHaveValue('90');
  await rateLimitSetting.fill('750');
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('gitLabRequestsPerMinute')))
    .toBe('750');

  await page.goto('/sample');
  await page.getByTitle('Show Search / Task List').click();
  await page.getByTestId('global-search-options-toggle').click();
  await expect(page.getByText('GitLab limit: 750 requests/minute.')).toBeVisible();
  await page.getByRole('link', { name: 'Configure' }).click();
  await expect(rateLimitSetting).toBeVisible();
  await expect(rateLimitSetting).toHaveValue('750');
});
