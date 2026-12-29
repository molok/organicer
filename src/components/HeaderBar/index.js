import React, { PureComponent, Fragment } from 'react';
import { connect } from 'react-redux';
import { bindActionCreators } from 'redux';

import { isLandingPage } from '../../util/misc';

import { Link, withRouter } from 'react-router-dom';

import logo from 'url:../../images/organice.svg';

import './stylesheet.css';

import * as baseActions from '../../actions/base';
import * as orgActions from '../../actions/org';
import { ActionCreators as undoActions } from 'redux-undo';

import ExternalLink from '../UI/ExternalLink';

import { List } from 'immutable';
import _ from 'lodash';
import classNames from 'classnames';
import { format, isValid } from 'date-fns';

class HeaderBar extends PureComponent {
  constructor(props) {
    super(props);

    _.bindAll(this, [
      'handleChangelogClick',
      'handleModalPageDoneClick',
      'handleHeaderBarTitleClick',
      'handleBackClick',
      'handleUndoClick',
      'handleRedoClick',
      'handleSettingsClick',
    ]);
  }

  getPathRoot() {
    const {
      location: { pathname },
    } = this.props;
    return pathname.split('/')[1];
  }

  getFilename() {
    const {
      location: { pathname },
    } = this.props;
    // only show a filename if it's a file and not a path
    if (pathname.includes('.org')) {
      return pathname.substring(pathname.lastIndexOf('/') + 1, pathname.lastIndexOf('.'));
    } else {
      return '';
    }
  }

  getCurrentDirectoryName() {
    const pathParts = this.props.location.pathname.split('/').filter(Boolean);
    if (pathParts.length <= 1) {
      return 'Files';
    }
    return decodeURIComponent(pathParts[pathParts.length - 1]);
  }

  renderFileBrowserBackButton() {
    return (
      <button
        type="button"
        onClick={() => {
          window.history.back();
        }}
        className="header-bar__back-button header-bar__icon-back-button"
        aria-label="Back"
        title="Back"
        data-testid="header-file-browser-back"
      >
        <i className="fas fa-chevron-left" aria-hidden="true" />
      </button>
    );
  }

  renderOrgFileBackButton() {
    const {
      location: { pathname },
    } = this.props;

    let filePath = pathname.substr('/file'.length);
    if (filePath.endsWith('/')) {
      filePath = filePath.substring(0, filePath.length - 1);
    }

    const pathParts = filePath.split('/');
    const directoryPath = pathParts.slice(0, pathParts.length - 1).join('/');

    return (
      <Link
        to={`/files${directoryPath}`}
        onClick={this.handleBackClick}
        className="header-bar__back-button header-bar__icon-back-button"
        aria-label="File browser"
        title="File browser"
        data-testid="header-org-file-browser-back"
      >
        <i className="fas fa-folder-open" aria-hidden="true" />
      </Link>
    );
  }

  renderLogo() {
    return (
      <div className="header-bar__logo-container">
        <img className="header-bar__logo" src={logo} alt="Logo" width="30" height="30" />
        <h2 className="header-bar__app-name">organice</h2>
      </div>
    );
  }

  renderHomeFileBackButton() {
    return (
      <Link to={`/`} className="header-bar__back-button">
        <i className="fas fa-chevron-left" />
        <span className="header-bar__back-button__directory-path">Home</span>
      </Link>
    );
  }

  renderSignInBackButton() {
    return (
      <Link to={`/`} className="header-bar__back-button">
        <i className="fas fa-chevron-left" />
        <span className="header-bar__back-button__directory-path">Home</span>
      </Link>
    );
  }

  handleBackClick() {
    this.props.base.popModalPage();
  }

  renderSettingsSubPageBackButton() {
    return (
      <button
        type="button"
        className="header-bar__back-button"
        onClick={this.handleBackClick}
        aria-label="Back to Settings"
      >
        <i className="fas fa-chevron-left" />
        <span className="header-bar__back-button__directory-path">Settings</span>
      </button>
    );
  }

  renderBackButton() {
    const { activeModalPage } = this.props;

    switch (activeModalPage) {
      case 'changelog':
        return this.renderSettingsSubPageBackButton();
      case 'keyboard_shortcuts_editor':
        return this.renderSettingsSubPageBackButton();
      case 'capture_templates_editor':
        return this.renderSettingsSubPageBackButton();
      case 'file_settings_editor':
        return this.renderSettingsSubPageBackButton();
      case 'sample':
        return this.renderOrgFileBackButton();
      default:
    }

    switch (this.getPathRoot()) {
      case '':
        return this.renderLogo();
      case 'files':
        return this.renderFileBrowserBackButton();
      case 'file':
        return this.renderOrgFileBackButton();
      case 'sample':
        return this.renderHomeFileBackButton();
      case 'sign_in':
        return this.renderSignInBackButton();
      case 'settings':
        return this.renderFileBrowserBackButton();
      case 'changelog':
        return this.renderFileBrowserBackButton();
      default:
        return <div />;
    }
  }

  renderTitle() {
    const titleContainerWithText = (
      text,
      showLastModified = false,
      isInteractive = false,
      testId
    ) => (
      <div
        className={classNames('header-bar__title', {
          'header-bar__title--interactive': isInteractive,
          'header-bar__title--static': !isInteractive,
        })}
        onClick={isInteractive ? this.handleHeaderBarTitleClick : undefined}
        data-testid={testId}
      >
        <span className="header-bar__title-text">{text}</span>
        {showLastModified && this.renderLastModified()}
      </div>
    );

    switch (this.props.activeModalPage) {
      case 'changelog':
        return titleContainerWithText('Changelog');
      case 'settings':
        return titleContainerWithText('Settings');
      case 'keyboard_shortcuts_editor':
        return titleContainerWithText('Shortcuts');
      case 'capture_templates_editor':
        return titleContainerWithText('Capture');
      case 'file_settings_editor':
        return titleContainerWithText('Files');
      case 'sample':
        return titleContainerWithText('Sample', false, true);
      default:
    }

    switch (this.getPathRoot()) {
      case 'sample':
        return titleContainerWithText('Sample', false, true);
      case 'sign_in':
        return titleContainerWithText('Sign in');
      case 'files':
        return (
          <div
            className="header-bar__title header-bar__title--static"
            data-testid="header-current-directory"
          >
            <span className="header-bar__title-text">{this.getCurrentDirectoryName()}</span>
          </div>
        );
      case 'settings':
        return titleContainerWithText('Settings');
      default:
    }

    return titleContainerWithText(
      this.props.shouldShowTitleInOrgFile ? this.getFilename() : '',
      this.props.visualStyle === 'Modern' && this.getPathRoot() === 'file',
      false,
      this.getPathRoot() === 'file' ? 'header-file-title' : undefined
    );
  }

  renderLastModified() {
    const { isDirty, lastModifiedAt, localModifiedAt } = this.props;
    const timestamp = isDirty ? localModifiedAt : lastModifiedAt;
    const date = timestamp instanceof Date ? timestamp : timestamp ? new Date(timestamp) : null;

    if (!date || !isValid(date)) {
      return null;
    }

    const formattedDate = format(date, 'yyyy-MM-dd HH:mm');

    return (
      <span
        className="header-bar__last-modified"
        title={formattedDate}
        data-testid="header-file-modified-at"
      >
        {isDirty ? 'Local edit' : 'Modified'}: {formattedDate}
      </span>
    );
  }

  handleChangelogClick() {
    this.props.base.restoreStaticFile('changelog');
    this.props.base.pushModalPage('changelog');
  }

  handleModalPageDoneClick() {
    this.props.base.clearModalStack();
  }

  handleHeaderBarTitleClick() {
    this.props.org.selectHeader(null);
  }

  handleUndoClick() {
    if (this.props.isUndoEnabled) {
      this.props.undo.undo();
    }
  }

  handleRedoClick() {
    if (this.props.isRedoEnabled) {
      this.props.undo.redo();
    }
  }

  handleSettingsClick() {
    this.props.base.setLastViewedFile(this.props.path);
  }

  renderActions() {
    const {
      isAuthenticated,
      hasUnseenChangelog,
      activeModalPage,
      path,
      isUndoEnabled,
      isRedoEnabled,
    } = this.props;

    if (!!activeModalPage) {
      return (
        <button
          type="button"
          className="header-bar__actions header-bar__actions--done"
          onClick={this.handleModalPageDoneClick}
        >
          Done
        </button>
      );
    } else if (this.getPathRoot() !== 'settings') {
      const undoIconClassName = classNames(
        'fas fa-undo header-bar__actions__item header-bar__actions__item--button',
        { 'header-bar__actions__item--disabled': !isUndoEnabled }
      );
      const redoIconClassName = classNames(
        'fas fa-redo header-bar__actions__item header-bar__actions__item--button',
        { 'header-bar__actions__item--disabled': !isRedoEnabled }
      );

      const settingsIconClassName = classNames('fas fa-cogs header-bar__actions__item');

      return (
        <div className="header-bar__actions">
          {!isAuthenticated && this.getPathRoot() !== 'sign_in' && (
            <Link
              to="/sign_in"
              className="header-bar__actions__item"
              title="Sign in"
              aria-label="Sign in"
            >
              Sign in
            </Link>
          )}

          {!isAuthenticated && (
            <ExternalLink href="https://github.com/200ok-ch/organice">
              <i className="fab fa-github header-bar__actions__item" />
            </ExternalLink>
          )}

          {isAuthenticated &&
            !activeModalPage &&
            !!path &&
            this.getPathRoot() !== 'files' &&
            (isUndoEnabled || isRedoEnabled) && (
              <Fragment>
                {isUndoEnabled && (
                  <button
                    type="button"
                    className={undoIconClassName}
                    onClick={this.handleUndoClick}
                    title="Undo"
                    aria-label="Undo"
                  />
                )}
                {isRedoEnabled && (
                  <button
                    type="button"
                    className={redoIconClassName}
                    onClick={this.handleRedoClick}
                    title="Redo"
                    aria-label="Redo"
                  />
                )}
              </Fragment>
            )}

          {isAuthenticated && (
            <div className="header-bar__actions__group">
              {hasUnseenChangelog && (
                <button
                  type="button"
                  className="changelog-icon--has-unseen-changelog header-bar__actions__item header-bar__actions__item--button fas fa-gift"
                  onClick={this.handleChangelogClick}
                  title="Changelog"
                  aria-label="Changelog"
                />
              )}
              <Link
                to="/settings"
                onClick={this.handleSettingsClick}
                className={settingsIconClassName}
                title="Settings"
                aria-label="Settings"
              />
            </div>
          )}
        </div>
      );
    }
  }

  render() {
    const className = classNames('header-bar', {
      'header-bar--with-logo': this.getPathRoot() === '',
      'header-bar--file-browser': this.getPathRoot() === 'files',
    });

    // The LP does not show the HeaderBar
    if (!isLandingPage()) {
      return (
        <div className={className}>
          {this.renderBackButton()}
          {this.renderTitle()}
          {this.renderActions()}
        </div>
      );
    }
    return null;
  }
}

const mapStateToProps = (state) => {
  const path = state.org.present.get('path');
  return {
    isAuthenticated: state.syncBackend.get('isAuthenticated'),
    hasUnseenChangelog: state.base.get('hasUnseenChangelog'),
    activeModalPage: state.base.get('modalPageStack', List()).last(),
    shouldShowTitleInOrgFile: state.base.get('shouldShowTitleInOrgFile'),
    path,
    isDirty: state.org.present.getIn(['files', path, 'isDirty']),
    lastModifiedAt: state.org.present.getIn(['files', path, 'lastModifiedAt']),
    localModifiedAt: state.org.present.getIn(['files', path, 'localModifiedAt']),
    visualStyle: state.base.get('visualStyle') || 'Modern',
    isUndoEnabled: state.org.past.length > 0,
    isRedoEnabled: state.org.future.length > 0,
    syncBackendType: state.syncBackend.get('client') && state.syncBackend.get('client').type,
  };
};

const mapDispatchToProps = (dispatch) => {
  return {
    base: bindActionCreators(baseActions, dispatch),
    org: bindActionCreators(orgActions, dispatch),
    undo: bindActionCreators(undoActions, dispatch),
  };
};

export default withRouter(connect(mapStateToProps, mapDispatchToProps)(HeaderBar));
