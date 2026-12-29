export const normalizeGlobalSearchRoot = (rootPath, clientType) => {
  const input = String(rootPath || '')
    .trim()
    .replace(/\\/g, '/');
  const segments = input.split('/').filter(Boolean);
  if (segments.some((segment) => segment === '.' || segment === '..')) {
    throw new Error('Choose a folder path without "." or ".." segments.');
  }
  if (!segments.length) return clientType === 'Dropbox' ? '' : '/';
  return `/${segments.join('/')}`;
};

export const isPathWithinGlobalSearchRoot = (path, rootPath) => {
  const root = String(rootPath || '').replace(/\/+$/, '');
  if (!root || root === '/') return true;
  const normalizedPath = String(path || '').replace(/\/+$/, '');
  return normalizedPath === root || normalizedPath.startsWith(`${root}/`);
};
