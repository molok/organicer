# Keep favorite Org files local to this device

## Context

The File Browser needs a quick way to revisit important Org files without
adding another control to the crowded open-file header. Favorites must stay
separate from search bookmarks, backend settings, Org-file storage, and the
binary cache; favoriting a file must not create a repository commit or imply
offline pinning.

## Decisions

- Add favorites only for Org files, with a star control on each file row.
- Open a virtual Favorites view from a labeled control in the File Browser's
  bottom action bar. Keep the view in the URL query so it survives reloads.
- Persist `{namespace, path}` records in a dedicated IndexedDB object store.
  Use the backend namespace to avoid path collisions between repositories.
- Keep favorite metadata out of settings persistence and remote config. Clear
  it on sign-out along with the local file and binary caches.
- Treat favorites as shortcuts, not offline pins. Open a favorite offline only
  when its Org file is already cached.

## Verification

- Test IndexedDB persistence, namespace isolation, removal, sign-out clearing,
  and database upgrade from schema version 3.
- Add an authenticated WebDAV E2E flow for favoriting, browsing, persistence
  across reloads, and confirming that the backend receives no writes.
- Document the workflow and local/offline behavior in the interactive sample,
  README, changelog, and architecture decision record.
