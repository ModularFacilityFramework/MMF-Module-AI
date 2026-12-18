// Dates written by the backend for people to read are day month year, made by core's shared
// formatter (coreApi.dates, core >= 0.1.395), handed in once by index.js. Core has no "today in the
// facility's time zone" as numbers, so today() stays here for date arithmetic.
const TZ = 'Europe/London';
let core = null;

function setCoreDates(dates) { core = dates; }

// "30/11/2026"; '' for no date.
const formatDate = value => core.formatDate(value, '');

// "30/11/2026 14:05"; '' for no date.
const formatDateTime = value => core.formatDateTime(value, '');

// Today in the facility's time zone as [year, month, day], for date arithmetic.
function today(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(now).map(x => [x.type, x.value]));
  return [Number(p.year), Number(p.month), Number(p.day)];
}

module.exports = { setCoreDates, formatDate, formatDateTime, today };
