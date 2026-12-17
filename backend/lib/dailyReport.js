// AI's part of core's daily report (coreApi.registerDailyReport, core >= 0.1.379).
// Counts only, from what the module already records (ai_usage, ai_model_switch_log) and the model's
// state now: never a question, an answer or who asked. The module keeps no history of the model's
// health, so "ran the whole day" is said only when the model server is still the one started before
// that day, no question found it unavailable and it was not changed.
const status = require('./status');
const bench = require('./benchmark');
const dates = require('./dates');

const GRAPH_DAYS = 14;
const STATE_WAIT_MS = 6000; // core waits 60 s; the report should take a few seconds
const LINK = { label: 'Open AI', path: '/dashboard?tab=ai' };

const dmy = day => day.split('-').reverse().join('/'); // 'YYYY-MM-DD' -> 'DD/MM/YYYY'
const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const unix = d => Math.floor(d.getTime() / 1000);

// The day `back` days before 'YYYY-MM-DD', as 'YYYY-MM-DD'.
function dayBefore(day, back) {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

async function modelState(coreApi) {
  let timer;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve(null), STATE_WAIT_MS); });
  try {
    return await Promise.race([status.overview(coreApi).catch(() => null), late]);
  } finally {
    clearTimeout(timer);
  }
}

// Sentence about the model and the day. o: the state now; started: when the model server started (ms).
function modelPart({ o, noModel, switches, from, to, day }) {
  const on = dmy(day);
  if (noModel) return `The AI model was not available for ${n(noModel, 'question', 'questions')} on ${on}`;
  if (switches) return `The AI model was changed ${switches === 1 ? 'once' : `${switches} times`} on ${on}`;
  // "Today so far" (run by hand): the day has not ended yet.
  const [year, month, date] = dates.today();
  const unfinished = day === [year, month, date].map(x => String(x).padStart(2, '0')).join('-');
  const started = o && o.state === 'ready' && o.vllm && o.vllm.metrics ? o.vllm.metrics.startedAt : null;
  if (started && started <= from.getTime()) return unfinished ? `The AI model has run all of ${on} so far` : `The AI model ran the whole of ${on}`;
  if (started && started < to.getTime()) return `The AI model was restarted on ${dates.formatDateTime(started)}`;
  if (started) return `The AI model was last started on ${dates.formatDateTime(started)}, so the whole of ${on} cannot be confirmed`;
  return unfinished ? `Whether the AI model has run all of ${on} so far is not known` : `Whether the AI model ran the whole of ${on} is not known`;
}

async function build(coreApi, { day, from, to }) {
  const o = await modelState(coreApi);
  if (o && o.state === 'unconfigured') return null;
  const pool = coreApi.pool;
  const rows = await pool.query(
    `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS d, COUNT(*) AS questions,
            SUM(status = 'error') AS errors, SUM(status = 'error' AND keyword IS NULL) AS no_model
       FROM ai_usage WHERE created_at >= FROM_UNIXTIME(?) AND created_at < FROM_UNIXTIME(?)
      GROUP BY DATE_FORMAT(created_at, '%Y-%m-%d')`, [unix(from) - (GRAPH_DAYS - 1) * 86400, unix(to)]);
  const byDay = new Map(rows.map(r => [r.d, r]));
  const today = byDay.get(day) || {};
  const questions = Number(today.questions || 0);
  const errors = Number(today.errors || 0);
  const noModel = Number(today.no_model || 0);
  const [sw] = await pool.query(
    `SELECT COUNT(*) AS changes, SUM(status = 'failed') AS failed
       FROM ai_model_switch_log WHERE started_at >= FROM_UNIXTIME(?) AND started_at < FROM_UNIXTIME(?)`, [unix(from), unix(to)]);
  const failed = Number((sw && sw.failed) || 0);
  const switches = Number((sw && sw.changes) || 0) - failed;

  const needs = [];
  const item = text => needs.push({ text, link: LINK });
  const down = Boolean(o && o.state === 'down' && !bench.isRunning());
  if (down) item('The AI model is not answering now.');
  if (!o) item("The AI model's state could not be read.");
  if (errors) item(`${n(errors, 'answer', 'answers')} ended with an error on ${dmy(day)}.`);
  if (failed) item(`${n(failed, 'change', 'changes')} of the AI model failed on ${dmy(day)}.`);

  const asked = questions ? `${n(questions, 'question', 'questions')} asked` : 'no questions asked';
  const labels = Array.from({ length: GRAPH_DAYS }, (_, i) => dayBefore(day, GRAPH_DAYS - 1 - i));
  return {
    light: down ? 'problem' : needs.length ? 'watch' : 'ok',
    sentence: `${modelPart({ o, noModel, switches, from, to, day })}; ${asked}.${down ? ' It is not answering now.' : ''}`.slice(0, 300),
    needs,
    figures: [{ label: 'Questions', value: String(questions) }, { label: 'Errors', value: String(errors) }],
    links: [LINK],
    graph: {
      type: 'bars', title: 'Questions to the AI per day', labels,
      series: [{ name: 'Questions', values: labels.map(d => Number((byDay.get(d) || {}).questions || 0)), bad: false }]
    }
  };
}

// Does nothing on a core without the daily report.
function register(coreApi, moduleApi) {
  if (typeof coreApi.registerDailyReport !== 'function') return false;
  try {
    coreApi.registerDailyReport(when => build(moduleApi, when), { area: 'computing' });
    return true;
  } catch (err) {
    console.error(`[ai] daily report not registered: ${err.code || err.message}`);
    return false;
  }
}

module.exports = { build, register };
