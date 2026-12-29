import { httpStatusCode, retryAfterDelayMs, retryOnTooManyRequests } from './rate_limit_retry';

describe('rate-limit retry', () => {
  test('recognizes 429 from backend response shapes and error messages', () => {
    expect(httpStatusCode({ response: { status: 429 } })).toBe(429);
    expect(httpStatusCode({ error: { status: 429 } })).toBe(429);
    expect(httpStatusCode(new Error('Unexpected response. Status code: 429'))).toBe(429);
    expect(httpStatusCode(new Error('Request failed with status code 429'))).toBe(429);
    expect(httpStatusCode({ status: 503 })).toBe(503);
  });

  test('parses Retry-After seconds and HTTP dates', () => {
    expect(retryAfterDelayMs({ headers: { 'retry-after': '2' } })).toBe(2000);
    expect(
      retryAfterDelayMs(
        { retryAfter: 'Wed, 21 Oct 2015 07:28:00 GMT' },
        Date.parse('2015-10-21T07:27:58Z')
      )
    ).toBe(2000);
  });

  test('retries 429 responses using Retry-After', async () => {
    const operation = jest
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('rate limited'), { status: 429, retryAfter: '0' })
      )
      .mockResolvedValue('ok');

    await expect(retryOnTooManyRequests(operation)).resolves.toBe('ok');
    expect(operation).toHaveBeenCalledTimes(2);
  });

  test('uses the configured fallback when Retry-After is not readable', async () => {
    const controller = new AbortController();
    const onRetry = jest.fn(() => controller.abort());
    const operation = jest.fn().mockRejectedValue({ status: 429 });

    await expect(
      retryOnTooManyRequests(operation, {
        signal: controller.signal,
        initialBackoffMs: 60000,
        maxBackoffMs: 60000,
        onRetry,
      })
    ).resolves.toBeUndefined();

    expect(onRetry).toHaveBeenCalledWith({ delayMs: 60000 });
    expect(operation).toHaveBeenCalledTimes(1);
  });

  test('retries only three times and does not retry other statuses', async () => {
    const limitedOperation = jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('rate limited'), { status: 429, retryAfter: '0' })
      );
    await expect(retryOnTooManyRequests(limitedOperation)).rejects.toMatchObject({ status: 429 });
    expect(limitedOperation).toHaveBeenCalledTimes(4);

    const unavailableOperation = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('unavailable'), { status: 503 }));
    await expect(retryOnTooManyRequests(unavailableOperation)).rejects.toMatchObject({
      status: 503,
    });
    expect(unavailableOperation).toHaveBeenCalledTimes(1);
  });

  test('cancels the backoff timer when the scan is cancelled', async () => {
    jest.useFakeTimers();
    const controller = new AbortController();
    const operation = jest
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('rate limited'), { status: 429, retryAfter: '30' })
      );

    const retryPromise = retryOnTooManyRequests(operation, { signal: controller.signal });
    await Promise.resolve();
    controller.abort();
    await expect(retryPromise).resolves.toBeUndefined();
    expect(operation).toHaveBeenCalledTimes(1);
    jest.useRealTimers();
  });
});
