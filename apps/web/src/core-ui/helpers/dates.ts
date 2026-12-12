/**
 * Date formatting that follows the language of the app, not the browser's.
 *
 * `toLocaleDateString(undefined, ...)` and a hard-coded 'en-US' both ignore the
 * language the user picked in Preferences, which is how an app in Spanish ended
 * up showing "August 24, 2026" and "DEC 11, 2026". Every user-visible date goes
 * through here with `i18n.language`.
 *
 * Pure and free of React, so server code can use it too by passing a language.
 */

/** A language tag Intl understands; anything else falls back to English. */
function safeLocale(language: string | null | undefined): string {
  const tag = (language ?? '').trim();
  if (!tag) return 'en';
  try {
    return Intl.DateTimeFormat.supportedLocalesOf(tag).length > 0 ? tag : 'en';
  } catch {
    return 'en';
  }
}

/** The day, month and year, e.g. "11 dic 2026" / "Dec 11, 2026". */
export const DATE_SHORT: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' };
/** The month written out, e.g. "25 de agosto de 2026". */
export const DATE_LONG: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'long', day: 'numeric' };

/**
 * A moment in time shown in the user's own timezone, in the app language.
 * Returns '' when the input is empty and the input as given when it is not a date.
 */
export function formatDate(
  input: Date | string | number | null | undefined,
  language: string | null | undefined,
  options: Intl.DateTimeFormatOptions = DATE_SHORT,
): string {
  if (input === null || input === undefined || input === '') return '';
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return typeof input === 'string' ? input : '';
  return new Intl.DateTimeFormat(safeLocale(language), options).format(date);
}

const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/**
 * A calendar date (YYYY-MM-DD) with no timezone: the day written is the day
 * shown, wherever the reader is. `new Date('2026-08-25')` is midnight UTC, which
 * west of Greenwich is still the 24th; this reads the three numbers and formats
 * them in UTC so they cannot move.
 *
 * Anything that is not YYYY-MM-DD is returned unchanged.
 */
export function formatCalendarDate(
  iso: string,
  language: string | null | undefined,
  options: Intl.DateTimeFormatOptions = DATE_LONG,
): string {
  const match = CALENDAR_DATE.exec(iso.trim());
  if (!match) return iso;
  const [, y, m, d] = match;
  const date = new Date(Date.UTC(Number(y), Number(m) - 1, Number(d)));
  // Rolled over (2026-02-31): not a real day, show what was written.
  if (date.getUTCMonth() !== Number(m) - 1) return iso;
  return new Intl.DateTimeFormat(safeLocale(language), { ...options, timeZone: 'UTC' }).format(date);
}
