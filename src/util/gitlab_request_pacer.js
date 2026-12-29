import {
  DEFAULT_GITLAB_429_BACKOFF_MS,
  httpStatusCode,
  retryAfterDelayMs,
} from './rate_limit_retry';

export const DEFAULT_GITLAB_REQUESTS_PER_MINUTE = 90;
export const MIN_GITLAB_REQUESTS_PER_MINUTE = 1;
export const MAX_GITLAB_REQUESTS_PER_MINUTE = 2000;

export const normalizeGitLabRequestsPerMinute = (value) => {
  if (value == null || value === '') return DEFAULT_GITLAB_REQUESTS_PER_MINUTE;
  const requestsPerMinute = Number(value);
  if (!Number.isInteger(requestsPerMinute)) return DEFAULT_GITLAB_REQUESTS_PER_MINUTE;
  return Math.min(
    MAX_GITLAB_REQUESTS_PER_MINUTE,
    Math.max(MIN_GITLAB_REQUESTS_PER_MINUTE, requestsPerMinute)
  );
};

const abortError = () => {
  const error = new Error('The request was aborted.');
  error.name = 'AbortError';
  return error;
};

const wait = (milliseconds, signal) =>
  new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(abortError());
      return;
    }

    let timeout;
    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      clearTimeout(timeout);
      cleanup();
      reject(abortError());
    };

    timeout = setTimeout(() => {
      cleanup();
      resolve();
    }, milliseconds);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });

export const createGitLabRequestPacedFetch = (fetchImplementation, getRequestsPerMinute) => {
  let nextRequestAt = 0;
  let blockedUntil = 0;
  let scheduleTail = Promise.resolve();

  const waitForRequestSlot = async (signal) => {
    let waitTime;
    do {
      if (signal && signal.aborted) throw abortError();
      const waitUntil = Math.max(nextRequestAt, blockedUntil);
      waitTime = waitUntil - Date.now();
      if (waitTime > 0) await wait(waitTime, signal);
    } while (waitTime > 0);
  };

  const scheduleRequest = (signal) => {
    const scheduled = scheduleTail.then(async () => {
      const requestsPerMinute = normalizeGitLabRequestsPerMinute(getRequestsPerMinute());
      const minimumInterval = 60000 / requestsPerMinute;
      await waitForRequestSlot(signal);
      nextRequestAt = Date.now() + minimumInterval;
    });
    scheduleTail = scheduled.catch(() => {});
    return scheduled;
  };

  const recordRateLimit = (responseOrError) => {
    if (httpStatusCode(responseOrError) !== 429) return;
    // Retry-After may not be exposed by GitLab's CORS headers.
    const delayMs = retryAfterDelayMs(responseOrError) ?? DEFAULT_GITLAB_429_BACKOFF_MS;
    blockedUntil = Math.max(blockedUntil, Date.now() + delayMs);
  };

  return async (...args) => {
    const options = args[1];
    const signal = options && options.signal;
    do {
      await scheduleRequest(signal);
    } while (blockedUntil > Date.now());

    try {
      const response = await fetchImplementation(...args);
      recordRateLimit(response);
      return response;
    } catch (error) {
      recordRateLimit(error);
      throw error;
    }
  };
};
