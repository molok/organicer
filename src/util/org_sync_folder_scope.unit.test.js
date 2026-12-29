import { fromJS } from 'immutable';
import {
  getOrgSyncFolderScope,
  getOrgSyncFolderScopeKey,
  isPathInOrgSyncFolderScope,
  normalizeOrgSyncFolderScope,
  orgSyncFolderScopeFingerprint,
  shouldTraverseOrgSyncFolder,
} from './org_sync_folder_scope';

test('normalizes scope folders and removes redundant descendants', () => {
  expect(
    normalizeOrgSyncFolderScope(
      { mode: 'include', folders: ['/notes/', '/notes/archive', 'notes', '/../invalid'] },
      'WebDAV'
    )
  ).toEqual({ mode: 'include', folders: ['/notes'] });
});

test('matches whole path segments for include and exclude scopes', () => {
  const includeScope = { mode: 'include', folders: ['/notes'] };
  const excludeScope = { mode: 'exclude', folders: ['/notes/archive'] };

  expect(isPathInOrgSyncFolderScope('/notes/today.org', includeScope)).toBe(true);
  expect(isPathInOrgSyncFolderScope('/notes2/today.org', includeScope)).toBe(false);
  expect(isPathInOrgSyncFolderScope('/notes/archive/old.org', excludeScope)).toBe(false);
  expect(isPathInOrgSyncFolderScope('/notes/current.org', excludeScope)).toBe(true);
});

test('include scopes traverse ancestor folders to reach selected subfolders', () => {
  const scope = { mode: 'include', folders: ['/notes/deep'] };

  expect(shouldTraverseOrgSyncFolder('/', scope)).toBe(true);
  expect(shouldTraverseOrgSyncFolder('/notes', scope)).toBe(true);
  expect(shouldTraverseOrgSyncFolder('/notes/deep', scope)).toBe(true);
  expect(shouldTraverseOrgSyncFolder('/archive', scope)).toBe(false);
});

test('stores and fingerprints scopes by backend namespace', () => {
  const client = { type: 'GitLab', binaryCacheNamespace: 'GitLab:project' };
  const scopes = fromJS({
    'GitLab:project': { mode: 'exclude', folders: ['/archive'] },
    'WebDAV:https://example.test': { mode: 'include', folders: ['/notes'] },
  });

  expect(getOrgSyncFolderScopeKey(client)).toBe('GitLab:project');
  expect(getOrgSyncFolderScope(scopes, client)).toEqual({
    mode: 'exclude',
    folders: ['/archive'],
  });
  expect(orgSyncFolderScopeFingerprint({ mode: 'exclude', folders: ['/archive/'] }, 'GitLab')).toBe(
    '{"mode":"exclude","folders":["/archive"]}'
  );
});
