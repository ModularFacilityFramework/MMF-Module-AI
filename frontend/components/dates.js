// Every date this module shows is day month year (the user's rule, 30/11/2026):
// dd/MM/yyyy, or dd/MM/yyyy HH:mm with a time, in the viewer's own clock.
// Never the browser's locale default. Storage and APIs keep ISO; only the
// text on screen goes through these. Local until core ships its shared
// formatter; then these become thin wrappers around it.

const pad = n => String(n).padStart(2, '0');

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
  const d = toDate(value);
  return d ? `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}` : '';
}

// "14:05", or "14:05:09" with seconds (24-hour clock).
export function formatTime(value, { seconds = false } = {}) {
  const d = toDate(value);
  return d ? `${pad(d.getHours())}:${pad(d.getMinutes())}${seconds ? `:${pad(d.getSeconds())}` : ''}` : '';
}

// "30/11/2026 14:05"; '' for no date.
export function formatDateTime(value, options) {
  const d = toDate(value);
  return d ? `${formatDate(d)} ${formatTime(d, options)}` : '';
}
