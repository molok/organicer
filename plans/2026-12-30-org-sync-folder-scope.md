# Keep all remote Org sync folder-scoped

## Context

Users with large repositories want the opt-in all-Org-file sync to keep only
chosen folders current or to omit known large/archive folders. The scope must
work with both recursive full scans and GitLab repository comparisons, while
preserving local data outside the active scope.

## Decisions

- Keep `All folders` as the default and add `Only selected folders` and `All
  except selected folders`.
- Select exact folders with a browsable folder picker. A selection covers its
  full subtree; there are no glob patterns or nested exceptions.
- Store scopes by backend namespace. Applying an effective scope change starts
  a full reconciliation of that scope.
- Include the scope fingerprint in the GitLab checkpoint. Filter commit
  comparisons to the active scope and force a full scan when the scope changes.
- During full scans, descend only into selected subtrees and their ancestors
  for include mode, or prune excluded subtrees for exclude mode.
- Never evict cached files outside the active scope. Keep clean stale-file
  cleanup and dirty-file protection inside the active scope.
- Show a compact File Browser status icon per Org file for automatic-sync
  coverage, local availability, dirty edits, and sync attention.

## Verification

- Unit-test path normalization, boundary matching, traversal, backend-specific
  persistence, filtered discovery, GitLab comparison filtering, checkpoint
  invalidation, and scoped cache cleanup.
- Add an authenticated E2E flow that selects one folder, syncs only its Org
  file, and checks the File Browser statuses for included and excluded files.
- Document the scope options, cache-retention behavior, and File Browser
  indicators in README, tutorial, changelog, and this ADR.
