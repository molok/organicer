import React, { useEffect, useState } from 'react';

import { isPathWithinGlobalSearchRoot } from '../../util/global_search_scope';
import { normalizeOrgSyncFolderScope } from '../../util/org_sync_folder_scope';

import './OrgSyncFolderScope.css';

const valueOf = (entry, key) => (entry && entry.get ? entry.get(key) : entry && entry[key]);

const rootPathForClient = (client) => (client && client.type === 'Dropbox' ? '' : '/');

const getAllDirectoryEntries = async (client, path) => {
  let page = await client.getDirectoryListing(path);
  const entries = [...((page && page.listing) || [])];

  while (page && page.hasMore && client.getMoreDirectoryListing) {
    page = await client.getMoreDirectoryListing(page.additionalSyncBackendState);
    if (page) entries.push(...(page.listing || []));
  }

  return entries;
};

const parentPath = (path, client) => {
  const segments = path.split('/').filter(Boolean);
  segments.pop();
  return segments.length ? `/${segments.join('/')}` : rootPathForClient(client);
};

export default ({ client, scope, onApply }) => {
  const [draftScope, setDraftScope] = useState(scope);
  const [currentPath, setCurrentPath] = useState(rootPathForClient(client));
  const [isBrowserOpen, setIsBrowserOpen] = useState(false);
  const [folders, setFolders] = useState([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  const appliedScopeKey = JSON.stringify(scope);
  useEffect(() => setDraftScope(JSON.parse(appliedScopeKey)), [appliedScopeKey]);

  useEffect(() => {
    if (!isBrowserOpen || !client) return undefined;
    let cancelled = false;

    setIsLoading(true);
    setError(null);
    getAllDirectoryEntries(client, currentPath)
      .then((entries) => {
        if (cancelled) return;
        setFolders(
          entries
            .filter((entry) => valueOf(entry, 'isDirectory') && valueOf(entry, 'path'))
            .sort((a, b) => valueOf(a, 'name').localeCompare(valueOf(b, 'name')))
        );
      })
      .catch((loadError) => {
        if (!cancelled) setError(loadError.message || 'Could not load folders.');
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [client, currentPath, isBrowserOpen]);

  const updateDraft = (changes) => {
    setDraftScope((current) =>
      normalizeOrgSyncFolderScope({ ...current, ...changes }, client && client.type)
    );
  };

  const toggleFolder = (path) => {
    const selectedFolders = new Set(draftScope.folders);
    if (selectedFolders.has(path)) selectedFolders.delete(path);
    else selectedFolders.add(path);
    updateDraft({ folders: Array.from(selectedFolders) });
  };

  const hasUnsavedChanges = JSON.stringify(draftScope) !== appliedScopeKey;
  const canApply =
    hasUnsavedChanges && (draftScope.mode === 'all' || draftScope.folders.length > 0);
  const selectedFolders = new Set(draftScope.folders);

  return (
    <div className="org-sync-folder-scope" data-testid="org-sync-folder-scope">
      <label className="org-sync-folder-scope__mode">
        <span>Folder scope</span>
        <select
          aria-label="Folder sync scope"
          data-testid="org-sync-folder-scope-mode"
          value={draftScope.mode}
          disabled={!client}
          onChange={(event) => updateDraft({ mode: event.target.value })}
        >
          <option value="all">All folders</option>
          <option value="include">Only selected folders</option>
          <option value="exclude">All except selected folders</option>
        </select>
      </label>

      <div className="setting-label__description org-sync-folder-scope__description">
        A selected folder includes or excludes its entire subtree. Cached files outside this scope
        are left untouched.
      </div>
      {!client && (
        <div className="setting-label__description">
          Sign in to a sync backend to configure folder scope.
        </div>
      )}

      {draftScope.mode !== 'all' && (
        <div className="org-sync-folder-scope__selection">
          {draftScope.folders.length ? (
            <ul className="org-sync-folder-scope__selected-list">
              {draftScope.folders.map((path) => (
                <li key={path}>
                  <span>{path}</span>
                  <button
                    type="button"
                    className="btn org-sync-folder-scope__remove"
                    aria-label={`Remove ${path}`}
                    onClick={() => toggleFolder(path)}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <div className="setting-label__description">
              Choose at least one folder. With none selected, no Org files will be synchronized.
            </div>
          )}

          <button
            type="button"
            className="btn org-sync-folder-scope__browse"
            data-testid="org-sync-folder-scope-browse"
            disabled={!client}
            onClick={() => setIsBrowserOpen((isOpen) => !isOpen)}
          >
            {isBrowserOpen ? 'Close folder picker' : 'Choose folders'}
          </button>

          {isBrowserOpen && (
            <div className="org-sync-folder-scope__browser">
              <div className="org-sync-folder-scope__browser-header">
                <button
                  type="button"
                  className="btn"
                  disabled={currentPath === rootPathForClient(client)}
                  onClick={() => setCurrentPath(parentPath(currentPath, client))}
                >
                  Up
                </button>
                <span>{currentPath || '/'}</span>
              </div>

              {isLoading && <div role="status">Loading folders...</div>}
              {error && <div role="alert">{error}</div>}
              {!isLoading && !error && !folders.length && (
                <div className="setting-label__description">No subfolders here.</div>
              )}
              <ul className="org-sync-folder-scope__folder-list">
                {folders.map((folder) => {
                  const path = valueOf(folder, 'path');
                  const name = valueOf(folder, 'name') || path.split('/').filter(Boolean).pop();
                  const isSelected = selectedFolders.has(path);
                  const isCoveredBySelectedParent = Array.from(selectedFolders).some(
                    (selectedPath) =>
                      selectedPath !== path && isPathWithinGlobalSearchRoot(path, selectedPath)
                  );
                  const inputId = `org-sync-folder-${encodeURIComponent(path)}`;

                  return (
                    <li key={path} data-testid="org-sync-folder-row" data-folder-path={path}>
                      <label htmlFor={inputId}>
                        <input
                          id={inputId}
                          data-testid="org-sync-folder-checkbox"
                          type="checkbox"
                          checked={isSelected || isCoveredBySelectedParent}
                          disabled={isCoveredBySelectedParent}
                          onChange={() => toggleFolder(path)}
                        />
                        <span>{name}</span>
                      </label>
                      <button
                        type="button"
                        className="btn org-sync-folder-scope__open"
                        data-testid="org-sync-folder-open"
                        aria-label={`Open ${name}`}
                        onClick={() => setCurrentPath(path)}
                      >
                        Open
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
        </div>
      )}

      {hasUnsavedChanges && (
        <button
          type="button"
          className="btn org-sync-folder-scope__apply"
          data-testid="org-sync-folder-scope-apply"
          disabled={!canApply}
          onClick={() => onApply(draftScope)}
        >
          Apply folder scope
        </button>
      )}
    </div>
  );
};
