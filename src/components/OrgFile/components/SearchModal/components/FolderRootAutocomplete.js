import React, { useEffect, useRef, useState } from 'react';
import { retryOnTooManyRequests } from '../../../../../util/rate_limit_retry';

const SUGGESTION_DEBOUNCE_MS = 350;
const MAX_SUGGESTION_PAGES = 5;

const splitPath = (path) =>
  String(path || '')
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean);

const folderQuery = (value, client) => {
  const input = String(value || '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/\/+$/, '');
  const segments = splitPath(input);
  const prefix = segments.pop() || '';

  if (!prefix) return null;

  const parentSegments = segments;
  const parentPath =
    parentSegments.length > 0
      ? `/${parentSegments.join('/')}`
      : client.type === 'Dropbox'
      ? ''
      : '/';
  return { parentPath, parentSegments, prefix };
};

const entryValue = (entry, key) => (entry && entry.get ? entry.get(key) : entry && entry[key]);

const directChildFolderPath = (path, parentSegments, clientType) => {
  const segments = splitPath(path);
  if (segments.length !== parentSegments.length + 1) return null;
  const parentMatches = parentSegments.every((segment, index) =>
    clientType === 'Dropbox'
      ? segment.toLowerCase() === segments[index].toLowerCase()
      : segment === segments[index]
  );
  return parentMatches ? segments.join('/') : null;
};

const folderPathValue = (folderPath) => `${folderPath}/`;

const listFolderPage = (client, parentPath, cursor, signal) => {
  if (cursor) {
    return client.type === 'GitLab'
      ? client.getMoreDirectoryListing(cursor, { signal })
      : client.getMoreDirectoryListing(cursor);
  }
  return client.type === 'GitLab'
    ? client.getDirectoryListing(parentPath, { signal })
    : client.getDirectoryListing(parentPath);
};

function FolderRootAutocomplete({ client, value, onChange, disabled, isValid }) {
  const [suggestions, setSuggestions] = useState([]);
  const [suggestionStatus, setSuggestionStatus] = useState('');
  const requestId = useRef(0);
  const listingCache = useRef({ client: null, foldersByParent: new Map() });

  useEffect(() => {
    const currentRequestId = ++requestId.current;
    if (!client || disabled || !isValid) {
      setSuggestions([]);
      setSuggestionStatus('');
      return undefined;
    }

    const query = folderQuery(value, client);
    if (!query) {
      setSuggestions([]);
      setSuggestionStatus('');
      return undefined;
    }

    if (listingCache.current.client !== client) {
      listingCache.current = { client, foldersByParent: new Map() };
    }

    const cacheKey = query.parentPath;
    let cachedListing = listingCache.current.foldersByParent.get(cacheKey);
    if (!cachedListing) {
      cachedListing = {
        folders: new Set(),
        hasLoadedFirstPage: false,
        hasMore: false,
        cursor: null,
      };
      listingCache.current.foldersByParent.set(cacheKey, cachedListing);
    }

    const controller = new AbortController();
    setSuggestions([]);
    setSuggestionStatus('');

    const timer = setTimeout(async () => {
      const getMatches = () =>
        Array.from(cachedListing.folders)
          .filter((folder) =>
            folder.split('/').pop().toLowerCase().startsWith(query.prefix.toLowerCase())
          )
          .map(folderPathValue);

      setSuggestionStatus('Loading folder suggestions...');
      let pagesRead = 0;
      const retryOptions = {
        signal: controller.signal,
        initialBackoffMs: client.type === 'GitLab' ? 60000 : undefined,
        maxBackoffMs: client.type === 'GitLab' ? 60000 : undefined,
        onRetry: () => {
          if (currentRequestId === requestId.current) {
            setSuggestionStatus('The backend is rate limiting folder suggestions; retrying...');
          }
        },
      };
      try {
        while (
          (!cachedListing.hasLoadedFirstPage ||
            (!!query.prefix && getMatches().length === 0 && cachedListing.hasMore)) &&
          pagesRead < MAX_SUGGESTION_PAGES
        ) {
          const page = await retryOnTooManyRequests(
            () =>
              listFolderPage(
                client,
                query.parentPath,
                cachedListing.hasLoadedFirstPage ? cachedListing.cursor : null,
                controller.signal
              ),
            retryOptions
          );
          if (currentRequestId !== requestId.current) return;

          (page && page.listing ? page.listing : []).forEach((entry) => {
            if (!entryValue(entry, 'isDirectory')) return;
            const folderPath = directChildFolderPath(
              entryValue(entry, 'path'),
              query.parentSegments,
              client.type
            );
            if (folderPath) cachedListing.folders.add(folderPath);
          });
          cachedListing.hasLoadedFirstPage = true;
          cachedListing.hasMore = !!(page && page.hasMore);
          cachedListing.cursor = page && page.additionalSyncBackendState;
          pagesRead += 1;

          if (!query.prefix || !cachedListing.hasMore || !cachedListing.cursor) break;
        }

        if (currentRequestId !== requestId.current) return;
        const matches = getMatches();
        setSuggestions(matches);
        setSuggestionStatus(
          matches.length > 0
            ? ''
            : cachedListing.hasMore
            ? 'No match in the first folder pages; you can continue typing the path.'
            : 'No matching folders found; you can still enter the path manually.'
        );
      } catch (_error) {
        if (currentRequestId !== requestId.current || controller.signal.aborted) return;
        setSuggestions([]);
        setSuggestionStatus('Folder suggestions are unavailable; you can still enter the path.');
      }
    }, SUGGESTION_DEBOUNCE_MS);

    return () => {
      clearTimeout(timer);
      controller.abort();
      requestId.current += 1;
    };
  }, [client, disabled, isValid, value]);

  return (
    <>
      <label className="global-search__root" htmlFor="global-search-root">
        <span>Start folder (blank for backend root)</span>
        <input
          id="global-search-root"
          type="text"
          className="textfield"
          value={value}
          onChange={onChange}
          disabled={disabled}
          placeholder="e.g. personal"
          list="global-search-folder-suggestions"
          data-testid="search-root-folder"
          aria-invalid={!isValid}
        />
        <datalist id="global-search-folder-suggestions">
          {suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
        {!isValid && (
          <span className="global-search__root-error">
            Use a folder path without "." or ".." segments.
          </span>
        )}
        {suggestionStatus && (
          <span className="global-search__root-status" aria-live="polite">
            {suggestionStatus}
          </span>
        )}
      </label>
    </>
  );
}

export default FolderRootAutocomplete;
