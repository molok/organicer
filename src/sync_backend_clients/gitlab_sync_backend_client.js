/* global process */

import {
  ErrorServerError,
  ErrorTemporarilyUnavailable,
  ErrorUnknown,
  LOCALSTORAGE_STATE,
  OAuth2AuthCodePKCE,
  RECOMMENDED_STATE_LENGTH,
} from '@bity/oauth2-auth-code-pkce';
import { imageFileExtensions, orgFileExtensions } from '../lib/org_utils';
import {
  gitlabRedirectUri,
  isNativeApp,
  openAuthorizationUrl,
  PENDING_OAUTH_SERVICE_FIELD,
} from '../lib/native_app';
import { getPersistedField, persistField } from '../util/settings_persister';
import {
  createGitLabRequestPacedFetch,
  normalizeGitLabRequestsPerMinute,
} from '../util/gitlab_request_pacer';

import { fromJS, Map } from 'immutable';
import { blobToBase64, findAvailableAttachmentPath } from './attachment_file_utils';

// The library's `fetchAuthorizationCode` navigates the page itself
// (`location.replace`) and has no option to change that. In the native
// app, that would replace the app with gitlab.com in the web view. This
// override does the same steps (and stores the same state, so that
// `isReturningFromAuthServer` and `getAccessToken` work unchanged after
// the redirect), but opens the URL in the in-app browser. Mirrors
// version 2.13.0 of the library.
export class NativeOAuth2AuthCodePKCE extends OAuth2AuthCodePKCE {
  async fetchAuthorizationCode(oneTimeParams) {
    // Also reached through `onInvalidGrant`, not only from the sign-in page.
    persistField(PENDING_OAUTH_SERVICE_FIELD, 'GitLab');
    const {
      authorizationUrl,
      clientId,
      extraAuthorizationParams,
      redirectUrl,
      scopes,
    } = this.config;
    const { codeChallenge, codeVerifier } = await OAuth2AuthCodePKCE.generatePKCECodes();
    const stateQueryParam = OAuth2AuthCodePKCE.generateRandomState(RECOMMENDED_STATE_LENGTH);

    this.state = {
      ...this.state,
      codeChallenge,
      codeVerifier,
      stateQueryParam,
      isHTTPDecoratorActive: true,
    };
    localStorage.setItem(LOCALSTORAGE_STATE, JSON.stringify(this.state));

    const query = OAuth2AuthCodePKCE.objectToQueryString({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: redirectUrl,
      scope: scopes.join(' '),
      state: stateQueryParam,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      ...extraAuthorizationParams,
      ...oneTimeParams,
    });
    openAuthorizationUrl(`${authorizationUrl}?${query}`);
  }
}

export const createGitlabOAuth = () => {
  // Use promises as mutex to prevent concurrent token refresh attempts, which causes problems.
  // More info: https://github.com/BitySA/oauth2-auth-code-pkce/issues/29
  // TODO: remove this workaround if/when oauth2-auth-code-pkce fixes the issue.
  let expiryPromise;
  let reauthorizationPending = false;
  let reauthorizationPromise;
  const OAuthClient = isNativeApp() ? NativeOAuth2AuthCodePKCE : OAuth2AuthCodePKCE;
  const oauthClient = new OAuthClient({
    authorizationUrl: 'https://gitlab.com/oauth/authorize',
    tokenUrl: 'https://gitlab.com/oauth/token',
    clientId: process.env.REACT_APP_GITLAB_CLIENT_ID,
    redirectUrl: gitlabRedirectUri(),
    scopes: ['api'],
    onAccessTokenExpiry: async (refreshToken) => {
      if (!expiryPromise) {
        expiryPromise = refreshToken();
      }
      try {
        return await expiryPromise;
      } finally {
        expiryPromise = undefined;
      }
    },
    onInvalidGrant: async (refreshAuthCodeOrToken) => {
      if (reauthorizationPending) return reauthorizationPromise;
      reauthorizationPending = true;
      try {
        reauthorizationPromise = refreshAuthCodeOrToken();
        await reauthorizationPromise;
      } finally {
        reauthorizationPromise = undefined;
      }
    },
  });
  oauthClient.isReauthorizationPending = () => reauthorizationPending;
  return oauthClient;
};

/**
 * Convert project URL to identifier for use with API, since explaining how to find the ID of a
 * project is unnecessarily confusing for users.
 *
 * @see https://docs.gitlab.com/ee/api/projects.html#get-single-project
 * @param {string} projectURL Full URL for project, such as gitlab.com/foo/bar/baz. Leading https:// is
 * optional.
 * @returns {string|undefined} Project ID if `projectURL` appears to be a gitlab.com project and
 * parsing succeeded, otherwise undefined.
 */
export const gitLabProjectIdFromURL = (projectURL) => {
  if (!projectURL) return;

  if (!projectURL.includes('://')) {
    // URL() class requires protocol.
    projectURL = `https://${projectURL}`;
  }
  try {
    const url = new URL(projectURL);
    const path = url.pathname.replace(/(^\/)|(\/$)/g, '');
    // Rough heuristic to check that url at least *potentially* refers
    // to a project. Reminder: a project path is not necessarily
    // /user/project because it may be under one or more groups such
    // as /user/group/subgroup/project.
    if (url.hostname === 'gitlab.com' && path.split('/').length > 1) {
      return encodeURIComponent(path);
    } else {
      return undefined;
    }
  } catch (e) {
    console.error('Error trying to get gitLab project_id from URL:');
    console.error(e);
    return undefined;
  }
};

/**
 * Parse 'link' pagination response header.
 *
 * @see https://docs.gitlab.com/ee/api/index.html#keyset-based-pagination
 * @param {string|null} links raw header value
 * @return {Object.<string, string>} Key-value mapping of link name to url. Empty object if none.
 */
export const parseLinkHeader = (links) => {
  if (!links) {
    return {};
  }
  // Based on https://stackoverflow.com/a/48109741
  return links.split(',').reduce((acc, link) => {
    const match = link.match(/<(.*)>; rel="(\w*)"/);
    const url = match[1];
    const rel = match[2];
    acc[rel] = url;
    return acc;
  }, {});
};

/**
 * Converts response from GitLab's list repo tree API into organice format.
 *
 * @see https://docs.gitlab.com/ee/api/repositories.html#list-repository-tree
 */
export const treeToDirectoryListing = (tree, { includeImages = false } = {}) => {
  const isDirectory = (it) => it.type === 'tree';
  return fromJS(
    tree
      .filter(
        (it) =>
          isDirectory(it) ||
          it.name.match(orgFileExtensions) ||
          (includeImages && imageFileExtensions.test(it.name))
      )
      .map((it) => ({
        id: it.id,
        name: it.name,
        // Organice requires a leading "/", whereas GitLab API doesn't
        // use one.
        path: `/${it.path}`,
        isDirectory: isDirectory(it),
      }))
      .sort((a, b) => {
        // Folders first.
        if (a.isDirectory && !b.isDirectory) {
          return -1;
        } else if (!a.isDirectory && b.isDirectory) {
          return 1;
        } else {
          // Can't have same name, so don't need to check if
          // equal/return 0.
          return a.name > b.name ? 1 : -1;
        }
      })
  );
};

const API_URL = 'https://gitlab.com/api/v4';

/**
 * GitLab sync backend, implemented using their REST API.
 *
 * @see https://docs.gitlab.com/ee/api/api_resources.html
 * @param {OAuth2AuthCodePKCE} oauthClient
 */
export default (oauthClient) => {
  const pacedFetch = createGitLabRequestPacedFetch(fetch, () =>
    normalizeGitLabRequestsPerMinute(getPersistedField('gitLabRequestsPerMinute'))
  );
  const decoratedFetch = oauthClient.decorateFetchHTTPClient(pacedFetch);
  const apiFetch = (url, options, signal) => {
    const requestOptions = { ...(options || {}), ...(signal ? { signal } : {}) };
    return options || signal ? decoratedFetch(url, requestOptions) : decoratedFetch(url);
  };

  const getProjectApi = () => `${API_URL}/projects/${getPersistedField('gitLabProject')}`;
  const isReauthorizationPending = () =>
    typeof oauthClient.isReauthorizationPending === 'function' &&
    oauthClient.isReauthorizationPending();

  const isSignedIn = async () => {
    if (!oauthClient.isAuthorized()) {
      return false;
    }
    // Verify that we have an OAuth token (and refresh if needed).
    // Don't care about return value, because the library handles
    // persisting for us.
    try {
      await oauthClient.getAccessToken();
      return true;
    } catch (e) {
      // Network errors (e.g. while offline) surface as `ErrorUnknown`.
      // Signing out deletes the local copies, so only sign out when
      // GitLab rejected the token.
      if (
        e instanceof ErrorUnknown ||
        e instanceof ErrorServerError ||
        e instanceof ErrorTemporarilyUnavailable
      ) {
        console.warn('Could not reach GitLab to refresh the OAuth access token', e);
        return true;
      }
      if (isReauthorizationPending()) {
        console.warn('GitLab token refresh was rejected; reauthorization has started.');
        return false;
      }
      console.error('Error trying to get OAuth access token.', {
        name: e && e.name,
        message: e && e.message,
        error: e && e.error,
        errorDescription: e && (e.error_description || e.errorDescription),
        status: e && e.status,
      });
      return false;
    }
  };

  /**
   * Check that project exists and user is *probably* able to commit
   * to it. This doesn't take branch protection into consideration, so
   * it's not perfect... but who uses protected branches for the org
   * files?
   *
   * This is separate from `isSignedIn` to avoid the overhead of
   * multiple API calls every time the page is loaded.
   */
  const isProjectAccessible = async () => {
    // Check project exists and user is a member who can *probably*
    // commit.
    const [userResponse, membersResponse] = await Promise.all([
      // https://docs.gitlab.com/ee/api/users.html#list-current-user-for-normal-users
      apiFetch(`${API_URL}/user`),
      // https://docs.gitlab.com/ee/api/members.html#list-all-members-of-a-group-or-project
      apiFetch(`${getProjectApi()}/members`),
    ]);
    if (!userResponse.ok || !membersResponse.ok) {
      return false;
    }
    const [user, members] = await Promise.all([userResponse.json(), membersResponse.json()]);
    const matched = members.find((m) => m.id === user.id);
    // Access levels:
    // https://docs.gitlab.com/ee/api/members.html#valid-access-levels
    // Permissions:
    // https://docs.gitlab.com/ee/user/permissions.html#project-members-permissions
    // 30 is developer, which is the minimum to commit to a
    // non-protected branch. If branch is protected then they still
    // might be be able to commit, but this is good enough.
    return matched && matched.access_level >= 30;
  };

  let cachedDefaultBranch;
  const responseError = (apiName, response) => {
    const error = new Error(
      `Unexpected response from ${apiName} API. Status code: ${response.status}`
    );
    error.status = response.status;
    const retryAfter = response.headers && response.headers.get('retry-after');
    if (retryAfter) error.retryAfter = retryAfter;
    return error;
  };

  const getDefaultBranch = async (signal) => {
    if (!cachedDefaultBranch) {
      // https://docs.gitlab.com/ee/api/projects.html#get-single-project
      const response = await apiFetch(getProjectApi(), undefined, signal);
      if (!response.ok) {
        throw responseError('project', response);
      }
      const body = await response.json();
      cachedDefaultBranch = body.default_branch;
    }
    return cachedDefaultBranch;
  };

  const getRepositorySnapshot = async ({ signal } = {}) => {
    const branch = await getDefaultBranch(signal);
    const response = await apiFetch(
      `${getProjectApi()}/repository/branches/${encodeURIComponent(branch)}`,
      undefined,
      signal
    );
    if (!response.ok) {
      throw responseError('branch', response);
    }
    const body = await response.json();
    const sha = body && body.commit && body.commit.id;
    if (!sha) {
      throw new Error('GitLab branch response did not include a commit SHA.');
    }
    return { branch, sha };
  };

  const getRepositoryChanges = async (fromSha, toSha, { signal, includeImages = false } = {}) => {
    const params = new URLSearchParams({
      from: fromSha,
      to: toSha,
      straight: 'true',
    });
    const response = await apiFetch(
      `${getProjectApi()}/repository/compare?${params}`,
      undefined,
      signal
    );
    if (!response.ok) {
      throw responseError('repository compare', response);
    }
    const body = await response.json();
    if (body.compare_timeout || !Array.isArray(body.diffs)) {
      return includeImages
        ? { complete: false, changes: [], imageChanges: [] }
        : { complete: false, changes: [] };
    }

    const changes = [];
    const imageChanges = [];
    const addPath = (path, deleted = false) => {
      if (!path) return;
      const change = { path: `/${path.replace(/^\/+/, '')}`, deleted };
      if (/\.org$/i.test(path)) changes.push(change);
      else if (includeImages && imageFileExtensions.test(path)) imageChanges.push(change);
    };
    body.diffs.forEach((diff) => {
      const oldPath = diff.old_path;
      const newPath = diff.new_path;
      if (diff.deleted_file) {
        addPath(oldPath, true);
      } else if (diff.renamed_file && oldPath !== newPath) {
        addPath(oldPath, true);
        addPath(newPath);
      } else {
        addPath(newPath || oldPath);
      }
    });

    const changesByPath = changes.reduce((acc, change) => {
      acc[change.path] = change;
      return acc;
    }, {});
    const result = { complete: true, changes: Object.values(changesByPath) };
    if (includeImages) {
      const imageChangesByPath = imageChanges.reduce((acc, change) => {
        acc[change.path] = change;
        return acc;
      }, {});
      result.imageChanges = Object.values(imageChangesByPath);
    }
    return result;
  };

  const fetchDirectory = async (url, signal, includeImages = false) => {
    const response = await apiFetch(url, undefined, signal);
    if (!response.ok) {
      throw responseError('directory', response);
    }
    const pages = parseLinkHeader(response.headers.get('link'));
    const data = await response.json();
    return {
      listing: treeToDirectoryListing(data, { includeImages }),
      hasMore: !!pages.next,
      additionalSyncBackendState: Map({
        cursor: pages.next,
        includeImages,
      }),
    };
  };

  const getDirectoryListing = async (path, { signal, includeImages = false } = {}) => {
    const params = new URLSearchParams({
      pagination: 'keyset',
      ref: await getDefaultBranch(signal),
      // Organice requires a leading "/", whereas GitLab API requires
      // there *not* be one.
      path: path.replace(/^\//, ''),
      per_page: 100,
    });
    // https://docs.gitlab.com/ee/api/repositories.html#list-repository-tree
    return await fetchDirectory(
      `${getProjectApi()}/repository/tree?${params}`,
      signal,
      includeImages
    );
  };

  const getMoreDirectoryListing = async (
    additionalSyncBackendState,
    { signal, includeImages } = {}
  ) =>
    await fetchDirectory(
      additionalSyncBackendState.get('cursor'),
      signal,
      includeImages == null ? additionalSyncBackendState.get('includeImages') : includeImages
    );

  const getRawFileResponse = async (path, { signal } = {}) => {
    const params = new URLSearchParams({
      ref: await getDefaultBranch(signal),
    });
    const encodedPath = encodeURIComponent(path.replace(/^\//, ''));
    // https://docs.gitlab.com/ee/api/repository_files.html#get-raw-file-from-repository
    const response = await apiFetch(
      `${getProjectApi()}/repository/files/${encodedPath}/raw?${params}`,
      undefined,
      signal
    );
    if (!response.ok) {
      throw responseError('file', response);
    }
    return response;
  };

  const getRawFile = async (path, options) => {
    const response = await getRawFileResponse(path, options);
    return {
      contents: await response.text(),
      commit: response.headers.get('x-gitlab-last-commit-id'),
      remoteValidator:
        response.headers.get('x-gitlab-last-commit-id') ||
        response.headers.get('x-gitlab-blob-id') ||
        response.headers.get('x-gitlab-content-sha256') ||
        null,
    };
  };

  const getCommitDate = async (sha, { signal } = {}) => {
    // https://docs.gitlab.com/ee/api/commits.html#get-a-single-commit
    const response = await apiFetch(
      `${getProjectApi()}/repository/commits/${sha}?stats=false`,
      undefined,
      signal
    );
    if (!response.ok) {
      throw responseError('commit', response);
    }
    const body = await response.json();
    // Dates are ISO-8601. Note: while commit date *should* generally
    // be the same as or later than the author date, that isn't
    // guaranteed since history can be rewritten at will. So we pick
    // the newer of the two.
    const dates = [body.committed_date, body.authored_date]
      .map((date) => new Date(date))
      .filter((date) => !Number.isNaN(date.getTime()));
    return dates.length
      ? new Date(Math.max(...dates.map((date) => date.getTime()))).toISOString()
      : null;
  };

  const getFileContentsAndMetadata = async (path, options) => {
    const file = await getRawFile(path, options);
    return {
      contents: file.contents,
      lastModifiedAt: file.commit ? await getCommitDate(file.commit, options) : null,
      remoteValidator: file.remoteValidator,
    };
  };

  // Parentheses are necessarily to await the actual promise. Yay,
  // foot-guns.
  const getFileContents = async (path, options) => (await getRawFile(path, options)).contents;
  const getFileContentsAsBlob = async (path, options) =>
    (await getRawFileResponse(path, options)).blob();

  const getFileMetadataResponse = async (path, { signal } = {}) => {
    const params = new URLSearchParams({
      ref: await getDefaultBranch(signal),
    });
    const encodedPath = encodeURIComponent(path.replace(/^\//, ''));
    const response = await apiFetch(
      `${getProjectApi()}/repository/files/${encodedPath}?${params}`,
      { method: 'HEAD' },
      signal
    );
    if (response.status === 405 || response.status === 501) {
      return null;
    }
    if (!response.ok) {
      throw responseError('file metadata', response);
    }
    return response;
  };

  const getBinaryFileMetadata = async (path, options) => {
    const response = await getFileMetadataResponse(path, options);
    if (!response) return null;
    return (
      response.headers.get('x-gitlab-blob-id') ||
      response.headers.get('x-gitlab-content-sha256') ||
      response.headers.get('x-gitlab-last-commit-id') ||
      null
    );
  };

  const getFileMetadata = async (path, options = {}) => {
    const response = await getFileMetadataResponse(path, options);
    if (!response) return null;
    const lastCommitId = response.headers.get('x-gitlab-last-commit-id');
    const validator =
      lastCommitId ||
      response.headers.get('x-gitlab-blob-id') ||
      response.headers.get('x-gitlab-content-sha256');
    if (!validator) return null;
    const metadata = { validator };
    if (options.includeLastModifiedAt && lastCommitId) {
      metadata.lastModifiedAt = await getCommitDate(lastCommitId, options);
    }
    return metadata;
  };

  const doCommit = async (action) => {
    const capitalizedAction = action.action.charAt(0).toUpperCase() + action.action.slice(1);
    // Two newlines because Git commits should have an empty line
    // between title and body.
    const message =
      `[organice] ${capitalizedAction} ${action.file_path}\n\n` +
      'Automatic commit from organice app.';
    // It's also possible to modify files using the files API instead
    // of commits API. For this use case they're about equal, but I
    // picked commits because it doesn't require non-standard encoding
    // for file paths, whereas the files API requires URI encoding
    // plus converting period characters to %2E. Also, the commits API
    // is more flexible in case of future changes, since it allows
    // modifying multiple files at a time.
    //
    // https://docs.gitlab.com/ee/api/commits.html#create-a-commit-with-multiple-files-and-actions
    // https://docs.gitlab.com/ee/api/repository_files.html
    await apiFetch(`${getProjectApi()}/repository/commits`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        branch: await getDefaultBranch(),
        commit_message: message,
        // Organice only modifies a single file at a time, so only one action.
        actions: [action],
        stats: false,
      }),
    });
  };

  const createFile = async (path, content) => {
    await doCommit({
      action: 'create',
      file_path: path.replace(/^\//, ''),
      content,
    });
  };

  const createAttachmentFile = async (path, file) => {
    const availablePath = await findAvailableAttachmentPath(path, async (candidate) => {
      try {
        await getRawFileResponse(candidate);
        return true;
      } catch (error) {
        if (error.status === 404) {
          return false;
        }
        throw error;
      }
    });

    await doCommit({
      action: 'create',
      file_path: availablePath.replace(/^\//, ''),
      content: await blobToBase64(file),
      encoding: 'base64',
    });
    return availablePath;
  };

  const updateFile = async (path, content) => {
    await doCommit({
      action: 'update',
      file_path: path.replace(/^\//, ''),
      content,
    });
  };

  const deleteFile = async (path) => {
    await doCommit({
      action: 'delete',
      file_path: path.replace(/^\//, ''),
    });
  };

  return {
    type: 'GitLab',
    binaryCacheNamespace: `GitLab:${getPersistedField('gitLabProject')}`,
    isSignedIn,
    isReauthorizationPending,
    getRepositorySnapshot,
    getRepositoryChanges,
    isProjectAccessible,
    getDirectoryListing,
    getMoreDirectoryListing,
    updateFile,
    createFile,
    createAttachmentFile,
    getFileContentsAndMetadata,
    getFileMetadata,
    getFileContents,
    getFileContentsAsBlob,
    getBinaryFileMetadata,
    deleteFile,
  };
};
