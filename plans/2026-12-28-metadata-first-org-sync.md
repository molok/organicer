# Avoid downloading unchanged Org files

## Context

Opening a locally cached Org file still calls `getFileContentsAndMetadata`,
which transfers the remote file before comparing its modification time with
`lastSyncAt`. Large files therefore use bandwidth even when they have not
changed.

## Decisions

- Add an optional metadata-only `getFileMetadata(path)` method to sync clients.
- Use Dropbox revisions, GitLab's last-commit ID, WebDAV ETags, and Forgejo's
  latest commit for the file as remote validators. If a WebDAV server has no
  ETag, or a client cannot provide a validator, keep the existing full-download
  path.
- Persist the validator with each cached Org file, namespaced by backend, so
  old cache records and files from another backend are never trusted.
- When a cached validator matches, skip the content request. If local edits
  are dirty, push them directly unless the user explicitly requested a pull;
  a forced pull still fetches remote contents.
- When a validator differs, treat it as a confirmed remote change: pull clean
  files and ask about conflicts for dirty files, regardless of timestamp skew.
  Explicit push and pull choices take precedence over timestamps.
- If a legacy cache has no validator, fetch the full file once. Store its
  validator only after the remote contents have been reconciled with the
  local copy; caches without a usable validator keep the existing
  timestamp-based fallback.

## Verification

- Unit-test metadata requests for each supporting backend and the sync
  unchanged/changed/dirty paths.
- Update the authenticated WebDAV mock to serve stable ETags and verify an
  unchanged sync does not issue a file GET.
- Run targeted Jest, the authenticated WebDAV E2E spec, lint, formatting, and
  a production build.
