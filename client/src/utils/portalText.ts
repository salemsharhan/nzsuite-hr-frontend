// Helpers for translating config-driven portal text (request titles, field labels, options).
// Config keeps English as the source text; each English string maps to a stable locale key
// under "portal.text.*" so Arabic can be provided in the locale files.

export const portalTextKey = (text: string): string =>
  'portal.text.' + text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

// Returns a translator for arbitrary English portal text. Falls back to the English text.
export const makeTx = (t: any) => (text: string): string =>
  String(t(portalTextKey(text), { defaultValue: text }));

const EN_MONTHS = [
  'january', 'february', 'march', 'april', 'may', 'june',
  'july', 'august', 'september', 'october', 'november', 'december'
];

// "December 2025" -> "ديسمبر 2025" (or "December 2025" in English).
// Leaves any value it cannot parse untouched.
export const formatMonthYear = (value: string, lang: string): string => {
  const match = /^\s*([A-Za-z]+)\s+(\d{4})\s*$/.exec(value || '');
  if (!match) return value;
  const monthIndex = EN_MONTHS.indexOf(match[1].toLowerCase());
  if (monthIndex === -1) return value;
  const date = new Date(Number(match[2]), monthIndex, 1);
  return date.toLocaleDateString(lang === 'ar' ? 'ar' : 'en-US', { month: 'long', year: 'numeric' });
};
