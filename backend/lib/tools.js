// Tools the model may use while answering. Every tool is code in this module:
// "installing" one only switches it on here, nothing is downloaded. They see only
// what the person asking can already see; the file tools can add new files to
// that person's own chat, and never change an existing one.
const fsp = require('fs').promises;
const storage = require('./storage');
const { getSetting, setSetting } = require('./settings');
const calc = require('./calculator');
const dates = require('./dates');
const fileTools = require('./fileTools');
const safety = require('./safety');
const docs = require('./docs');
const slurmTools = require('./slurmTools');
const abcfoldTools = require('./abcfoldTools');
const webTools = require('./webTools');
const cryoemSearch = require('./cryoemSearch');
const mcp = require('./mcp');
const sandboxTools = require('./sandboxTools');
const dbTools = require('./dbTools');
const structureTools = require('./structureTools');
const cryoemTools = require('./cryoemTools');

const MAX_RESULT_CHARS = 9000;

// Each entry: plain-language card for Setup, the definition sent to the model,
// and run(args, ctx) -> text.
const CATALOGUE = [
  {
    key: 'date_time',
    name: 'Date and time',
    what: 'Tells the AI today\'s date and the current time. Without it, the AI does not know what day it is.',
    example: 'How many days are there until 1 March?',
    sees: 'Only the server\'s clock.',
    risk: 'reads only',
    definition: {
      name: 'date_time',
      description: 'Current date and time at the facility, and the number of days from today to another date.',
      parameters: {
        type: 'object',
        properties: { date: { type: 'string', description: 'Optional date as DD/MM/YYYY (day first) or YYYY-MM-DD, to get the number of days from today to it.' } }
      }
    },
    run: (args) => {
      const now = new Date();
      let out = `Now: ${now.toLocaleString('en-GB', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Europe/London' })} (UK time; ${dates.formatDateTime(now)}).`;
      if (args.date !== undefined) {
        const text = String(args.date).trim();
        const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
        const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(text); // day first, never month first
        const [y, mo, d] = iso ? [+iso[1], +iso[2], +iso[3]] : dmy ? [+dmy[3], +dmy[2], +dmy[1]] : [NaN, NaN, NaN];
        const target = Date.UTC(y, mo - 1, d);
        if (!Number.isFinite(target) || new Date(target).getUTCDate() !== d || new Date(target).getUTCMonth() !== mo - 1) throw new Error('the date must be a real date as DD/MM/YYYY (day first) or YYYY-MM-DD');
        const [ty, tm, td] = dates.today(now);
        const pad = n => String(n).padStart(2, '0');
        out += ` Days from today to ${pad(d)}/${pad(mo)}/${y}: ${Math.round((target - Date.UTC(ty, tm - 1, td)) / 86400000)}.`;
      }
      return out;
    }
  },
  {
    key: 'calculator',
    name: 'Calculator',
    what: 'Does exact arithmetic. AI models often get long calculations wrong; with this they work them out instead of guessing.',
    example: 'What is 17.5 mg/ml × 0.35 ml divided by 48212 g/mol?',
    sees: 'Only the numbers the AI types in.',
    risk: 'reads only',
    definition: {
      name: 'calculator',
      description: 'Evaluates one arithmetic expression exactly. Supports + - * / ^ ( ), scientific notation, pi, e, and sqrt, abs, exp, ln, log10, log2, sin, cos, tan, asin, acos, atan (radians), round, floor, ceil, min, max.',
      parameters: { type: 'object', properties: { expression: { type: 'string', description: 'For example (17.5*0.35)/48212' } }, required: ['expression'] }
    },
    run: args => `${args.expression} = ${calc.evaluate(args.expression)}`
  },
  {
    key: 'unit_converter',
    name: 'Unit converter',
    what: 'Converts between units of length, mass, volume, time, temperature, pressure, energy, concentration and angle.',
    example: 'How many Å are 0.31 nm? What is 4 °C in kelvin?',
    sees: 'Only the numbers the AI types in.',
    risk: 'reads only',
    definition: {
      name: 'unit_converter',
      description: `Converts a value between units of the same kind. Units: ${calc.UNIT_NAMES}.`,
      parameters: {
        type: 'object',
        properties: { value: { type: 'number' }, from: { type: 'string' }, to: { type: 'string' } },
        required: ['value', 'from', 'to']
      }
    },
    run: args => `${args.value} ${args.from} = ${calc.convert(args.value, args.from, args.to)} ${args.to}`
  },
  {
    key: 'read_attached_file',
    name: 'Read attached file',
    what: 'Lets the AI look up parts of a long file you attached to the chat, instead of only seeing its beginning.',
    example: 'In the attached log, what does it say about beamline I24?',
    sees: 'Only the files attached to the same chat, by the person asking.',
    risk: 'reads only',
    definition: {
      name: 'read_attached_file',
      description: 'Reads part of a file attached to this conversation, or searches it. Use it when a file was too long to be included completely.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'The file name' },
          search: { type: 'string', description: 'Optional text to look for (case-insensitive); returns the matching places with their positions.' },
          start: { type: 'integer', description: 'Optional position (character number) to read from; default 0.' }
        },
        required: ['file']
      }
    },
    run: readAttached
  },
  {
    key: 'edit_excel',
    name: 'Edit Excel file',
    what: 'Lets the AI change cells in an Excel file you attached and give you the result as a new file. Formatting, charts and the other sheets stay as they were. Your original is never changed.',
    example: 'In stock.xlsx, set Tris to 120 g and add a row for glycerol.',
    sees: 'Only the files in the same chat, by the person asking.',
    risk: 'makes new files',
    definition: {
      name: 'edit_excel',
      description: 'Changes cells of an attached .xlsx file and saves the result as a new file. Use the row numbers and columns shown in the file text. Give all changes of one request in one call.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'The file name' },
          sheet: { type: 'string', description: 'Sheet name; default the first sheet' },
          cells: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                cell: { type: 'string', description: 'For example B2' },
                value: { description: 'New value: a number, text or true/false; empty text clears the cell' },
                formula: { type: 'string', description: 'A formula instead of a value, for example =SUM(B2:B9)' }
              },
              required: ['cell']
            }
          }
        },
        required: ['file', 'cells']
      }
    },
    run: (args, ctx) => fileTools.edit('xlsx', args, ctx)
  },
  {
    key: 'edit_word',
    name: 'Edit Word file',
    what: 'Lets the AI replace or add text in a Word file you attached and give you the result as a new file. Formatting and pictures stay as they were. Your original is never changed.',
    example: 'In report.docx, replace "HEPES" by "Tris" and add a closing sentence.',
    sees: 'Only the files in the same chat, by the person asking.',
    risk: 'makes new files',
    definition: {
      name: 'edit_word',
      description: 'Changes the text of an attached .docx file and saves the result as a new file. Give all changes of one request in one call. "find" must be text exactly as it stands inside one paragraph.',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'The file name' },
          changes: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                find: { type: 'string' }, replace: { type: 'string' },
                insert_after: { type: 'string', description: 'Text of the paragraph after which to insert a new one' },
                text: { type: 'string', description: 'The paragraph to insert' },
                append: { type: 'string', description: 'Text to add at the end of the document' }
              }
            }
          }
        },
        required: ['file', 'changes']
      }
    },
    run: (args, ctx) => fileTools.edit('docx', args, ctx)
  },
  {
    key: 'make_file',
    name: 'Make a file',
    what: 'Lets the AI give you its answer as a file: Word, Excel, text, CSV or code.',
    example: 'Put this table in an Excel file.',
    sees: 'Nothing: it only saves what the AI wrote.',
    risk: 'makes new files',
    definition: {
      name: 'make_file',
      description: 'Saves text as a new file for the person to download. Use it only when the person asks for a file.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'File name ending in .docx, .xlsx, .txt, .md, .csv, .json, .py, .r or .sh' },
          content: { type: 'string', description: 'For .docx: text with simple Markdown (# headings, - lists, **bold**). For .xlsx and .csv: comma-separated rows. Otherwise the plain text.' }
        },
        required: ['name', 'content']
      }
    },
    run: (args, ctx) => fileTools.make(args, ctx)
  },
  ...docs.TOOLS,
  ...slurmTools.TOOLS,
  ...abcfoldTools.TOOLS,
  ...webTools.TOOLS,
  ...cryoemSearch.TOOLS,
  ...sandboxTools.TOOLS,
  ...structureTools.TOOLS,
  ...cryoemTools.TOOLS,
  ...dbTools.TOOLS,
  // not a tool of the model: the switch for the chat's microphone (speech.js)
  {
    key: 'speech_to_text', name: 'Speech to text (microphone)', status: 'tested', risk: 'reads only',
    what: 'Shows a microphone button in the chat: what the person says is written into the question box (Whisper, on the facility\'s AI server), to check and send.',
    example: 'Say your question instead of typing it.', sees: 'The recording, on the facility\'s own AI server; it is not kept.'
  }
];

// Shown in the catalogue, but not available.
const UNAVAILABLE = [
];

async function readAttached(args, ctx) {
  const refs = new Map(); // newest file of each name wins
  for (const m of ctx.history) for (const f of m.files || []) refs.set(f.name, f);
  for (const f of ctx.created || []) refs.set(f.name, f);
  const names = [...refs.keys()];
  const wanted = String(args.file || '');
  const name = refs.has(wanted) ? wanted : names.find(n => n.toLowerCase() === wanted.toLowerCase());
  if (!name) throw new Error(names.length ? `there is no such file; attached files: ${names.join(', ')}` : 'no file is attached to this conversation');
  const meta = await storage.getFileMeta(ctx.root, ctx.chatId, refs.get(name).id);
  if (meta.kind === 'image') throw new Error('this file is an image and has no text');
  const text = await fsp.readFile(storage.filePath(ctx.root, ctx.chatId, meta, '.text'), 'utf8');
  if (args.search) {
    const needle = String(args.search).toLowerCase();
    const hay = text.toLowerCase();
    const found = [];
    let total = 0;
    let last = -1000;
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      total += 1;
      if (found.length < 12 && at > last + 400) {
        found.push(`[at ${at}] …${text.slice(Math.max(0, at - 150), at + needle.length + 350)}…`);
        last = at;
      }
    }
    return total ? `${total} places in ${name} (${text.length} characters):\n${found.join('\n\n')}` : `"${args.search}" does not occur in ${name}.`;
  }
  const start = Math.min(Math.max(0, Math.floor(Number(args.start) || 0)), text.length);
  const part = text.slice(start, start + MAX_RESULT_CHARS - 300);
  const end = start + part.length;
  return `${name}, characters ${start} to ${end} of ${text.length}${end < text.length ? ` (continue with start=${end})` : ' (end of file)'}:\n${part}`;
}

const kindOf = t => (t && t.kind === 'direct' ? 'direct' : 'service');
// The level a tool is offered at: a direct tool is always advanced.
const levelOf = (t, s) => (kindOf(t) === 'direct' ? 'advanced' : safety.norm((s && s.audience) || 'standard'));

// The built-in tools and one tool per family of switched-on MCP servers (mcp.js).
async function catalogue(pool) {
  const extra = await mcp.entries(pool).catch(() => []);
  return [...CATALOGUE, ...extra];
}

// Saved state: { key: { enabled, roles: [], audience: 'standard'|'advanced' } }.
// Each tool is also, in code, either 'direct' (direct access to a database or
// server: advanced only, whatever the setting says) or 'service' (returns the
// asker's own, filtered data, or public data: standard or advanced, as set).
// Present = installed.
async function getState(pool) {
  await mcp.migrateOnce(pool); // settings of single tool-server tools -> their family's tool
  const s = await getSetting(pool, 'tools', {});
  const state = s && typeof s === 'object' ? s : {};
  return companions(pool, state);
}

// New tools that belong with an installed one are installed once with its switch, roles and audience
// (the AI's 2D class judge and runs with the cryoSPARC job tools, 0.1.192); one removed later stays removed.
const COMPANIONS = { cryosparc_2d_classes: 'cryosparc_job_plan', cryosparc_runs: 'cryosparc_job_start', cryosparc_run_stop: 'cryosparc_job_start', cryosparc_exposure_failures: 'cryosparc_job_results' };
async function companions(pool, state) {
  const done = await getSetting(pool, 'tools.companionsAdded', []).catch(() => []);
  const doneSet = new Set(Array.isArray(done) ? done : []);
  const add = Object.entries(COMPANIONS).filter(([k, with_]) => !doneSet.has(k) && !state[k] && state[with_]);
  if (!add.length) return state;
  const next = { ...state };
  for (const [k, with_] of add) next[k] = { ...state[with_] };
  try {
    await setSetting(pool, 'tools', next, null);
    await setSetting(pool, 'tools.companionsAdded', [...doneSet, ...add.map(([k]) => k)], null);
  } catch (err) { return state; }
  return next;
}

// The log tables keep a tool's name in 40 characters; a longer key (a tool
// server's tool, up to 64) keeps its start and its last 8 characters, which
// for a long key are its unique hash.
const logName = key => { const k = String(key); return k.length <= 40 ? k : `${k.slice(0, 31)}~${k.slice(-8)}`; };

async function audit(pool, userId, key, action) {
  await pool.query('INSERT INTO ai_tool_log (user_id, tool, action) VALUES (?, ?, ?)', [userId, logName(key), action]);
}

async function change(coreApi, key, body, userId) {
  if (!(await catalogue(coreApi.pool)).some(t => t.key === key)) throw new storage.HttpError(404, 'unknown_tool', 'There is no such tool.');
  const state = { ...(await getState(coreApi.pool)) };
  const { action } = body || {};
  if (action === 'install') {
    if (state[key]) throw new storage.HttpError(409, 'installed', 'This tool is already installed.');
    const tool = (await catalogue(coreApi.pool)).find(t => t.key === key);
    state[key] = { enabled: true, roles: [], audience: kindOf(tool) === 'direct' ? 'advanced' : 'standard' };
  } else {
    if (!state[key]) throw new storage.HttpError(409, 'not_installed', 'This tool is not installed.');
    if (action === 'remove') delete state[key];
    else if (action === 'enable' || action === 'disable') state[key] = { ...state[key], enabled: action === 'enable' };
    else if (action === 'roles') {
      const roles = await coreApi.listRoles();
      state[key] = { ...state[key], roles: [...new Set(Array.isArray(body.roles) ? body.roles : [])].filter(r => roles.includes(r)) };
    } else if (action === 'audience') {
      if (!safety.LEVELS.includes(body.audience)) throw new storage.HttpError(400, 'bad_audience', 'Choose the level: standard or advanced.');
      const tool = (await catalogue(coreApi.pool)).find(t => t.key === key);
      if (kindOf(tool) === 'direct' && body.audience !== 'advanced') {
        throw new storage.HttpError(400, 'direct_tool', 'This is a direct tool (database or server access): it is for the advanced level only (the user\'s rule).');
      }
      state[key] = { ...state[key], audience: body.audience };
    } else throw new storage.HttpError(400, 'bad_action', 'Unknown action.');
  }
  await setSetting(coreApi.pool, 'tools', state, userId);
  await audit(coreApi.pool, userId, key, action);
  return state;
}

// The tools this person's question may use, as the model sees them: switched
// on, for one of their roles, and for their audience level (safety.js).
async function forUser(coreApi, user, level = 'standard') {
  const state = await getState(coreApi.pool).catch(() => ({}));
  const roles = await coreApi.getUserRoles(user);
  return (await catalogue(coreApi.pool)).filter((t) => {
    const s = state[t.key];
    return t.definition && s && s.enabled && (!s.roles.length || s.roles.some(r => roles.includes(r))) && safety.allowed(levelOf(t, s), level);
  });
}

// Why each catalogue tool is not offered to this person (by its definition name): not installed,
// switched off, not for their roles, or not for their audience level. Offered tools are left out.
async function whyOff(coreApi, user, level = 'standard') {
  const state = await getState(coreApi.pool).catch(() => ({}));
  const roles = await coreApi.getUserRoles(user).catch(() => []);
  const why = {};
  for (const t of await catalogue(coreApi.pool)) {
    if (!t.definition) continue;
    const s = state[t.key];
    const r = !s ? 'not installed' : !s.enabled ? 'installed but switched off'
      : s.roles.length && !s.roles.some(x => roles.includes(x)) ? `limited to roles this person does not have (${s.roles.join(', ')})`
      : !safety.allowed(levelOf(t, s), level) ? 'for a higher audience than this person' : null;
    if (r) why[t.definition.name] = r;
  }
  return why;
}

async function call(available, name, rawArgs, ctx) {
  const tool = available.find(t => t.definition.name === name);
  if (!tool) return { ok: false, text: `Error: there is no tool "${String(name).slice(0, 60)}".` };
  let args;
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('not an object');
  } catch (err) {
    return { ok: false, text: 'Error: the arguments are not valid JSON.', label: tool.name };
  }
  try {
    const text = String(await tool.run(args, ctx));
    const label = tool.labelFor ? tool.labelFor(args) : tool.name;
    const max = tool.maxResultChars || MAX_RESULT_CHARS;
    return traced(ctx, name, { ok: true, text: text.slice(0, max), label, args, target: tool.target ? tool.target(args) : null }, text.length > max ? text.length : null);
  } catch (err) {
    const message = err.syscall ? 'the file could not be read' : err.message;
    const label = tool.labelFor ? tool.labelFor(args) : tool.name;
    return traced(ctx, name, { ok: false, text: `Error: ${String(message).slice(0, 2500)}`, label, args, target: tool.target ? tool.target(args) : null });
  }
}
// Test answers only (routes/testRoutes.js): every tool use with its arguments and full result.
function traced(ctx, name, res, fullLength = null) {
  if (ctx && Array.isArray(ctx.trace)) {
    ctx.trace.push({ tool: name, args: res.args, ok: res.ok, result: res.text, ...(fullLength ? { toolResultCutFrom: fullLength } : {}) });
    res.traceIndex = ctx.trace.length - 1;
  }
  return res;
}

const card = t => ({
  key: t.key, name: t.name, what: t.what, example: t.example, sees: t.sees, risk: t.risk, needs: t.needs || null,
  status: t.status || 'tested', mcp: t.mcp || null, kind: kindOf(t), forModel: Boolean(t.definition)
});

module.exports = { CATALOGUE, UNAVAILABLE, catalogue, getState, change, forUser, whyOff, call, card, kindOf, levelOf, logName };
