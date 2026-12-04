// cryoSPARC through module `cryoem`: the person's cryoSPARC projects,
// workspaces and jobs, their raw data datasets, and the standard export
// (Import Movies, Patch Motion Correction, Patch CTF, Curate Exposures with a
// CTF-fit cut-off, Micrograph Denoiser) made by cryoem's own export, the same
// one its Export button makes. Every call goes through core as the asking person
// (callModuleAsUser): cryoem applies that person's own rights.
//
// Queueing is two steps, and the second is checked here, not left to the model:
// 1. cryosparc_export_plan asks cryoem to check the export and keep it as a plan
//    (nothing is made). The AI shows the plan and asks with ask_user, with the
//    choice "Yes, queue it".
// 2. cryosparc_export_start starts that plan only if the person's latest message
//    in this chat is exactly that choice, sent after the plan was made, in the
//    same chat, within 15 minutes, and the plan was not used yet.
const CONFIRM = 'Yes, queue it';
const PLAN_MS = 15 * 60 * 1000;
const UID_RE = /^P\d{1,6}$/i;
// cryoSPARC's web pages: the site's address comes from MODULE_AI_CRYOSPARC_URL (no address, no links).
// Every page address ends in "*".
const page = (ctx, path) => (ctx && ctx.cfg && ctx.cfg.cryosparcUrl ? `${ctx.cfg.cryosparcUrl}${path}` : '');
const WUID_RE = /^W\d{1,6}$/i;
const plans = new Map(); // planId -> { userId, chatId, at, summary, used }

async function call(ctx, method, path, opts = {}) {
  if (!ctx.coreApi || typeof ctx.coreApi.callModuleAsUser !== 'function') throw new Error('the CryoEM module cannot be reached from the AI module here');
  const r = await ctx.coreApi.callModuleAsUser(ctx.userId, 'cryoem', method, path, { timeoutMs: 60000, ...opts });
  if (r.ok) return r.data;
  if (r.refused) throw new Error(`MFF did not let the AI reach the CryoEM module (${r.reason})`);
  if (r.status === 404 && (!r.data || !r.data.error)) throw new Error('the CryoEM module does not have this yet (a newer CryoEM module is needed)');
  const why = (r.data && (r.data.error || r.data.message)) || r.error || `the CryoEM module answered ${r.status}`;
  const problems = r.data && Array.isArray(r.data.problems) && r.data.problems.length ? ` Problems: ${r.data.problems.join('; ')}` : '';
  throw new Error(`${why}${problems}`);
}

const line = (...parts) => parts.filter(x => x !== undefined && x !== null && x !== '').join(' · ');
const placeOf = p => (typeof p === 'string' ? p : p && (p.path || p.folder || p.dir)) || null;
const placeText = p => (typeof p === 'string' ? p : line(placeOf(p), p && (p.groupName || p.group) && `group ${p.groupName || p.group}`));
const list = (rows, fmt, max = 60) => (rows.length ? rows.slice(0, max).map(fmt).join('\n') + (rows.length > max ? `\n… and ${rows.length - max} more` : '') : '(none)');

const VALUE_LABEL = { psize_A: 'pixel size (Å)', accel_kv: 'voltage (kV)', cs_mm: 'Cs (mm)', total_dose_e_per_A2: 'total dose (e/Å²)', compute_num_gpus: 'GPUs', amp_contrast: 'amplitude contrast', auto_threshold_ctf_fit_to_A: 'CTF fit cut-off (Å, kept range)' };
// "auto_threshold_ctf_fit_to_A": "0,7" is cryoSPARC's kept range: the cut-off is its upper end.
const valueText = (k, v) => (k === 'auto_threshold_ctf_fit_to_A' ? `CTF fit cut-off ${String(v).split(',').pop()} Å (worse micrographs are left out; finishes by itself)` : `${VALUE_LABEL[k] || k} ${v}`);
function summaryText(s) {
  if (!s || typeof s !== 'object') return JSON.stringify(s || {}).slice(0, 3000);
  if (s.dataset && s.movies && Array.isArray(s.jobs)) { // cryoem 0.1.85's plan summary
    const p = s.project || {};
    return [
      `- Dataset: ${s.dataset.name || s.dataset.id}${s.dataset.path ? ` (${s.dataset.path})` : ''}`,
      `- Movies: ${line(s.movies.pattern, s.movies.files !== undefined && `${s.movies.files} files`)}`,
      `- Gain: ${s.gain || 'none (already gain-corrected)'}${s.defectFile ? `; defect file ${s.defectFile}` : ''}`,
      `- Project: ${p.mode === 'existing' ? `${p.uid} ${p.title || ''} (existing), new workspace` : `NEW project "${p.title || ''}"`}${s.folder ? ` in ${s.folder}` : ''}`,
      `- Workspace: ${s.workspace || '-'}`,
      `- Jobs, in order${s.lane ? ` (lane ${s.lane})` : ''}${s.queue === false ? ', NOT queued' : ', all queued at once'}:`,
      ...s.jobs.map((j, i) => `  ${i + 1}. ${j.label || j.key}${j.values && Object.keys(j.values).length ? `: ${Object.entries(j.values).map(([k, v]) => valueText(k, v)).join(', ')}` : ''}${j.personCurates ? ' — WAITS FOR A PERSON (no cut-off)' : ''}`),
      ...(Array.isArray(s.sharing) && s.sharing.length ? [`- Shared with: ${s.sharing.map(x => `${x.name || x.login} (${x.level})`).join(', ')}`] : [])
    ].join('\n');
  }
  const out = [];
  for (const [k, v] of Object.entries(s)) {
    if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v)) out.push(`- ${k}: ${v.map(x => (typeof x === 'object' ? Object.values(x).filter(y => y !== null && y !== '').join(' ') : x)).join('; ')}`);
    else if (typeof v === 'object') out.push(`- ${k}: ${Object.entries(v).filter(([, y]) => y !== null && y !== '').map(([a, b]) => `${a} ${typeof b === 'object' ? JSON.stringify(b) : b}`).join(', ')}`);
    else out.push(`- ${k}: ${v}`);
  }
  return out.join('\n');
}

// The person's latest message in this chat (the question of this answer).
const latestQuestion = ctx => [...(ctx.history || [])].reverse().find(m => m.role === 'user');

function forget() {
  const now = Date.now();
  for (const [id, p] of plans) if (now - p.at > PLAN_MS * 2) plans.delete(id);
}

const ro = { kind: 'service', risk: 'reads only', status: 'tested' };
const TOOLS = [
  {
    ...ro,
    key: 'cryosparc_projects',
    name: 'cryoSPARC: my projects',
    what: 'Lists the cryoSPARC projects the person may see (through the CryoEM module, with their own rights): number, title, folder, group, owner, whether they can add to it.',
    example: 'Which cryoSPARC projects do I have?',
    sees: 'Only what the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_projects',
      description: 'Lists the cryoSPARC projects this person may see: uid (P<n>), title, folder, group, owner, and whether they can add a workspace. Optional search text.',
      parameters: { type: 'object', properties: { search: { type: 'string', description: 'Part of a title, folder or uid (optional)' } } }
    },
    labelFor: () => 'cryoSPARC projects',
    run: async (args, ctx) => {
      const d = await call(ctx, 'GET', '/external/cryosparc/projects');
      const q = String(args.search || '').trim().toLowerCase();
      const rows = (d.projects || []).filter(p => !q || `${p.uid} ${p.title} ${p.folder} ${p.group}`.toLowerCase().includes(q));
      return `cryoSPARC projects (${rows.length}):\n${list(rows, p => line(p.uid, p.title, p.folder, p.group && `group ${p.group}`, p.owner && `owner ${p.owner}`, p.state, p.canWrite ? 'you can add a workspace' : `you cannot export into it${p.cannotWriteWhy ? `: ${p.cannotWriteWhy}` : ''}`, p.link))}`;
    }
  },
  {
    ...ro,
    key: 'cryosparc_jobs',
    name: 'cryoSPARC: workspaces and jobs',
    what: 'Lists the workspaces of a cryoSPARC project, or the jobs of a workspace, with their type and state (through the CryoEM module, with the person\'s own rights).',
    example: 'What is running in P43 W33?',
    sees: 'Only projects the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_jobs',
      description: 'With project only: lists its workspaces. With project and workspace: lists that workspace\'s jobs (uid, type, title, status, times).',
      parameters: { type: 'object', properties: { project: { type: 'string', description: 'Project uid, e.g. P43' }, workspace: { type: 'string', description: 'Workspace uid, e.g. W33 (optional)' } }, required: ['project'] }
    },
    labelFor: a => `cryoSPARC ${[a.project, a.workspace].filter(Boolean).join(' ')}`,
    run: async (args, ctx) => {
      const p = String(args.project || '').trim().toUpperCase();
      if (!UID_RE.test(p)) throw new Error('give the project as P<number>, e.g. P43');
      if (args.workspace) {
        const w = String(args.workspace).trim().toUpperCase();
        if (!WUID_RE.test(w)) throw new Error('give the workspace as W<number>, e.g. W33');
        const d = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces/${w}/jobs`);
        const at = page(ctx, `/browse/${p}-${w}-J*`);
        return `Jobs in ${p} ${w}${at ? ` (cryoSPARC page ${at})` : ''}:\n${list(d.jobs || [], j => line(j.uid, j.type, j.title, j.status, j.queueMessage, j.error, j.createdAt && `made ${j.createdAt}`, j.endedAt && `ended ${j.endedAt}`), 120)}`;
      }
      const d = await call(ctx, 'GET', `/external/cryosparc/projects/${p}/workspaces`);
      const at = page(ctx, `/browse/${p}-W*`);
      return `Workspaces of ${p}${at ? ` (cryoSPARC page ${at})` : ''}:\n${list(d.workspaces || [], w => line(w.uid, w.title, `${w.jobCount ?? w.jobs ?? '?'} jobs`, w.createdAt && `made ${w.createdAt}`, page(ctx, `/browse/${p}-${w.uid}-J*`)))}`;
    }
  },
  {
    ...ro,
    key: 'rawdata_datasets',
    name: 'Raw data: my datasets',
    what: 'Finds the person\'s raw data datasets (the CryoEM module\'s Raw data tab) by name, with their latest export to cryoSPARC.',
    example: 'Find the dataset Demo_ABC_010126.',
    sees: 'Only datasets the CryoEM module shows this person.',
    definition: {
      name: 'rawdata_datasets',
      description: 'Finds raw data datasets (cryo-EM sessions) this person may see, by part of their name: id, name, folder, scan state and latest cryoSPARC export.',
      parameters: { type: 'object', properties: { search: { type: 'string', description: 'Words of the dataset name or folder, e.g. Demo_ABC_010126 or "Demo ABC"; empty: the most recent' } } }
    },
    labelFor: a => `Raw data: ${String(a.search || '').slice(0, 40)}`,
    run: async (args, ctx) => {
      const d = await call(ctx, 'GET', '/external/rawdata/datasets', { params: { search: String(args.search || '').slice(0, 100), limit: 20 } });
      const ds = d.datasets || [];
      return `Datasets: ${ds.length}${d.total > ds.length ? ` shown of ${d.total} (say more of the name to narrow it)` : ''}\n${list(ds, s => line(`id ${s.id}`, s.name, s.path, s.scanState || s.scan, s.why,
        s.latestExport && `latest export: ${line(s.latestExport.state ? s.latestExport.state.label : s.latestExport.status, s.latestExport.projectUid && `project ${s.latestExport.projectUid}`, s.latestExport.workspaceUid)}`))}`;
    }
  },
  {
    ...ro,
    key: 'cryosparc_export_options',
    name: 'cryoSPARC export: options of a dataset',
    what: 'Reads what the Export to cryoSPARC form would fill in for a dataset: the movie sets, gain, pixel size, voltage, dose and Cs read from the acquisition file, projects to add to, the proposed folder, GPUs, and why an export is not possible.',
    example: 'What would an export of Demo_ABC_010126 use?',
    sees: 'Only datasets the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_export_options',
      description: 'For one dataset (its id from rawdata_datasets): the movie sets (candidates), the suggested one, gains, the values read from the acquisition file (pixel size, voltage, dose, Cs) and their problems, the projects one can add a workspace to, the proposed folder for a new project, GPUs, and whether an export is blocked and why.',
      parameters: { type: 'object', properties: { dataset: { type: 'integer', description: 'Dataset id' } }, required: ['dataset'] }
    },
    labelFor: a => `Export options of dataset ${a.dataset}`,
    maxResultChars: 12000,
    run: async (args, ctx) => {
      const id = Number(args.dataset);
      if (!Number.isInteger(id) || id < 1) throw new Error('give the dataset id from rawdata_datasets');
      const d = await call(ctx, 'GET', `/external/rawdata/datasets/${id}/export-options`);
      const v = d.values || {};
      const lists = d.lists || {};
      return [
        `Export options for dataset ${id}${d.dataset ? ` (${d.dataset.name || d.dataset})` : ''}:`,
        d.blocked ? `BLOCKED: ${d.blocked}` : '',
        `Movie sets: ${list(d.candidates || [], c => line(`key ${c.key}`, c.pattern, (c.files ?? c.count) !== undefined && `${c.files ?? c.count} movies`, c.sample, c.key === d.suggested ? 'SUGGESTED' : ''))}`,
        `Gain for the suggested movies: ${v.gain || 'none on record (ask the person: never choose "none" yourself)'}${(d.gains || []).length ? `; gains seen: ${(d.gains || []).map(g => g.path || g.name || g).join(', ')}` : ''}`,
        v.error ? `Values: could not be read (${v.error})` : `Values from the acquisition file: ${list(v.values || [], x => line(x.label || x.key, x.value === null || x.value === '' || x.value === undefined ? 'MISSING' : `${x.value}${x.unit ? ` ${x.unit}` : ''}`))}`,
        (v.problems || []).length ? `Value problems: ${v.problems.join('; ')}` : '',
        lists.problem ? `cryoSPARC lists: ${lists.problem}` : `Projects one can add a workspace to: ${list(lists.projects || [], p => line(p.uid, p.title, p.folder || p.dir, p.groupName && `group ${p.groupName}`))}`,
        lists.places ? `Folders a NEW project can go in: ${list(lists.places || [], placeText)}` : '',
        d.gpu ? `GPUs per GPU job: ${d.gpu.gpus ?? d.gpu.problem}` : ''
      ].filter(Boolean).join('\n');
    }
  },
  {
    key: 'cryosparc_export_plan',
    kind: 'service',
    risk: 'checks only (makes nothing)',
    status: 'tested',
    name: 'cryoSPARC export: prepare (plan)',
    what: 'Has the CryoEM module check an export of a dataset to cryoSPARC and keep it as a plan, without making anything. The AI then shows the plan and asks the person to confirm with a click.',
    example: 'Prepare the standard pipeline for Demo_ABC_010126 into P43, new workspace, cut-off 7 Å.',
    sees: 'Only datasets and projects the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_export_plan',
      description: 'Prepares the standard export of a dataset to cryoSPARC (Import Movies, Patch Motion Correction, Patch CTF, Curate Exposures, Micrograph Denoiser, optionally Junk Detector): '
        + 'the CryoEM module checks it and keeps it as a plan; NOTHING is made yet. Afterwards you must show the plan and call ask_user with the choices '
        + `"${CONFIRM}", "No, change something" and "Cancel", and stop. Only after the person clicks "${CONFIRM}" may cryosparc_export_start be called.`,
      parameters: {
        type: 'object',
        properties: {
          dataset: { type: 'integer', description: 'Dataset id (rawdata_datasets)' },
          candidate: { type: 'string', description: 'Movie set key (cryosparc_export_options); default: the suggested one' },
          gain: { type: 'string', description: 'Gain path from the options; "" for none (already gain-corrected); default: the gain on record' },
          project: { type: 'string', description: 'Existing project uid (P<n>) to add a new workspace to; leave out for a new project' },
          project_title: { type: 'string', description: 'Title of a new project (default: the dataset name)' },
          parent: { type: 'string', description: 'Folder for a NEW project: one of the folders cryosparc_export_options lists (ask the person if it is not clear)' },
          workspace_title: { type: 'string', description: 'Workspace title (default: the dataset name)' },
          ctf_cutoff_A: { type: 'number', description: 'Curate Exposures: CTF fit resolution cut-off in Å (exposures worse than this are left out; the job then finishes by itself). Leave out only if the person wants to curate by hand.' },
          last_job: { type: 'string', enum: ['import', 'motion', 'ctf', 'curate', 'denoise', 'junk'], description: 'The last job of the chain (default denoise): e.g. "ctf" for import, motion correction and CTF only. The jobs after it are not made.' },
          denoise: { type: 'boolean', description: 'Micrograph Denoiser (default true)' },
          junk: { type: 'boolean', description: 'Micrograph Junk Detector (default false)' },
          values: { type: 'object', description: 'Only values the person gave or confirmed: psize_A, accel_kv, cs_mm, total_dose_e_per_A2', properties: { psize_A: { type: 'number' }, accel_kv: { type: 'number' }, cs_mm: { type: 'number' }, total_dose_e_per_A2: { type: 'number' } } }
        },
        required: ['dataset']
      }
    },
    labelFor: a => `Prepare cryoSPARC export of dataset ${a.dataset}`,
    maxResultChars: 8000,
    run: async (args, ctx) => {
      forget();
      const id = Number(args.dataset);
      if (!Number.isInteger(id) || id < 1) throw new Error('give the dataset id from rawdata_datasets');
      const o = await call(ctx, 'GET', `/external/rawdata/datasets/${id}/export-options`);
      if (o.blocked) throw new Error(`this dataset cannot be exported now: ${o.blocked}`);
      const ov = o.values || {};
      const lists = o.lists || {};
      const valueOf = k => { const x = (ov.values || []).find(y => y.key === k); return x && x.value !== '' && x.value !== undefined ? x.value : null; };
      const given = args.values && typeof args.values === 'object' ? args.values : {};
      const imp = {};
      for (const k of ['psize_A', 'accel_kv', 'cs_mm', 'total_dose_e_per_A2']) {
        const v = given[k] !== undefined ? Number(given[k]) : valueOf(k);
        if (v === null || !Number.isFinite(Number(v))) throw new Error(`${k} is not known for this dataset${ov.error ? ` (${ov.error})` : ''}: ask the person for it`);
        imp[k] = Number(v);
      }
      const existing = args.project ? String(args.project).trim().toUpperCase() : null;
      if (existing && !UID_RE.test(existing)) throw new Error('give the project as P<number>, e.g. P43');
      let projectId = null;
      if (existing) {
        const pr = (lists.projects || []).find(x => String(x.uid).toUpperCase() === existing);
        if (!pr) throw new Error(`${existing} is not among the projects this export can add a workspace to: ${(lists.projects || []).map(x => x.uid).join(', ') || 'none'}`);
        projectId = pr.id;
      }
      const places = (lists.places || []).map(placeOf).filter(Boolean);
      const parent = existing ? null : (args.parent ? String(args.parent) : null);
      if (!existing && !parent) throw new Error(`a NEW project needs a folder: ask the person with ask_user, with these folders as choices: ${places.join(' | ') || '(none offered)'}`);
      if (!existing && places.length && !places.includes(parent)) throw new Error(`the folder must be one of: ${places.join(' | ')}`);
      const cutoff = args.ctf_cutoff_A === undefined || args.ctf_cutoff_A === null || args.ctf_cutoff_A === '' ? null : Number(args.ctf_cutoff_A);
      if (cutoff !== null && !(cutoff > 0 && cutoff < 100)) throw new Error('the CTF fit cut-off is in Å, between 0 and 100 (for example 7)');
      const datasetName = (o.dataset && (o.dataset.name || o.dataset)) || `dataset ${id}`;
      // cryoem: a job turned off turns off those after it.
      const CHAIN = ['import', 'motion', 'ctf', 'curate', 'denoise', 'junk'];
      const upTo = args.last_job && CHAIN.includes(args.last_job) ? CHAIN.indexOf(args.last_job) : 4;
      const body = {
        candidate: args.candidate || o.suggested,
        gain: args.gain !== undefined ? String(args.gain) : (ov.gain || ''),
        ...(parent ? { parent } : {}),
        form: {
          mode: existing ? 'existing' : 'new',
          ...(existing ? { projectId } : { projectTitle: args.project_title || datasetName }),
          workspaceTitle: args.workspace_title || datasetName,
          import: imp,
          motion: { on: upTo >= 1 }, ctf: { on: upTo >= 2 },
          curate: { on: upTo >= 3, ctf_fit_max: cutoff },
          denoise: { on: upTo >= 4 && args.denoise !== false },
          junk: { on: upTo >= 5 || (upTo >= 4 && args.junk === true) },
          queue: true
        }
      };
      const d = await call(ctx, 'POST', `/external/rawdata/datasets/${id}/export-plans`, { body });
      if (!d.planId) throw new Error('the CryoEM module did not return a plan');
      plans.set(String(d.planId), { userId: ctx.userId, chatId: ctx.chatId, at: Date.now(), used: false });
      return [
        `PLAN ${d.planId} (checked by the CryoEM module; nothing is made yet, it expires in 15 minutes):`,
        summaryText(d.summary),
        (d.problems || []).length ? `Problems: ${d.problems.join('; ')}` : '',
        '',
        `Now show this plan to the person in a short list and call ask_user with the question "Queue this in cryoSPARC?" and the choices "${CONFIRM}", "No, change something", "Cancel". Then stop: do not call cryosparc_export_start in this answer.`
      ].filter(x => x !== '').join('\n');
    }
  },
  {
    key: 'cryosparc_export_start',
    kind: 'service',
    risk: 'queues jobs in cryoSPARC',
    status: 'tested',
    name: 'cryoSPARC export: start (after the person confirms)',
    what: `Starts an export plan in cryoSPARC through the CryoEM module, the same export as its Export button. Only after the person clicked "${CONFIRM}" in the chat; the AI module checks that click itself.`,
    example: `(after the plan) ${CONFIRM}`,
    sees: 'Starts only a plan this person confirmed in this chat.',
    definition: {
      name: 'cryosparc_export_start',
      description: `Starts a plan made by cryosparc_export_plan. Allowed only when the person's latest message is exactly "${CONFIRM}" (their click on your ask_user choice). Afterwards tell them it was queued and how to follow its progress (cryosparc_export_progress, the CryoEM module's Raw data tab, and e-mails).`,
      parameters: { type: 'object', properties: { plan: { type: 'string', description: 'The plan id' } }, required: ['plan'] }
    },
    labelFor: a => `Start cryoSPARC export plan ${a.plan}`,
    run: async (args, ctx) => {
      forget();
      const id = String(args.plan || '').trim();
      const p = plans.get(id);
      if (!p || p.userId !== ctx.userId || p.chatId !== ctx.chatId) throw new Error('there is no such plan in this chat (plans last 15 minutes and are lost when the AI restarts): make the plan again');
      if (p.used) throw new Error('this plan was already started; do not start it again');
      if (Date.now() - p.at > PLAN_MS) throw new Error('this plan is older than 15 minutes: make it again and ask the person again');
      const q = latestQuestion(ctx);
      const said = q ? String(q.text || '').trim() : '';
      const askedAt = q && q.at ? Date.parse(q.at) : 0;
      if (said !== CONFIRM || !(askedAt > p.at)) {
        throw new Error(`NOT STARTED: the person has not confirmed this plan. Show the plan and ask with ask_user (choices "${CONFIRM}", "No, change something", "Cancel"); start only after they click "${CONFIRM}".`);
      }
      p.used = true;
      let d;
      try {
        d = await call(ctx, 'POST', `/external/rawdata/export-plans/${encodeURIComponent(id)}/start`, { body: { confirmed: true, confirmation: said, answerId: ctx.answerId } });
      } catch (err) {
        // A refused start can be asked again; a lost answer must not be sent twice.
        if (!/timed out|cannot be reached|ECONN|socket/i.test(err.message)) p.used = false;
        throw err;
      }
      const e = d.export || {};
      return `QUEUED: export ${e.id || '?'} of dataset ${e.datasetId || '?'} — ${line(e.state && e.state.label, e.projectUid, e.workspaceUid)}. `
        + (e.projectUid && e.workspaceUid && page(ctx, '/') ? `cryoSPARC link of the workspace (give it exactly like this): ${page(ctx, `/browse/${e.projectUid}-${e.workspaceUid}-J*`)}. ` : '')
        + 'Progress: cryosparc_export_progress, the CryoEM module\'s Raw data tab (the dataset\'s export history), and the e-mails cryoem sends.';
    }
  },
  {
    ...ro,
    key: 'cryosparc_export_progress',
    name: 'cryoSPARC export: progress',
    what: 'Shows the exports of a dataset to cryoSPARC and the state of each job (through the CryoEM module).',
    example: 'How is the export of Demo_ABC_010126 going?',
    sees: 'Only datasets the CryoEM module shows this person.',
    definition: {
      name: 'cryosparc_export_progress',
      description: 'The exports of one dataset to cryoSPARC, newest first: state, project, workspace, and each job (Import, Motion, CTF, Curate, Denoiser...) with its cryoSPARC status, plus sharing.',
      parameters: { type: 'object', properties: { dataset: { type: 'integer', description: 'Dataset id' } }, required: ['dataset'] }
    },
    labelFor: a => `cryoSPARC export progress of dataset ${a.dataset}`,
    run: async (args, ctx) => {
      const id = Number(args.dataset);
      if (!Number.isInteger(id) || id < 1) throw new Error('give the dataset id from rawdata_datasets');
      const d = await call(ctx, 'GET', `/external/rawdata/datasets/${id}/exports`);
      return `Exports of dataset ${id}:\n${list(d.exports || [], e => [
        line(`export ${e.id}`, e.createdAt, e.createdByName, e.origin === 'ai' ? 'started from the AI chat' : '', e.state && e.state.label, e.projectUid, e.workspaceUid,
          e.projectUid && e.workspaceUid && page(ctx, `/browse/${e.projectUid}-${e.workspaceUid}-J*`), e.projectGone && `project ${e.projectGone}`),
        ...(e.jobs || []).map(j => `   ${line(j.label || j.key, j.uid, j.status, j.queueMessage, j.error)}`),
        e.sharing ? `   sharing: ${line(e.sharing.state, e.sharing.why)}` : ''
      ].filter(Boolean).join('\n'), 10)}`;
    }
  }
];

module.exports = { TOOLS, CONFIRM, plans };
