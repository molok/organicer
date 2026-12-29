import React, { useCallback, useEffect, useState } from 'react';

import { clearCachedBinaryFiles } from '../../util/binary_file_cache';
import { getBinaryCacheSummary } from '../../util/file_store';

const formatBytes = (bytes) => {
  if (!bytes) return '0 B';

  const units = ['B', 'KB', 'MB', 'GB'];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const amount = bytes / 1024 ** unit;
  return `${amount.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
};

export default () => {
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState(false);
  const [isClearing, setIsClearing] = useState(false);

  const loadRecords = useCallback(async () => {
    try {
      setSummary(await getBinaryCacheSummary());
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    loadRecords();
  }, [loadRecords]);

  const handleClearCache = async () => {
    if (
      !window.confirm(
        'Clear the binary cache? Cached images can be downloaded again. Org files and unsynced edits will not be deleted.'
      )
    ) {
      return;
    }

    setIsClearing(true);
    setError(false);
    try {
      await clearCachedBinaryFiles();
      setSummary({ count: 0, totalBytes: 0 });
      await loadRecords();
    } catch {
      setError(true);
    } finally {
      setIsClearing(false);
    }
  };

  const count = summary ? summary.count : 0;

  return (
    <div
      className="setting-container setting-container--vertical binary-cache-settings"
      data-testid="binary-cache-manager"
    >
      <div className="setting-label">
        Binary cache (images)
        <div className="setting-label__description">
          Separate from local Org file copies. Clearing this cache removes only cached images; they
          can be downloaded again when opened online. Unsynced Org edits are not affected.
        </div>
      </div>

      <div className="binary-cache-settings__controls">
        <div aria-live="polite" data-testid="binary-cache-summary">
          {summary
            ? `${count} cached ${count === 1 ? 'item' : 'items'} (${formatBytes(
                summary.totalBytes
              )})`
            : error
            ? 'Binary cache status unavailable.'
            : 'Loading binary cache...'}
        </div>
        <button
          className="btn"
          data-testid="binary-cache-clear"
          disabled={!summary || count === 0 || isClearing}
          onClick={handleClearCache}
        >
          {isClearing ? 'Clearing...' : 'Clear binary cache'}
        </button>
      </div>

      {error && (
        <div
          className="setting-label__description setting-label__description--warning"
          role="alert"
        >
          Could not update the binary cache. Try again.
          <button className="btn binary-cache-settings__retry" onClick={loadRecords}>
            Retry
          </button>
        </div>
      )}
    </div>
  );
};
