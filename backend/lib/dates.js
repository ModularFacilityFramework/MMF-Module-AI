// Dates written by the backend for people to read (notes, tool results, the
// model's date line) are day month year, in the facility's time zone (the
// user's rule, 30/11/2026): dd/MM/yyyy or dd/MM/yyyy HH:mm. ISO stays for
// storage and APIs only.
const TZ = 'Europe/London';

function parts(value, timeZone = TZ) {
  const d = value instanceof Date ? value : new Date(value);
  if (value === null || value === undefined || value === '' || Number.isNaN(d.getTime())) return null;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(d).map(x => [x.type, x.value]));
  return p;
}

// "30/11/2026"; '' for no date.
function formatDate(value, timeZone) {
  const p = parts(value, timeZone);
  return p ? `${p.day}/${p.month}/${p.year}` : '';
}

// "30/11/2026 14:05"; '' for no date.
function formatDateTime(value, timeZone) {
  const p = parts(value, timeZone);
  return p ? `${p.day}/${p.month}/${p.year} ${p.hour}:${p.minute}` : '';
}

module.exports = { TZ, formatDate, formatDateTime };
