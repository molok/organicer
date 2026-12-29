import { isPathWithinGlobalSearchRoot, normalizeGlobalSearchRoot } from './global_search_scope';

describe('global search scope', () => {
  test('normalizes a relative folder path for each backend', () => {
    expect(normalizeGlobalSearchRoot('personal', 'GitLab')).toBe('/personal');
    expect(normalizeGlobalSearchRoot('/personal/', 'WebDAV')).toBe('/personal');
    expect(normalizeGlobalSearchRoot('', 'GitLab')).toBe('/');
    expect(normalizeGlobalSearchRoot('', 'Dropbox')).toBe('');
  });

  test('rejects path segments that could escape the selected folder', () => {
    expect(() => normalizeGlobalSearchRoot('../private', 'GitLab')).toThrow(
      'Choose a folder path without "." or ".." segments.'
    );
  });

  test('matches descendants without including similarly named sibling folders', () => {
    expect(isPathWithinGlobalSearchRoot('/personal/notes.org', '/personal')).toBe(true);
    expect(isPathWithinGlobalSearchRoot('/personal', '/personal')).toBe(true);
    expect(isPathWithinGlobalSearchRoot('/personal-old/notes.org', '/personal')).toBe(false);
    expect(isPathWithinGlobalSearchRoot('/anywhere.org', '/')).toBe(true);
  });
});
