/* global require */
const http = require('node:http');
const {
  DEFAULT_REDIRECT_URI,
  OAuthDiagnosticError,
  buildAuthorizationUrl,
  createPkcePair,
  exchangeAuthorizationCode,
  parseArguments,
  validateRedirectUri,
  verifyAccessToken,
  waitForAuthorizationCode,
} = require('../../bin/gitlab_oauth_diagnostic');

test('requires an Application ID and defaults to the app local redirect URI', () => {
  expect(parseArguments(['--client-id', 'test-app-id'])).toEqual({
    clientId: 'test-app-id',
    redirectUri: DEFAULT_REDIRECT_URI,
  });
  expect(() => parseArguments([])).toThrow('--client-id');
});

test('accepts only HTTP localhost redirect URIs', () => {
  expect(validateRedirectUri(DEFAULT_REDIRECT_URI)).toEqual({
    hostname: 'localhost',
    port: 3000,
    pathname: '/',
  });
  expect(() => validateRedirectUri('https://example.com/callback')).toThrow('localhost');
});

test('builds a PKCE authorization URL with the exact redirect URI', () => {
  const url = new URL(
    buildAuthorizationUrl({
      clientId: 'test-app-id',
      redirectUri: 'http://localhost:3000',
      state: 'state-value',
      challenge: 'challenge-value',
    })
  );

  expect(url.origin + url.pathname).toBe('https://gitlab.com/oauth/authorize');
  expect(url.searchParams.get('client_id')).toBe('test-app-id');
  expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:3000');
  expect(url.searchParams.get('scope')).toBe('api');
  expect(url.searchParams.get('state')).toBe('state-value');
  expect(url.searchParams.get('code_challenge')).toBe('challenge-value');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
});

test('generates a verifier and its matching SHA-256 challenge', () => {
  const { verifier, challenge } = createPkcePair();
  const expectedChallenge = require('node:crypto')
    .createHash('sha256')
    .update(verifier)
    .digest('base64url');

  expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(challenge).toBe(expectedChallenge);
});

test('exchanges an authorization code and encodes all form fields', async () => {
  const fetchImpl = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ access_token: 'secret-token', refresh_token: 'secret-refresh' }),
  });

  const tokens = await exchangeAuthorizationCode({
    clientId: 'test-app-id',
    redirectUri: 'http://localhost:3000',
    code: 'test-code+with/special=characters',
    verifier: 'test-verifier',
    fetchImpl,
  });
  const [url, options] = fetchImpl.mock.calls[0];
  const form = new URLSearchParams(options.body);

  expect(url).toBe('https://gitlab.com/oauth/token');
  expect(options.method).toBe('POST');
  expect(options.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
  expect(form.get('grant_type')).toBe('authorization_code');
  expect(form.get('code')).toBe('test-code+with/special=characters');
  expect(form.get('redirect_uri')).toBe('http://localhost:3000');
  expect(form.get('client_id')).toBe('test-app-id');
  expect(form.get('code_verifier')).toBe('test-verifier');
  expect(tokens.access_token).toBe('secret-token');
});

test('preserves the safe OAuth error fields from a rejected token request', async () => {
  const fetchImpl = jest.fn().mockResolvedValue({
    ok: false,
    status: 400,
    json: () =>
      Promise.resolve({
        error: 'invalid_grant',
        error_description: 'The authorization code is expired or already used.',
      }),
  });

  await expect(
    exchangeAuthorizationCode({
      clientId: 'test-app-id',
      redirectUri: DEFAULT_REDIRECT_URI,
      code: 'test-code',
      verifier: 'test-verifier',
      fetchImpl,
    })
  ).rejects.toMatchObject({
    name: 'OAuthDiagnosticError',
    status: 400,
    oauthError: 'invalid_grant',
    description: 'The authorization code is expired or already used.',
  });
});

test('checks the bearer token with GitLab without exposing account details', async () => {
  const fetchImpl = jest.fn().mockResolvedValue({ ok: true, status: 200 });

  await expect(verifyAccessToken('secret-token', fetchImpl)).resolves.toBe(200);
  expect(fetchImpl).toHaveBeenCalledWith('https://gitlab.com/api/v4/user', {
    headers: { Authorization: 'Bearer secret-token' },
  });
});

test('uses a diagnostic error for a successful response without an access token', async () => {
  const fetchImpl = jest.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: () => Promise.resolve({ refresh_token: 'secret-refresh' }),
  });

  await expect(
    exchangeAuthorizationCode({
      clientId: 'test-app-id',
      redirectUri: DEFAULT_REDIRECT_URI,
      code: 'test-code',
      verifier: 'test-verifier',
      fetchImpl,
    })
  ).rejects.toBeInstanceOf(OAuthDiagnosticError);
});

test.each([
  ['accepts', 'expected-state', 'expected-state', 200, 'test-code'],
  ['rejects', 'wrong-state', 'expected-state', 400, ''],
])(
  '%s a local callback only when the OAuth state matches',
  async (_, callbackState, expectedState, expectedStatus, expectedCode) => {
    const server = http.createServer();
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
      const redirectUri = validateRedirectUri(`http://127.0.0.1:${server.address().port}`);
      const codePromise = waitForAuthorizationCode(server, redirectUri, expectedState);
      const observedCode = codePromise.then(
        (code) => ({ code }),
        (error) => ({ error })
      );
      const callbackStatus = await new Promise((resolve, reject) => {
        const query = new URLSearchParams({ code: 'test-code', state: callbackState });
        const request = http.get(`http://127.0.0.1:${redirectUri.port}/?${query}`, (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode));
        });
        request.on('error', reject);
      });

      expect(callbackStatus).toBe(expectedStatus);
      const result = await observedCode;
      if (expectedCode) expect(result.code).toBe(expectedCode);
      else expect(result.error.message).toContain('state did not match');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
);
