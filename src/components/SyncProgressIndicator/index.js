import React, { useEffect, useState } from 'react';

import './stylesheet.css';

const SyncProgressIndicator = ({ status, isLoadingActivity = false }) => {
  const isSyncRunning = status && status.get('status') === 'running';
  const [isActivityVisible, setIsActivityVisible] = useState(false);
  const [isActivityFinishing, setIsActivityFinishing] = useState(false);

  useEffect(() => {
    if (!isLoadingActivity) {
      return undefined;
    }

    setIsActivityFinishing(false);
    const timeout = setTimeout(() => setIsActivityVisible(true), 1000);
    return () => clearTimeout(timeout);
  }, [isLoadingActivity]);

  useEffect(() => {
    if (isLoadingActivity || !isActivityVisible) {
      return undefined;
    }

    setIsActivityFinishing(true);
    const timeout = setTimeout(() => {
      setIsActivityVisible(false);
      setIsActivityFinishing(false);
    }, 200);
    return () => clearTimeout(timeout);
  }, [isLoadingActivity, isActivityVisible]);

  const showActivity = !isSyncRunning && isActivityVisible;
  if (!isSyncRunning && !showActivity) {
    return null;
  }

  const isSyncingImages = isSyncRunning && status.get('stage') === 'syncing-images';
  const completed = isSyncingImages
    ? status.get('imageCompleted', 0)
    : isSyncRunning
    ? status.get('completed', 0)
    : 0;
  const total = isSyncingImages
    ? status.get('imageTotal', 0)
    : isSyncRunning
    ? status.get('total', 0)
    : 0;
  const isDeterminate =
    isSyncRunning &&
    ((status.get('stage') === 'indexing' && total > 0) || (isSyncingImages && total > 0));
  const progress = isDeterminate ? Math.min(1, completed / total) : 0;
  const barStyle = isDeterminate ? { transform: `scaleX(${progress})` } : undefined;

  return (
    <div
      className={`sync-progress-indicator${
        isDeterminate ? ' sync-progress-indicator--determinate' : ''
      }${showActivity ? ' sync-progress-indicator--activity' : ''}${
        showActivity && isActivityFinishing ? ' sync-progress-indicator--finishing' : ''
      }`}
      role="progressbar"
      aria-label={
        showActivity
          ? 'Loading or syncing files and folders'
          : isSyncingImages
          ? 'Synchronizing GitLab images'
          : 'Synchronizing Org files'
      }
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={isDeterminate ? Math.round(progress * 100) : undefined}
      aria-valuetext={
        isDeterminate
          ? `${completed} of ${total} ${isSyncingImages ? 'GitLab images' : 'Org files'}`
          : undefined
      }
      data-testid={showActivity ? 'activity-progress' : 'global-sync-progress'}
    >
      <span className="sync-progress-indicator__bar" style={barStyle} />
    </div>
  );
};

export default SyncProgressIndicator;
