# Search all remote Org files

## Context

Search currently only includes the open file and other loaded files explicitly
enabled in File settings. Users want a single opt-in to search every `.org`
file in the connected backend, including files they have never opened.

## Decisions

- Add an explicit, per-query opt-in checkbox in the Search modal. It starts
  unchecked, is reset when the query changes or Search closes, and is not
  persisted.
- Let the user enter a folder path as the discovery root; a blank path means
  the backend root. Autocomplete existing folders at each nested path level,
  accept paths with or without a trailing slash, and include only results
  beneath the selected root.
- Put global-search controls in a collapsed panel below the search field so
  the query is entered before the opt-in is exposed.
- Recursively discover `.org` files through the backend's existing directory
  listing and pagination APIs. Do not include `.org_archive` files.
- Cache and parse discovered files without opening them. Use existing remote
  validators to reuse unchanged cached content; download content when missing,
  changed, or when a backend has no usable validator.
- Keep dirty local copies intact. If a metadata or content request fails, keep
  searching the local copy when one exists and report the failed path.
- Limit concurrent downloads, show scan progress, allow cancellation, and
  continue after individual directory or file failures.
- When the option is enabled, include all indexed `.org` files in Search while
  leaving Agenda, Task List, and Refile inclusion rules unchanged.
- Pace GitLab API requests through one shared per-request scheduler. Make its
  requests-per-minute limit configurable in Settings, defaulting to 90 with a
  maximum of 2,000, and keep 429 retries as a fallback.

## Verification

- Test recursive discovery, pagination, selected-root filtering, exact `.org`
  filtering, cache hits, content downloads, failures, cancellation, and search
  inclusion.
- Add an authenticated WebDAV E2E case that searches only a selected folder,
  finds an unopened nested Org file, and requires opt-in again after editing
  the query.
- Update `sample.org`, `README.org`, and `changelog.org`.
