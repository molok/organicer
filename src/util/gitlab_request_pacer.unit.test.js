import {
  createGitLabRequestPacedFetch,
  DEFAULT_GITLAB_REQUESTS_PER_MINUTE,
  normalizeGitLabRequestsPerMinute,
} from './gitlab_request_pacer';

describe('GitLab request pacer', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  test('normalizes the configured requests per minute', () => {
    expect(normalizeGitLabRequestsPerMinute(75)).toBe(75);
    expect(normalizeGitLabRequestsPerMinute(150)).toBe(150);
    expect(normalizeGitLabRequestsPerMinute(2500)).toBe(2000);
    expect(normalizeGitLabRequestsPerMinute(0)).toBe(1);
    expect(normalizeGitLabRequestsPerMinute('invalid')).toBe(DEFAULT_GITLAB_REQUESTS_PER_MINUTE);
  });

  test('spaces concurrent API requests at the configured rate', async () => {
    jest.useFakeTimers({ now: 0 });
    const fetchImplementation = jest.fn().mockResolvedValue({ ok: true });
    const pacedFetch = createGitLabRequestPacedFetch(fetchImplementation, () => 60);
    const firstRequest = pacedFetch('/first');
    const secondRequest = pacedFetch('/second');

    await jest.advanceTimersByTimeAsync(0);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(999);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await Promise.all([firstRequest, secondRequest]);

    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  test('pauses queued API requests for GitLab Retry-After after a 429', async () => {
    jest.useFakeTimers({ now: 0 });
    const fetchImplementation = jest
      .fn()
      .mockResolvedValueOnce({
        status: 429,
        headers: { get: (name) => (name.toLowerCase() === 'retry-after' ? '5' : null) },
      })
      .mockResolvedValue({ status: 200 });
    const pacedFetch = createGitLabRequestPacedFetch(fetchImplementation, () => 60);
    const limitedRequest = pacedFetch('/limited');
    const queuedRequest = pacedFetch('/queued');

    await jest.advanceTimersByTimeAsync(0);
    await expect(limitedRequest).resolves.toMatchObject({ status: 429 });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(4999);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(queuedRequest).resolves.toMatchObject({ status: 200 });
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  test('uses a shared fallback pause when Retry-After is not exposed', async () => {
    jest.useFakeTimers({ now: 0 });
    const fetchImplementation = jest
      .fn()
      .mockResolvedValueOnce({ status: 429, headers: { get: () => null } })
      .mockResolvedValue({ status: 200 });
    const pacedFetch = createGitLabRequestPacedFetch(fetchImplementation, () => 60);
    const limitedRequest = pacedFetch('/limited');
    const queuedRequest = pacedFetch('/queued');

    await jest.advanceTimersByTimeAsync(0);
    await limitedRequest;
    await jest.advanceTimersByTimeAsync(59999);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(queuedRequest).resolves.toMatchObject({ status: 200 });
    expect(fetchImplementation).toHaveBeenCalledTimes(2);
  });

  test('does not send a queued request after its signal is aborted', async () => {
    jest.useFakeTimers({ now: 0 });
    const fetchImplementation = jest.fn().mockResolvedValue({ ok: true });
    const pacedFetch = createGitLabRequestPacedFetch(fetchImplementation, () => 60);
    await pacedFetch('/first');
    const controller = new AbortController();
    const queuedRequest = pacedFetch('/cancelled', { signal: controller.signal });
    controller.abort();

    await expect(queuedRequest).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });
});
