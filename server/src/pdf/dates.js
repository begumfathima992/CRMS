// UK date parsing for values typed into PDF form fields.
// Accepts DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY, D/M/YY, "3 March 2026", "3 Mar 26" and ISO YYYY-MM-DD.
// Always day-first: 04/05/2026 is 4 May 2026. Returns an ISO date string (YYYY-MM-DD) or null.

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

const NUMERIC = /^(\d{1,2})\s*[/.-]\s*(\d{1,2})\s*[/.-]\s*(\d{2}|\d{4})$/;
const ISO = /^(\d{4})-(\d{1,2})-(\d{1,2})$/;
const WORDY = /^(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?,?\s+(\d{2}|\d{4})$/i;

function expandYear(text, { past }) {
  if (text.length === 4) return Number(text);
  const yy = Number(text);
  const now = new Date().getFullYear();
  let year = 2000 + yy;
  // A two-digit date of birth can't be in the future; other dates are allowed up to 20 years ahead.
  if (past ? year > now : year > now + 20) year -= 100;
  return year;
}

function toIso(year, month, day) {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * @param {string} raw text from the form
 * @param {{ past?: boolean }} options past: true for dates of birth (two-digit years never resolve to the future)
 * @returns {string|null} ISO date, or null when the text is not a readable date
 */
export function parseUkDate(raw, { past = false } = {}) {
  const text = String(raw ?? '').trim();
  if (!text) return null;
  let match = text.match(NUMERIC);
  if (match) {
    const iso = toIso(expandYear(match[3], { past }), Number(match[2]), Number(match[1]));
    if (iso && past && iso > new Date().toISOString().slice(0, 10)) return null;
    return iso;
  }
  match = text.match(ISO);
  if (match) return toIso(Number(match[1]), Number(match[2]), Number(match[3]));
  match = text.match(WORDY);
  if (match) {
    const month = MONTHS.indexOf(match[2].slice(0, 3).toLowerCase()) + 1;
    if (month === 0) return null;
    return toIso(expandYear(match[3], { past }), month, Number(match[1]));
  }
  return null;
}

const EMBEDDED = /(\d{1,2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*(?:\d{4}|\d{2})(?!\d)|\d{4}-\d{1,2}-\d{1,2}|\d{1,2}(?:st|nd|rd|th)?\s+[a-z]{3,9}\.?,?\s+(?:\d{4}|\d{2})(?!\d))/i;

/**
 * Finds a date inside longer text, such as "12/03/2026 v2" or "Duty lead, 5/3/26 14:00".
 * @returns {{ iso: string|null, match: string|null, rest: string }}
 */
export function findUkDate(raw) {
  const text = String(raw ?? '').trim();
  const found = text.match(EMBEDDED);
  if (!found) return { iso: null, match: null, rest: text };
  const iso = parseUkDate(found[1]);
  const rest = text.replace(found[1], ' ').replace(/\s*[,;–—-]?\s+/g, ' ').replace(/^[\s,;:–—-]+|[\s,;:–—-]+$/g, '').trim();
  return { iso, match: found[1], rest };
}

/** True when text looks like an attempt at a date (digits with separators), as opposed to an age band. */
export function looksLikeDate(raw) {
  return /\d\s*[/.]\s*\d|\d{1,2}-\d{1,2}-\d{2}/.test(String(raw ?? ''));
}
