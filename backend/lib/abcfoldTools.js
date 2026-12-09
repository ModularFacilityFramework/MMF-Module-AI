// Read-only ABCFold tools for the AI, through the abcfold module's own routes (abcfold 0.1.144,
// b4a402b; built by mff-abcfold for this, asked for by the user 09/12/2026): the asking person's
// own jobs, and the diagnosis of one of them (settings, state, Slurm's view, the end of the logs;
// no server paths, no script). Called as the asking user, never as anyone else.
//
// Only the person's OWN jobs, at every level (the user's rule for this tool, 09/12/2026): the
// abcfold module would also let administrators and developers read anyone's job, but this tool
// first checks that the job is in the person's own list. Nothing is cached or changed.
const MAX_JOBS = 30;
const LIST_FIELDS = ['id', 'job_number', 'name', 'status', 'slurm_job_id', 'failure_reason', 'exit_code', 'queued_at', 'created_at'];

const compact = v => JSON.stringify(v, (k, x) => (x === null || x === '' ? undefined : x));

function why(r) {
  if (r.notInstalled) return 'ABCFold is not installed on this MFF';
  if (r.refused || r.status === 0) return 'the ABCFold module cannot be reached from the AI module here';
  if (r.status === 403) return 'you have no access to ABCFold';
  if (r.status === 404) return 'there is no such ABCFold job of yours';
  return `the ABCFold module answered ${r.status}`;
}

async function get(ctx, pathname) {
  if (!ctx.coreApi || typeof ctx.coreApi.callModuleAsUser !== 'function') throw new Error('the ABCFold module cannot be reached from the AI module here');
  const r = await ctx.coreApi.callModuleAsUser(ctx.userId, 'abcfold', 'GET', pathname, { timeoutMs: 20000 });
  if (!r || !r.ok) throw new Error(why(r || {}));
  return r.data;
}

// The person's own jobs, newest first, as the abcfold module lists them.
async function ownJobs(ctx) {
  const data = await get(ctx, '/jobs');
  const rows = Array.isArray(data) ? data : (data && Array.isArray(data.jobs) ? data.jobs : []);
  return rows;
}

// ABCFold and Slurm states of a job that ended badly.
const BAD = /FAIL|TIMEOUT|OUT_OF_MEMORY|PREEMPT|ERROR/i;

// A job named by the person: "last failed" (the newest that ended badly), "last" / "latest", the number shown in ABCFold ("J12" or "12"), the
// internal id, or the job's name.
function pick(rows, ref) {
  const r = String(ref || '').trim();
  if (!rows.length) return null;
  if (/^(last|latest|newest|most recent) (failed|failure|error)$/i.test(r)) return rows.find(j => BAD.test(String(j.status || ''))) || null;
  if (!r || /^(last|latest|newest|most recent)$/i.test(r)) return rows[0];
  const num = /^j?(\d{1,9})$/i.exec(r);
  if (num) {
    const byNumber = rows.find(j => String(j.job_number ?? '').replace(/^j/i, '') === num[1]);
    if (byNumber) return byNumber;
    const byId = rows.find(j => String(j.id) === num[1]);
    if (byId) return byId;
  }
  return rows.find(j => String(j.name || '').toLowerCase() === r.toLowerCase()) || null;
}

const TOOLS = [
  {
    key: 'abcfold_jobs',
    name: 'ABCFold: my jobs',
    what: 'Lets the AI list your own ABCFold jobs (number, name, status, failure reason, exit code, dates), newest first, so it can tell which one you mean.',
    example: 'Which of my ABCFold jobs failed?',
    sees: 'Your own ABCFold jobs only.',
    risk: 'reads your MFF data',
    status: 'done',
    definition: {
      name: 'abcfold_jobs',
      description: 'Only for questions about ABCFold (structure prediction) jobs: the asking user\'s own ABCFold jobs, newest first: id, job_number (as shown in ABCFold, e.g. J12), name, status, slurm_job_id, failure_reason, exit_code, queued_at, created_at.',
      parameters: { type: 'object', properties: {} }
    },
    run: async (args, ctx) => {
      const rows = await ownJobs(ctx);
      const shown = rows.slice(0, MAX_JOBS).map(j => Object.fromEntries(LIST_FIELDS.filter(k => k in j).map(k => [k, j[k]])));
      if (!shown.length) return 'You have no ABCFold jobs.';
      return `${compact({ yourJobs: shown, count: rows.length })}${rows.length > shown.length ? `\n(${rows.length - shown.length} older jobs not shown)` : ''}`;
    }
  },
  {
    key: 'abcfold_job_diagnosis',
    name: 'ABCFold: why a job failed',
    what: 'Lets the AI read what happened to one of your own ABCFold jobs: its settings, its state in ABCFold and in Slurm, the exit code and the last lines of its logs, to explain an error and what to do.',
    example: 'Why did my last ABCFold job fail?',
    sees: 'One of your own ABCFold jobs: settings, state and the end of its logs (no server paths).',
    risk: 'reads your MFF data',
    status: 'done',
    definition: {
      name: 'abcfold_job_diagnosis',
      description: 'Only for ABCFold jobs: what happened to one of the asking user\'s own ABCFold jobs: job (status, stage, exit code, failure reason), slurm (state, reason, exit code, times), settings (models, sequences, MSA search, ...), requested resources, the command, and the last 40 lines of its stderr and stdout logs.',
      parameters: {
        type: 'object',
        properties: { job: { type: 'string', description: 'The job: "last failed" for the newest one that failed, "last" for the newest, its number as shown in ABCFold (e.g. J12), or its name' } },
        required: ['job']
      }
    },
    run: async (args, ctx) => {
      const rows = await ownJobs(ctx);
      if (!rows.length) return 'You have no ABCFold jobs.';
      const job = pick(rows, args.job);
      if (!job) {
        const list = rows.slice(0, 10).map(j => `${j.job_number || j.id} ${j.name || ''} (${j.status || '?'})`).join('; ');
        throw new Error(`none of your ABCFold jobs is "${String(args.job || '').slice(0, 60)}"${/fail/i.test(String(args.job)) ? ' (none of them failed)' : ''}. Your newest jobs: ${list}`);
      }
      const d = await get(ctx, `/jobs/${encodeURIComponent(job.id)}/diagnosis`);
      return `${compact(d)}\nThe logs are the last ${(d && d.logs && d.logs.lines) || 40} lines of each. Exit codes here are usually only "1" or empty: the last ERROR or Traceback line tells the kinds of failure apart.`;
    }
  }
];

module.exports = { TOOLS, pick };
