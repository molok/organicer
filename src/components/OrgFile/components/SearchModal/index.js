import React, { useState, useEffect, useRef } from 'react';
import { connect } from 'react-redux';
import { bindActionCreators } from 'redux';
import { capitalize } from 'lodash';
import { List, Map } from 'immutable';
import { Link } from 'react-router-dom';

import './stylesheet.css';

import classNames from 'classnames';
import HeaderListView from './components/HeaderListView';
import SearchHelp from './components/SearchHelp';
import FolderRootAutocomplete from './components/FolderRootAutocomplete';

import { isMobileBrowser, isIos } from '../../../../lib/browser_utils';
import { millisDuration } from '../../../../lib/timestamps';

import * as orgActions from '../../../../actions/org';
import * as baseActions from '../../../../actions/base';
import * as searchActions from '../../../../actions/search';
import { normalizeGitLabRequestsPerMinute } from '../../../../util/gitlab_request_pacer';
import { normalizeGlobalSearchRoot } from '../../../../util/global_search_scope';

// INFO: SearchModal, AgendaModal and TaskListModal are very similar
// in structure and partially in logic. When changing one, consider
// changing all.
function SearchModal(props) {
  const [dateDisplayType, setdateDisplayType] = useState('absolute');
  const [searchRoot, setSearchRoot] = useState('');
  const [globalSearchExpanded, setGlobalSearchExpanded] = useState(false);
  const searchInputRef = useRef(null);
  const {
    searchFilter,
    searchFilterValid,
    searchFilterSuggestions,
    allBookmarks,
    context,
    showClockedTimes,
    clockedTime,
    activeClocks,
    searchAllOrgFiles,
    globalIndex = Map(),
    syncBackendClient,
    gitLabRequestsPerMinute,
    isOnline,
  } = props;
  const bookmarks = allBookmarks.get(context);
  const bookmarkChosen = bookmarks.contains(searchFilter);
  const canSaveBookmark = searchFilterValid && searchFilter.length !== 0;
  const globalIndexStatus = globalIndex.get('status', 'idle');
  const isIndexing = globalIndexStatus === 'discovering' || globalIndexStatus === 'indexing';
  const globalIndexIssues = globalIndex.get('issues') || List();
  const searchRootIsValid = !searchRoot
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter(Boolean)
    .some((segment) => segment === '.' || segment === '..');
  const searchQueryIsEmpty = !searchFilter || !searchFilter.trim();
  const indexedRoot = globalIndex.get('rootPath') || '/';

  function handleHeaderClick(path, headerId) {
    props.onClose(path, headerId);
  }

  function handleToggleDateDisplayType() {
    setdateDisplayType(dateDisplayType === 'absolute' ? 'relative' : 'absolute');
  }

  function handleFilterChange(event) {
    if (context === 'search' && searchAllOrgFiles) {
      props.search.cancelGlobalSearchIndex();
      props.base.setSearchAllOrgFiles(false, '/');
    }
    props.org.setSearchFilterInformation(
      event.target.value,
      event.target.selectionStart,
      context,
      false,
      '/'
    );
  }

  function handleSearchAllFilesChange(event) {
    const enabled = event.target.checked;
    if (enabled && !searchRootIsValid) return;
    const normalizedRoot = normalizeGlobalSearchRoot(
      searchRoot,
      syncBackendClient && syncBackendClient.type
    );
    props.base.setSearchAllOrgFiles(enabled, normalizedRoot);
    props.org.setSearchFilterInformation(
      searchFilter,
      searchFilter.length,
      context,
      enabled,
      normalizedRoot
    );
    if (!enabled) {
      props.search.cancelGlobalSearchIndex();
    }
  }

  function onBookmarkButtonClick() {
    if (bookmarkChosen) {
      props.org.deleteBookmark(context, searchFilter);
    } else if (canSaveBookmark) {
      props.org.saveBookmark(context, searchFilter);
    }
  }

  // On iOS, directly using the `autoFocus` prop on an input can cause the
  // input field to scroll off-screen when a drawer/modal appears and the
  // virtual keyboard slides up. The browser's attempt to scroll the focused
  // input into view can miscalculate due to the simultaneous UI changes.
  //
  // To mitigate this:
  // 1. On non-iOS devices: We programmatically focus the input with a slight
  //    delay (150ms). This allows the UI and keyboard animations to settle.
  // 2. On iOS devices: We now avoid auto-focusing altogether. The user
  //    will need to tap the input field to activate it. This provides a
  //    more stable experience on iOS.
  useEffect(() => {
    if (!isIos() && searchInputRef.current && context !== 'Clock List' && !activeClocks) {
      const timerId = setTimeout(() => {
        if (searchInputRef.current) {
          searchInputRef.current.focus();
        }
      }, 150);
      return () => clearTimeout(timerId);
    }
  }, [context, activeClocks]); // Re-run if context or activeClocks changes

  useEffect(() => {
    if (searchAllOrgFiles && syncBackendClient && !activeClocks) {
      props.search.indexAllOrgFiles(searchRoot);
    }
  }, [searchAllOrgFiles, syncBackendClient, isOnline, searchRoot, activeClocks]);

  useEffect(() => {
    if (context !== 'search' || activeClocks) return undefined;
    return () => {
      props.search.cancelGlobalSearchIndex();
      props.base.setSearchAllOrgFiles(false, '/');
    };
  }, [context, activeClocks, props.search, props.base]);

  const globalIndexMessage =
    globalIndex.get('rateLimitedRequests', 0) > 0
      ? 'The backend is rate limiting requests; retrying automatically.'
      : {
          discovering: `Finding Org files under ${indexedRoot}...`,
          indexing: `Checking ${globalIndex.get('completed', 0)} of ${globalIndex.get(
            'total',
            0
          )} files under ${indexedRoot}...`,
          complete: `Indexed ${globalIndex.get('total', 0)} Org file(s) under ${indexedRoot}.`,
          cancelled: `Scan stopped at ${globalIndex.get('completed', 0)} of ${globalIndex.get(
            'total',
            0
          )} files under ${indexedRoot}.`,
          offline: 'Offline: searching saved copies. Reconnect to check remote files.',
          unavailable: 'Sign in to scan remote files. Saved copies remain searchable.',
        }[globalIndexStatus];
  const globalIndexMessageWithFallback =
    globalIndexMessage ||
    (!syncBackendClient ? 'Sign in to scan remote files. Saved copies remain searchable.' : null);
  const globalSearchCollapsedStatus = searchAllOrgFiles
    ? isIndexing
      ? 'Scanning...'
      : globalIndexStatus === 'complete'
      ? `Indexed ${globalIndex.get('total', 0)} file(s)`
      : globalIndexMessageWithFallback
    : '';

  return (
    <>
      {context === 'search' ? (
        <div className="task-list__modal-title_search">
          {showClockedTimes ? (
            <span title="Sum of time logged on all search results directly (not including time logged on their children)">
              {millisDuration(clockedTime)}
            </span>
          ) : null}
        </div>
      ) : (
        <div className="task-list__modal-title">
          <h2 className="agenda__title">{capitalize(context)}</h2>
        </div>
      )}

      {activeClocks ? null : (
        <div className="search-input-container">
          <div className="search-input-line">
            <datalist id="task-list__datalist-filter">
              {(searchFilter.length === 0 ? bookmarks : searchFilterSuggestions).map(
                (string, idx) => (
                  <option key={idx} value={string} />
                )
              )}
            </datalist>

            <div className="search__input-container">
              <input
                type="text"
                value={searchFilter}
                // Disable auto-capitalization for convenience (autoComplete must also be off to
                // achieve this on Android).
                ref={searchInputRef}
                autoCapitalize="none"
                autoComplete="off"
                className={classNames('textfield', 'task-list__filter-input', {
                  'task-list__filter-input--invalid': !!searchFilter && !searchFilterValid,
                })}
                data-testid="search-filter-input"
                aria-label="Search headings, TODO keywords, tags and properties"
                placeholder="Search or filter..."
                list="task-list__datalist-filter"
                onChange={handleFilterChange}
              />
            </div>

            <i
              className={classNames('fas fa-lg bookmark__icon ', {
                'fa-star': !bookmarkChosen,
                'fa-trash': bookmarkChosen,
                bookmark__icon__enabled: canSaveBookmark,
              })}
              onClick={onBookmarkButtonClick}
            />
          </div>
          <SearchHelp />
          {context === 'search' && (
            <div className="global-search">
              <button
                type="button"
                className="global-search__summary"
                aria-expanded={globalSearchExpanded}
                aria-controls="global-search-options"
                data-testid="global-search-options-toggle"
                onClick={() => setGlobalSearchExpanded((expanded) => !expanded)}
              >
                <span>Search all .org files</span>
                {globalSearchCollapsedStatus && (
                  <span className="global-search__summary-status" aria-live="polite">
                    {globalSearchCollapsedStatus}
                  </span>
                )}
                <i
                  className={classNames('fas', {
                    'fa-chevron-down': !globalSearchExpanded,
                    'fa-chevron-up': globalSearchExpanded,
                  })}
                  aria-hidden="true"
                />
              </button>
              <div
                id="global-search-options"
                className="global-search__content"
                hidden={!globalSearchExpanded}
              >
                <FolderRootAutocomplete
                  client={syncBackendClient}
                  value={searchRoot}
                  onChange={(event) => setSearchRoot(event.target.value)}
                  disabled={searchAllOrgFiles || !globalSearchExpanded}
                  isValid={searchRootIsValid}
                />
                <label className="global-search__toggle">
                  <input
                    type="checkbox"
                    checked={searchAllOrgFiles}
                    onChange={handleSearchAllFilesChange}
                    disabled={!searchRootIsValid || searchQueryIsEmpty}
                    data-testid="search-all-org-files"
                  />
                  <span>Search all .org files under this folder</span>
                </label>
                <p className="global-search__description">
                  Enter your query first, then enable this for a remote scan. Editing the query or
                  closing Search turns it off. Folder suggestions make debounced directory-listing
                  requests, cached for this Search session, and can be selected at each path level.
                  The file scan starts only after you enable the checkbox. The first scan downloads
                  files that are not cached yet; later scans check remote revisions when available.
                </p>
                {syncBackendClient && syncBackendClient.type === 'GitLab' && (
                  <div className="global-search__rate-limit">
                    GitLab limit: {gitLabRequestsPerMinute} requests/minute.{' '}
                    <Link to="/settings">Configure</Link>
                  </div>
                )}
                {searchAllOrgFiles && (
                  <div className="global-search__status" aria-live="polite">
                    {globalIndexMessageWithFallback}
                    {globalIndex.get('issueCount', 0) > 0 && (
                      <span>
                        {' '}
                        {globalIndex.get('issueCount')} item(s) could not be checked; saved copies
                        remain searchable when available.
                      </span>
                    )}
                    {globalIndex.get('unsyncedCount', 0) > 0 && (
                      <span>
                        {' '}
                        {globalIndex.get('unsyncedCount')} file(s) with unsynced edits use their
                        local copy.
                      </span>
                    )}
                    <button
                      type="button"
                      className="global-search__button"
                      onClick={
                        isIndexing
                          ? props.search.cancelGlobalSearchIndex
                          : () => props.search.indexAllOrgFiles(searchRoot)
                      }
                      disabled={!isIndexing && !syncBackendClient}
                    >
                      {isIndexing
                        ? 'Cancel scan'
                        : globalIndexStatus === 'complete'
                        ? 'Refresh index'
                        : 'Scan this folder'}
                    </button>
                    {globalIndexIssues.size > 0 && (
                      <details className="global-search__issues">
                        <summary>Show files not checked</summary>
                        <ul>
                          {globalIndexIssues.map((issue) => (
                            <li key={issue}>{issue}</li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      <div
        className="task-list__headers-container"
        // On mobile devices, the Drawer already handles the touch
        // event. Hence, scrolling within the Drawers container does
        // not work with the same event. Therefore, we're just opting
        // to scroll the whole drawer. That's not the best UX. And a
        // better CSS juggler than me is welcome to improve on it.
        style={isMobileBrowser ? undefined : { overflow: 'auto' }}
      >
        <HeaderListView
          onHeaderClick={handleHeaderClick}
          dateDisplayType={dateDisplayType}
          onToggleDateDisplayType={handleToggleDateDisplayType}
          context={activeClocks ? 'Clock List' : context}
        />
      </div>
    </>
  );
}

const mapStateToProps = (state) => {
  return {
    path: state.org.present.get('path'),
    searchFilter: state.org.present.getIn(['search', 'searchFilter']),
    searchFilterValid: state.org.present.getIn(['search', 'searchFilterValid']),
    searchFilterSuggestions: state.org.present.getIn(['search', 'searchFilterSuggestions']) || [],
    allBookmarks: state.org.present.get('bookmarks'),
    showClockedTimes: state.org.present.getIn(['search', 'showClockedTimes']),
    clockedTime: state.org.present.getIn(['search', 'clockedTime']),
    searchAllOrgFiles: state.base.get('searchAllOrgFiles', false),
    globalIndex: state.org.present.getIn(['search', 'globalIndex']),
    syncBackendClient: state.syncBackend.get('client'),
    gitLabRequestsPerMinute: normalizeGitLabRequestsPerMinute(
      state.base.get('gitLabRequestsPerMinute')
    ),
    isOnline: state.base.get('online'),
  };
};

const mapDispatchToProps = (dispatch) => ({
  org: bindActionCreators(orgActions, dispatch),
  base: bindActionCreators(baseActions, dispatch),
  search: bindActionCreators(searchActions, dispatch),
});

export default connect(mapStateToProps, mapDispatchToProps)(SearchModal);
