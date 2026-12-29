import {
  DEFAULT_ORG_FONT_SIZE,
  MAX_ORG_FONT_SIZE,
  MIN_ORG_FONT_SIZE,
  normalizeOrgFontSize,
} from './org_font_size';

describe('normalizeOrgFontSize', () => {
  test('defaults to 15 px and migrates the saved preset values', () => {
    expect(normalizeOrgFontSize(null)).toBe(15);
    expect(normalizeOrgFontSize('Regular')).toBe(15);
    expect(normalizeOrgFontSize('Large')).toBe(20);
  });

  test('accepts numeric preferences and rounds to whole pixels', () => {
    expect(normalizeOrgFontSize(18)).toBe(18);
    expect(normalizeOrgFontSize('24')).toBe(24);
    expect(normalizeOrgFontSize(18.6)).toBe(19);
  });

  test('clamps saved values to the supported range and defaults invalid values', () => {
    expect(normalizeOrgFontSize(2)).toBe(MIN_ORG_FONT_SIZE);
    expect(normalizeOrgFontSize(80)).toBe(MAX_ORG_FONT_SIZE);
    expect(normalizeOrgFontSize('invalid')).toBe(DEFAULT_ORG_FONT_SIZE);
  });
});
