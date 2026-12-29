import React from 'react';

import './stylesheet.css';

const SyncProgressIndicator = ({ status }) => {
  if (!status || status.get('status') !== 'running') {
    return null;
  }

  const completed = status.get('completed', 0);
  const total = status.get('total', 0);
  const isDeterminate = status.get('stage') === 'indexing' && total > 0;
  const progress = isDeterminate ? Math.min(1, completed / total) : 0;
  const barStyle = isDeterminate ? { transform: `scaleX(${progress})` } : undefined;

  return (
    <div
      className={`sync-progress-indicator${
        isDeterminate ? ' sync-progress-indicator--determinate' : ''
      }`}
      role="progressbar"
      aria-label="Synchronizing Org files"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={isDeterminate ? Math.round(progress * 100) : undefined}
      aria-valuetext={isDeterminate ? `${completed} of ${total} Org files` : undefined}
      data-testid="global-sync-progress"
    >
      <span className="sync-progress-indicator__bar" style={barStyle} />
    </div>
  );
};

export default SyncProgressIndicator;
