const MAX_RETRY_AFTER_MS = 5 * 60 * 1000;
const MAX_RETRIES = 3;
const INITIAL_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8000;
export const DEFAULT_GITLAB_429_BACKOFF_MS = 60000;

const statusFromMessage = (error) => {
  const message = error && error.message;
  const match = typeof message === 'string' && message.match(/status(?: code)?\s*:?\s*(\d{3})/i);
  return match ? Number(match[1]) : null;
};

export const httpStatusCode = (error) => {
  const nestedError = error && error.error;
  const status =
    error?.status ??
    error?.statusCode ??
    error?.response?.status ??
    error?.response?.statusCode ??
    nestedError?.status ??
    nestedError?.statusCode ??
    nestedError?.response?.status;
  return Number.isFinite(Number(status)) ? Number(status) : statusFromMessage(error);
};

const readRetryAfterHeader = (headers) => {
  if (!headers) return null;
  if (typeof headers.get === 'function') {
    return headers.get('retry-after') || headers.get('Retry-After');
  }
  return headers['retry-after'] || headers['Retry-After'] || null;
};

export const retryAfterDelayMs = (error, now = Date.now()) => {
  const retryAfter =
    error?.retryAfter ??
    (error?.response?.headers?.['retry-after'] ||
      readRetryAfterHeader(error?.headers) ||
      readRetryAfterHeader(error?.response?.headers) ||
      readRetryAfterHeader(error?.error?.headers) ||
      readRetryAfterHeader(error?.error?.response?.headers));
  if (retryAfter == null || retryAfter === '') return null;

  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }

  const retryAt = Date.parse(retryAfter);
  return Number.isNaN(retryAt) ? null : Math.max(0, retryAt - now);
};

const waitForRetry = (delayMs, signal) =>
  new Promise((resolve) => {
    if (signal && signal.aborted) {
      resolve(false);
      return;
    }

    let timeout;
    const finish = (continueRetrying) => {
      clearTimeout(timeout);
      if (signal) signal.removeEventListener('abort', abort);
      resolve(continueRetrying);
    };
    const abort = () => finish(false);

    timeout = setTimeout(() => finish(true), delayMs);
    if (signal) signal.addEventListener('abort', abort, { once: true });
  });

export const createRateLimitGate = () => {
  let blockedUntil = 0;

  return {
    defer(delayMs) {
      blockedUntil = Math.max(blockedUntil, Date.now() + delayMs);
    },
    async wait(signal) {
      while (!(signal && signal.aborted)) {
        const remainingMs = blockedUntil - Date.now();
        if (remainingMs <= 0) return true;
        if (!(await waitForRetry(remainingMs, signal))) return false;
      }
      return false;
    },
  };
};

export const retryOnTooManyRequests = async (
  operation,
  {
    signal,
    rateLimitGate,
    onRetry,
    onRetryComplete,
    maxRetries = MAX_RETRIES,
    initialBackoffMs = INITIAL_BACKOFF_MS,
    maxBackoffMs = MAX_BACKOFF_MS,
  } = {}
) => {
  let retryCount = 0;
  let didRetry = false;

  try {
    while (!(signal && signal.aborted)) {
      if (rateLimitGate && !(await rateLimitGate.wait(signal))) return undefined;

      try {
        const result = await operation();
        return signal && signal.aborted ? undefined : result;
      } catch (error) {
        if (
          (signal && signal.aborted) ||
          httpStatusCode(error) !== 429 ||
          retryCount >= maxRetries
        ) {
          throw error;
        }

        const retryAfterMs = retryAfterDelayMs(error);
        if (retryAfterMs !== null && retryAfterMs > MAX_RETRY_AFTER_MS) {
          throw error;
        }

        const backoffMs =
          retryAfterMs ?? Math.min(initialBackoffMs * 2 ** retryCount, maxBackoffMs);
        retryCount += 1;
        if (!didRetry) {
          didRetry = true;
          if (onRetry) onRetry({ delayMs: backoffMs });
        }
        if (rateLimitGate) {
          rateLimitGate.defer(backoffMs);
        } else if (!(await waitForRetry(backoffMs, signal))) {
          return undefined;
        }
      }
    }

    return undefined;
  } finally {
    if (didRetry && onRetryComplete) onRetryComplete();
  }
};
