// INFO: There's an <ActionDrawer> component within the <OrgFile>
// component, as well.

import React, { useState } from 'react';
import { connect } from 'react-redux';
import { bindActionCreators } from 'redux';
import _ from 'lodash';

import './../../../OrgFile/components/ActionDrawer/stylesheet.css';

import * as orgActions from '../../../../actions/org';
import * as syncActions from '../../../../actions/sync_backend';

import ActionButton from '../../../OrgFile/components/ActionDrawer/components/ActionButton';

const ensureCompleteFilename = (fileName) => {
  return fileName.endsWith('.org') ? fileName : `${fileName}.org`;
};

const ActionDrawer = ({ org, files, syncBackend, path, isFavoritesView, onToggleFavorites }) => {
  const [isCreating, setIsCreating] = useState(false);

  const handleAddNewOrgFileClick = async () => {
    const content = '* First header\nExtend the file from here.';
    let fileName = prompt('New filename:');

    if (!fileName) return;

    fileName = ensureCompleteFilename(fileName);
    let newPath = `${path}/${fileName}`;

    if (_.includes(files, newPath)) {
      alert('File already exists. Aborting.');
    } else {
      setIsCreating(true);
      try {
        if (await syncBackend.createFile(newPath, content)) {
          org.addNewFile(newPath, content);
        }
      } finally {
        setIsCreating(false);
      }
    }
  };

  const mainButtonStyle = {
    opacity: 1,
    position: 'relative',
    zIndex: 1,
  };

  return (
    <div className="action-drawer-container nice-scroll">
      <div className="file-browser__favorites-action">
        <ActionButton
          iconName={isFavoritesView ? 'folder-open' : 'star'}
          onClick={onToggleFavorites}
          tooltip={isFavoritesView ? 'Return to current folder' : 'Favorites'}
          ariaLabel={isFavoritesView ? 'Return to current folder' : 'Show favorites'}
          ariaPressed={isFavoritesView}
          dataTestId="file-browser-favorites-button"
        />
        <span className="file-browser__favorites-label">
          {isFavoritesView ? 'Current folder' : 'Favorites'}
        </span>
      </div>
      {!isFavoritesView && (
        <div
          className="action-drawer__capture-buttons-container"
          style={{
            marginLeft: 'auto',
            marginRight: 0,
          }}
        >
          <ActionButton
            iconName="plus"
            subIconName={isCreating ? 'spinner' : null}
            shouldSpinSubIcon={isCreating}
            isDisabled={isCreating}
            onClick={handleAddNewOrgFileClick}
            style={mainButtonStyle}
            tooltip="Add new Org file"
          />
        </div>
      )}
    </div>
  );
};

const mapStateToProps = (state) => {
  const path = state.syncBackend.get('currentPath');
  let files = state.syncBackend.getIn(['currentFileBrowserDirectoryListing', 'listing']);
  files = files ? files.map((e) => e.get('path')).toJS() : [];
  return {
    path,
    files,
  };
};

const mapDispatchToProps = (dispatch) => {
  return {
    org: bindActionCreators(orgActions, dispatch),
    syncBackend: bindActionCreators(syncActions, dispatch),
  };
};

export default connect(mapStateToProps, mapDispatchToProps)(ActionDrawer);
