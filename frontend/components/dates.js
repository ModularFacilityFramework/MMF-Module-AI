// Every date this module shows is day month year (the user's rule, 30/11/2026), made by core's
// shared formatter (coreApi.dates, core >= 0.1.395), handed in once by index.js. Core has no
// time-only format, so formatTime stays here (asked of core). readableDates is not a core copy:
// it finds stored dates inside a text.

let core = null;

export function setCoreDates(dates) { core = dates; }

// "30/11/2026"; '' for no date.
export const formatDate = value => core.formatDate(value, '');

// "30/11/2026 14:05"; '' for no date.
export const formatDateTime = value => core.formatDateTime(value, '');

// "14:05", or "14:05:09" with seconds (24-hour clock); '' for no time.
export function formatTime(value, { seconds = false } = {}) {
  const d = value instanceof Date ? value : new Date(value);
  if (value === null || value === undefined || value === '' || Number.isNaN(d.getTime())) return '';
  const pad = n => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? `:${pad(d.getSeconds())}` : ''}`;
}

// Stored dates shown as they are (a tool's result, a record's data) made day month year. Only a date
// standing by itself: one inside a path or a file name is part of the name and stays.
const RAW_DATE = /(?<![\w/\\.-])\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\w/\\-])/g;
export function readableDates(text) {
  return String(text).replace(RAW_DATE, m => (m.length === 10 ? formatDate(`${m}T12:00:00`) : formatDateTime(m.replace(' ', 'T'))) || m);
}
