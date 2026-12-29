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
