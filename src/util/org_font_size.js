export const DEFAULT_ORG_FONT_SIZE = 15;
export const MIN_ORG_FONT_SIZE = 12;
export const MAX_ORG_FONT_SIZE = 32;

export const normalizeOrgFontSize = (value) => {
  if (value === 'Regular' || value == null || value === '') return DEFAULT_ORG_FONT_SIZE;
  if (value === 'Large') return 20;

  const parsedValue = Number(value);
  if (!Number.isFinite(parsedValue)) return DEFAULT_ORG_FONT_SIZE;

  return Math.max(MIN_ORG_FONT_SIZE, Math.min(MAX_ORG_FONT_SIZE, Math.round(parsedValue)));
};
