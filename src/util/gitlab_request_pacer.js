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
  let scheduleTail = Promise.resolve();

  const scheduleRequest = (signal) => {
    const scheduled = scheduleTail.then(async () => {
      if (signal && signal.aborted) throw abortError();

      const requestsPerMinute = normalizeGitLabRequestsPerMinute(getRequestsPerMinute());
      const minimumInterval = 60000 / requestsPerMinute;
      const waitTime = Math.max(0, nextRequestAt - Date.now());
      if (waitTime > 0) await wait(waitTime, signal);
      if (signal && signal.aborted) throw abortError();

      nextRequestAt = Date.now() + minimumInterval;
    });
    scheduleTail = scheduled.catch(() => {});
    return scheduled;
  };

  return async (...args) => {
    const options = args[1];
    await scheduleRequest(options && options.signal);
    return fetchImplementation(...args);
  };
};
