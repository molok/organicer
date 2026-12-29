import React, { useEffect, useState } from 'react';

import './stylesheet.css';

export default ({ message, messageType = 'info', messageId, onDismiss, isDirty = false }) => {
  const [toast, setToast] = useState(null);
  const [isVisible, setIsVisible] = useState(false);

  useEffect(() => {
    if (message) {
      setToast({ message, messageType });
      setIsVisible(true);
      return undefined;
    }

    setIsVisible(false);
    const timeout = setTimeout(() => setToast(null), 180);
    return () => clearTimeout(timeout);
  }, [message, messageType, messageId]);

  if (!toast) {
    return null;
  }

  return (
    <div
      className={`status-toast status-toast--${toast.messageType}${
        isVisible ? ' status-toast--visible' : ''
      }${isDirty ? ' status-toast--above-dirty' : ''}`}
      role={toast.messageType === 'error' ? 'alert' : 'status'}
      aria-live={toast.messageType === 'error' ? 'assertive' : 'polite'}
      aria-atomic="true"
      data-testid="app-toast"
    >
      <span className="status-toast__message">{toast.message}</span>
      <button
        type="button"
        className="status-toast__dismiss"
        aria-label="Dismiss message"
        onClick={() => onDismiss && onDismiss()}
      >
        <i className="fas fa-times" aria-hidden="true" />
      </button>
    </div>
  );
};
