// Every date this module shows is day month year (the user's rule, 30/11/2026), made by core's
// shared formatter (coreApi.dates), handed in once by index.js. readableDates is not a core copy:
// it finds stored dates inside a text.

let core = null;

export function setCoreDates(dates) { core = dates; }

// "30/11/2026"; '' for no date.
export const formatDate = value => core.formatDate(value, '');

// "30/11/2026 14:05"; '' for no date.
export const formatDateTime = value => core.formatDateTime(value, '');

// "14:05:09" and "14:05"; '' for no time.
export const formatTime = value => core.formatTime(value, '');
export const formatTimeShort = value => core.formatTimeShort(value, '');

// Stored dates shown as they are (a tool's result, a record's data) made day month year. Only a date
// standing by itself: one inside a path or a file name is part of the name and stays.
const RAW_DATE = /(?<![\w/\\.-])\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\w/\\-])/g;
export function readableDates(text) {
  return String(text).replace(RAW_DATE, m => (m.length === 10 ? formatDate(`${m}T12:00:00`) : formatDateTime(m.replace(' ', 'T'))) || m);
}
