// CR IDs look like CR-2026-011: "CR", a four-digit year, and 3 or more digits.

export const CR_ID_PATTERN = /^CR-\d{4}-\d{3,}$/;
export const CR_ID_FORMAT_MESSAGE = 'Use the format CR-2026-011';

/** "  cr-2026-011 " → "CR-2026-011". Removes all spaces and upper-cases. */
export function cleanCrId(value) {
  return String(value ?? '').replace(/\s+/g, '').toUpperCase();
}

export function isValidCrId(value) {
  return CR_ID_PATTERN.test(value);
}
