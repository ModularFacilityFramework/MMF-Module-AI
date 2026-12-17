// Every date this module shows is day month year (the user's rule, 30/11/2026):
// dd/MM/yyyy, or dd/MM/yyyy HH:mm with a time, in the viewer's own clock.
// Never the browser's locale default. Storage and APIs keep ISO; only the
// text on screen goes through these. Dates go through core's shared formatter
// (coreApi.dates, core >= 0.1.247), set once by index.js; on an older core the
// same formats are made here. Core has no time-only format, so formatTime
// stays here.

const pad = n => String(n).padStart(2, '0');
let core = null;

// Called once from register(coreApi); ignored when core has no shared formatter.
export function setCoreDates(dates) {
  core = dates && typeof dates.formatDate === 'function' && typeof dates.formatDateTime === 'function' ? dates : null;
}

// A Date, a timestamp, ISO text, or a plain "YYYY-MM-DD" day (read as that
// calendar day, not as midnight UTC). Anything else gives null.
function toDate(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'string') {
    const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (day) return new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]));
  }
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

// "30/11/2026"; '' for no date.
export function formatDate(value) {
  if (core) return core.formatDate(value, '');
  const d = toDate(value);
  return d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}` : '';
}

// "14:05", or "14:05:09" with seconds (24-hour clock).
export function formatTime(value, { seconds = false } = {}) {
  const d = toDate(value);
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? `:${pad(d.getSeconds())}` : ''}` : '';
}

// "30/11/2026 14:05" ("14:05:09" with seconds: true); '' for no date.
export function formatDateTime(value, options) {
  const d = toDate(value);
  if (core && !(options && options.seconds)) return core.formatDateTime(value, '');
  return d ? `${formatDate(d)} ${formatTime(d, options)}` : '';
}

// Stored dates shown as they are (a tool's result, a record's data) made day month year. Only a date
// standing by itself: one inside a path or a file name is part of the name and stays.
const RAW_DATE = /(?<![\w/\\.-])\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?(?![\w/\\-])/g;
export function readableDates(text) {
  return String(text).replace(RAW_DATE, m => (m.length === 10 ? formatDate(`${m}T12:00:00`) : formatDateTime(m.replace(' ', 'T'))) || m);
}
