/* global require, module, process, Buffer */
'use strict';

const { createHash, randomBytes, timingSafeEqual } = require('node:crypto');
const http = require('node:http');

const AUTHORIZATION_ENDPOINT = 'https://gitlab.com/oauth/authorize';
const TOKEN_ENDPOINT = 'https://gitlab.com/oauth/token';
const CURRENT_USER_ENDPOINT = 'https://gitlab.com/api/v4/user';
const DEFAULT_REDIRECT_URI = 'http://localhost:3000';
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;

class OAuthDiagnosticError extends Error {
  constructor(status, oauthError, description) {
    super(description || oauthError || `HTTP ${status}`);
    this.name = 'OAuthDiagnosticError';
    this.status = status;
    this.oauthError = oauthError;
    this.description = description;
  }
}

const parseArguments = (argv) => {
  const options = { redirectUri: DEFAULT_REDIRECT_URI };

  for (let index = 0; index < argv.length; index += 1) {
    const [name, inlineValue] = argv[index].split(/=(.*)/s, 2);
    if (name === '--help' || name === '-h') {
      return { ...options, help: true };
    }
    if (name !== '--client-id' && name !== '--redirect-uri') {
      throw new Error(`Unknown option: ${name}`);
    }

    const value = inlineValue || argv[index + 1];
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${name}`);
    }
    if (inlineValue === undefined) index += 1;

    if (name === '--client-id') options.clientId = value;
    else options.redirectUri = value;
  }

  if (!options.clientId) throw new Error('Pass the GitLab Application ID with --client-id.');
  return options;
};

const validateRedirectUri = (redirectUri) => {
  let url;
  try {
    url = new URL(redirectUri);
  } catch {
    throw new Error('The redirect URI must be a valid localhost URL.');
  }

  const allowedHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
  if (
    url.protocol !== 'http:' ||
    !allowedHosts.has(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      'Use an HTTP redirect URI on localhost, without credentials, query, or fragment.'
    );
  }

  return {
    hostname: url.hostname,
    port: url.port ? Number(url.port) : 80,
    pathname: url.pathname || '/',
  };
};

const createPkcePair = () => {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
};

const buildAuthorizationUrl = ({ clientId, redirectUri, state, challenge }) => {
  const url = new URL(AUTHORIZATION_ENDPOINT);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    scope: 'api',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.toString();
};

const readJson = async (response) => {
  try {
    const body = await response.json();
    return body && typeof body === 'object' ? body : {};
  } catch {
    return {};
  }
};

const exchangeAuthorizationCode = async ({
  clientId,
  redirectUri,
  code,
  verifier,
  fetchImpl = fetch,
}) => {
  const response = await fetchImpl(TOKEN_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
    }),
  });
  const body = await readJson(response);

  if (!response.ok || !body.access_token) {
    throw new OAuthDiagnosticError(
      response.status,
      body.error || 'invalid_token_response',
      body.error_description
    );
  }
  return body;
};

const verifyAccessToken = async (accessToken, fetchImpl = fetch) => {
  const response = await fetchImpl(CURRENT_USER_ENDPOINT, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw new Error(
      `GitLab rejected the new bearer token at GET /api/v4/user (HTTP ${response.status}).`
    );
  }
  return response.status;
};

const constantTimeEquals = (left, right) => {
  const leftBuffer = Buffer.from(left || '');
  const rightBuffer = Buffer.from(right || '');
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
};

const writeCallbackPage = (response, status, message) => {
  response.writeHead(status, {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'",
    'Content-Type': 'text/html; charset=utf-8',
    'Referrer-Policy': 'no-referrer',
  });
  response.end(
    `<!doctype html><meta charset="utf-8"><title>GitLab OAuth diagnostic</title><script>history.replaceState(null, '', location.pathname)</script><p>${message}</p><p>Return to the terminal for the result.</p>`
  );
};

const waitForAuthorizationCode = (server, redirectUri, expectedState) =>
  new Promise((resolve, reject) => {
    let settled = false;
    const callbackPath = redirectUri.pathname || '/';
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      server.removeListener('request', handleRequest);
      callback(value);
    };

    const handleRequest = (request, response) => {
      if (request.method !== 'GET') {
        writeCallbackPage(response, 405, 'Expected a GET callback.');
        return;
      }

      const callbackUrl = new URL(request.url, `http://${redirectUri.hostname}`);
      if (callbackUrl.pathname !== callbackPath) {
        response.writeHead(404);
        response.end();
        return;
      }

      if (!constantTimeEquals(callbackUrl.searchParams.get('state'), expectedState)) {
        writeCallbackPage(response, 400, 'OAuth state validation failed.');
        finish(reject, new Error('GitLab callback state did not match the login request.'));
        return;
      }

      const oauthError = callbackUrl.searchParams.get('error');
      if (oauthError) {
        const description = callbackUrl.searchParams.get('error_description') || '';
        writeCallbackPage(response, 400, 'GitLab did not authorize this login.');
        finish(
          reject,
          new Error(
            `GitLab authorization failed: ${oauthError}${description ? ` — ${description}` : ''}`
          )
        );
        return;
      }

      const code = callbackUrl.searchParams.get('code');
      if (!code) {
        writeCallbackPage(response, 400, 'No authorization code was returned.');
        finish(reject, new Error('GitLab callback did not include an authorization code.'));
        return;
      }

      writeCallbackPage(response, 200, 'Authorization code received.');
      finish(resolve, code);
    };

    const timeout = setTimeout(
      () => finish(reject, new Error('Timed out waiting for the GitLab authorization callback.')),
      CALLBACK_TIMEOUT_MS
    );
    server.on('request', handleRequest);
  });

const listen = (server, redirectUri) =>
  new Promise((resolve, reject) => {
    const handleError = (error) => reject(error);
    server.once('error', handleError);
    server.listen(redirectUri.port, redirectUri.hostname, () => {
      server.removeListener('error', handleError);
      resolve();
    });
  });

const closeServer = (server) =>
  new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    server.close(resolve);
  });

const runDiagnostic = async ({ clientId, redirectUri = DEFAULT_REDIRECT_URI }) => {
  if (!clientId) throw new Error('Pass the GitLab Application ID with --client-id.');
  const callback = validateRedirectUri(redirectUri);
  const { verifier, challenge } = createPkcePair();
  const state = randomBytes(32).toString('base64url');
  const server = http.createServer();

  try {
    await listen(server, callback);
    const authorizationUrl = buildAuthorizationUrl({
      clientId,
      redirectUri,
      state,
      challenge,
    });
    console.log(`Waiting for the GitLab callback at ${redirectUri}`);
    console.log('Open this URL in a browser and authorize the application:');
    console.log(authorizationUrl);

    const code = await waitForAuthorizationCode(server, callback, state);
    console.log('Authorization code received; exchanging it (tokens will not be displayed).');
    const tokenResponse = await exchangeAuthorizationCode({
      clientId,
      redirectUri,
      code,
      verifier,
    });
    console.log('Token exchange succeeded. Access and refresh tokens remain in memory only.');

    const userStatus = await verifyAccessToken(tokenResponse.access_token);
    console.log(`GitLab accepted the bearer token (GET /api/v4/user: HTTP ${userStatus}).`);
  } finally {
    await closeServer(server);
  }
};

const printUsage = () => {
  console.log(
    'Usage: node bin/gitlab_oauth_diagnostic.js --client-id <APPLICATION_ID> [--redirect-uri http://localhost:3000]'
  );
  console.log('The redirect URI must also be registered in the GitLab OAuth application.');
};

const main = async (argv) => {
  let options;
  try {
    options = parseArguments(argv);
  } catch (error) {
    console.error(error.message);
    printUsage();
    process.exitCode = 2;
    return;
  }

  if (options.help) {
    printUsage();
    return;
  }

  try {
    await runDiagnostic(options);
  } catch (error) {
    if (error instanceof OAuthDiagnosticError) {
      console.error(`GitLab token endpoint returned HTTP ${error.status}.`);
      console.error(`error: ${error.oauthError || 'unspecified'}`);
      if (error.description) console.error(`error_description: ${error.description}`);
    } else {
      console.error(`GitLab OAuth diagnostic failed: ${error.message || String(error)}`);
    }
    process.exitCode = 1;
  }
};

if (require.main === module) {
  main(process.argv.slice(2));
}

module.exports = {
  DEFAULT_REDIRECT_URI,
  OAuthDiagnosticError,
  buildAuthorizationUrl,
  createPkcePair,
  exchangeAuthorizationCode,
  parseArguments,
  runDiagnostic,
  validateRedirectUri,
  verifyAccessToken,
  waitForAuthorizationCode,
};
