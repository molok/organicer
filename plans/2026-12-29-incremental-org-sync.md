# Keep all remote Org files synchronized

## Context

The global search index can discover and cache every remote `.org` file, but
each run currently re-lists folders and checks cached files individually.
Users with large GitLab repositories need an opt-in way to keep all remote Org
files current without repeating that work when the repository has not changed.

## Decisions

- Add a user setting, off by default, to keep all remote `.org` files in the
  local cache. Run it after sign-in/config loading, when the app returns online,
  and when it becomes visible.
- Store a device-local checkpoint for the backend/project. The checkpoint is
  advanced only after the remote snapshot has been fully reconciled.
- Save complete directory listings during full scans and refresh the affected
  folders and their ancestors during GitLab deltas, so cached files can be
  reached through the File Browser while offline. Older GitLab checkpoints get
  a one-time directory-only backfill without rechecking cached file contents.
- For GitLab, store the default branch commit SHA. If it is unchanged, skip
  directory discovery and per-file metadata requests. If it changed, compare
  the saved and current commits and process only changed `.org` paths.
- If there is no checkpoint or comparison is incomplete/unavailable, use a
  full remote Org-file scan. If the branch moves during reconciliation, compare
  the scanned and final commits; advance to the final commit only when there are
  no in-scope Org-file changes. Otherwise keep the old checkpoint. Unresolved
  conflicts also keep the old checkpoint.
- For backends without a repository snapshot API, keep the same setting and
  use a recursive listing plus per-file validators as the safe fallback.
- Preserve dirty local copies. Local-only edits remain pending push; a remote
  change to the same dirty file is reported and does not advance the checkpoint.
  Existing per-file sync remains the resolution path.
- Clean cached files removed from the remote repository can be evicted from the
  local Org cache. Keep the copy and report attention when it is dirty or open.
- Show progress, last-check outcome, pending local edits, and unresolved paths
  beside the setting.

## Verification

- Test GitLab head-SHA no-op, changed-path comparison, filtering, incomplete
  comparisons, branch movement with and without in-scope Org-file changes, and
  checkpoint persistence.
- Test full-scan fallback, local dirty-copy preservation, and no checkpoint
  advancement for unresolved conflicts.
- Add an authenticated E2E flow that enables the setting, verifies initial
  synchronization, confirms a no-op check when the repository is unchanged,
  and confirms only a changed Org file is fetched after a commit.
- Document the setting in `sample.org`, `README.org`, `WIKI.org`, and
  `changelog.org`.
