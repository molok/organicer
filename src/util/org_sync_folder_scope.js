import { isPathWithinGlobalSearchRoot, normalizeGlobalSearchRoot } from './global_search_scope';

export const DEFAULT_ORG_SYNC_FOLDER_SCOPE = {
  mode: 'all',
  folders: [],
};

const VALID_SCOPE_MODES = new Set(['all', 'include', 'exclude']);

export const getOrgSyncFolderScopeKey = (client) =>
  client && (client.binaryCacheNamespace || client.type)
    ? client.binaryCacheNamespace || client.type
    : null;

export const normalizeOrgSyncFolderScope = (scope, clientType) => {
  const mode = VALID_SCOPE_MODES.has(scope && scope.mode) ? scope.mode : 'all';
  const folders = Array.isArray(scope && scope.folders) ? scope.folders : [];
  const normalizedFolders = [];

  folders.forEach((folder) => {
    if (typeof folder !== 'string') return;
    try {
      const normalized = normalizeGlobalSearchRoot(folder, clientType);
      if (normalized !== '/' && normalized !== '' && !normalizedFolders.includes(normalized)) {
        normalizedFolders.push(normalized);
      }
    } catch (_error) {
      // Ignore invalid paths restored from settings.
    }
  });

  const compactFolders = normalizedFolders
    .sort((a, b) => a.length - b.length || a.localeCompare(b))
    .filter(
      (folder, index, paths) =>
        !paths.slice(0, index).some((parent) => isPathWithinGlobalSearchRoot(folder, parent))
    )
    .sort((a, b) => a.localeCompare(b));

  return { mode, folders: compactFolders };
};

export const getOrgSyncFolderScope = (scopes, client) => {
  const key = getOrgSyncFolderScopeKey(client);
  if (!key || !scopes || typeof scopes.get !== 'function') {
    return { ...DEFAULT_ORG_SYNC_FOLDER_SCOPE, folders: [] };
  }
  const savedScope = scopes.get(key);
  const value =
    savedScope && typeof savedScope.toJS === 'function' ? savedScope.toJS() : savedScope;
  return normalizeOrgSyncFolderScope(value, client.type);
};

export const orgSyncFolderScopeFingerprint = (scope, clientType) => {
  const normalized = normalizeOrgSyncFolderScope(scope, clientType);
  return normalized.mode === 'all'
    ? 'all'
    : JSON.stringify({ mode: normalized.mode, folders: normalized.folders });
};

export const isPathInOrgSyncFolderScope = (path, scope) => {
  if (!scope || scope.mode === 'all') return true;
  const matchesFolder = scope.folders.some((folder) => isPathWithinGlobalSearchRoot(path, folder));
  return scope.mode === 'include' ? matchesFolder : !matchesFolder;
};

export const shouldTraverseOrgSyncFolder = (path, scope) => {
  if (!scope || scope.mode === 'all') return true;
  if (scope.mode === 'exclude') return isPathInOrgSyncFolderScope(path, scope);

  return scope.folders.some(
    (folder) =>
      isPathWithinGlobalSearchRoot(folder, path) || isPathWithinGlobalSearchRoot(path, folder)
  );
};
