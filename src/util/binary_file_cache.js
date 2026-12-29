import {
  clearBinaryCacheStore,
  deleteBinaryCacheRecord,
  getBinaryCacheRecord,
  putBinaryCacheRecord,
} from './file_store';

const inFlightRequests = new Map();
const cacheKeyGenerations = new Map();
let cacheGeneration = 0;

const getErrorStatus = (error) =>
  error && (error.status || (error.response && error.response.status));

const isNetworkUnavailable = (error) => {
  if (!error) {
    return false;
  }
  if (getErrorStatus(error)) {
    return false;
  }
  return (
    error instanceof TypeError ||
    error.message === 'Network Error' ||
    ['ERR_NETWORK', 'ECONNABORTED', 'ETIMEDOUT'].includes(error.code)
  );
};

const shouldInvalidateCache = (error) => !error || [401, 403, 404].includes(getErrorStatus(error));

export const getCachedBinaryFile = async (cacheKey, { fetchFile, fetchMetadata }) => {
  let cachedRecord;
  try {
    cachedRecord = await getBinaryCacheRecord(cacheKey);
  } catch (error) {
    console.warn('Could not read the binary file cache', error);
  }

  const cachedBlob = cachedRecord && cachedRecord.blob;
  let request = inFlightRequests.get(cacheKey);
  if (!request) {
    const requestCacheGeneration = cacheGeneration;
    const requestKeyGeneration = cacheKeyGenerations.get(cacheKey) || 0;
    request = Promise.resolve()
      .then(async () => {
        const validator = fetchMetadata ? await fetchMetadata() : null;
        if (cachedBlob && validator && validator === cachedRecord.validator) {
          return cachedBlob;
        }

        const blob = await fetchFile();
        if (
          requestCacheGeneration === cacheGeneration &&
          requestKeyGeneration === (cacheKeyGenerations.get(cacheKey) || 0)
        ) {
          try {
            await putBinaryCacheRecord({ cacheKey, blob, validator });
          } catch (error) {
            console.warn('Could not save the binary file to IndexedDB', error);
          }
        }
        return blob;
      })
      .finally(() => {
        if (inFlightRequests.get(cacheKey) === request) {
          inFlightRequests.delete(cacheKey);
        }
      });
    inFlightRequests.set(cacheKey, request);
  }

  try {
    return await request;
  } catch (error) {
    if (cachedBlob) {
      if (isNetworkUnavailable(error)) {
        return cachedBlob;
      }
      if (shouldInvalidateCache(error)) {
        await invalidateCachedBinaryFile(cacheKey);
      }
    }
    throw error;
  }
};

export const invalidateCachedBinaryFile = async (cacheKey) => {
  cacheKeyGenerations.set(cacheKey, (cacheKeyGenerations.get(cacheKey) || 0) + 1);
  inFlightRequests.delete(cacheKey);
  try {
    await deleteBinaryCacheRecord(cacheKey);
  } catch (error) {
    console.warn('Could not invalidate the binary file cache', error);
  }
};

export const clearInFlightBinaryFileRequests = () => {
  cacheGeneration += 1;
  cacheKeyGenerations.clear();
  inFlightRequests.clear();
};

export const clearCachedBinaryFiles = async () => {
  clearInFlightBinaryFileRequests();
  await clearBinaryCacheStore();
};
