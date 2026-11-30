// Dates written by the backend for people to read (notes, tool results, the
// model's date line) are day month year (the user's rule, 30/11/2026):
// dd/MM/yyyy or dd/MM/yyyy HH:mm. They go through core's shared formatter
// (coreApi.dates, core >= 0.1.247), set once by index.js; on an older core the
// same formats are made here, in the facility's time zone. ISO stays for
// storage and APIs only.
const TZ = 'Europe/London';
let core = null;

// Called once from register(coreApi); ignored when core has no shared formatter.
function setCoreDates(dates) {
  core = dates && typeof dates.formatDate === 'function' && typeof dates.formatDateTime === 'function' ? dates : null;
}

// Day, month, year, hour and minute of a moment in the facility's time zone.
function parts(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (value === null || value === undefined || value === '' || Number.isNaN(d.getTime())) return null;
  return Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(d).map(x => [x.type, x.value]));
}

// "30/11/2026"; '' for no date.
function formatDate(value) {
  if (core) return core.formatDate(value, '');
  const p = parts(value);
  return p ? `${p.day}/${p.month}/${p.year}` : '';
}

// "30/11/2026 14:05"; '' for no date.
function formatDateTime(value) {
  if (core) return core.formatDateTime(value, '');
  const p = parts(value);
  return p ? `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}` : '';
}

// Today in the facility's time zone as [year, month, day], for date arithmetic.
function today(now = new Date()) {
  const p = parts(now);
  return [Number(p.year), Number(p.month), Number(p.day)];
}

module.exports = { TZ, setCoreDates, formatDate, formatDateTime, today };
