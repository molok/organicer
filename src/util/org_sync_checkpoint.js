import { safeSetItem } from './local_storage';

const checkpointKey = (client) => {
  const namespace = client && (client.binaryCacheNamespace || client.type);
  return namespace ? `orgSyncCheckpoint:${encodeURIComponent(namespace)}` : null;
};

export const getOrgSyncCheckpoint = (client) => {
  const key = checkpointKey(client);
  if (!key) return null;
  try {
    const serialized = localStorage.getItem(key);
    return serialized ? JSON.parse(serialized) : null;
  } catch (_error) {
    return null;
  }
};

export const saveOrgSyncCheckpoint = (client, checkpoint) => {
  const key = checkpointKey(client);
  return key && safeSetItem(key, JSON.stringify(checkpoint));
};
