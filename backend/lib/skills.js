// Skills: written instructions for particular tasks, built like Claude Code
// skills. A skill is a SKILL.md text (frontmatter with name and description,
// then short steps) plus optional reference files. They are kept in this
// module's database and managed on Setup -> Skills.
//
// The model sees only the names and descriptions, in its system prompt. When a
// question matches, it loads the full text with the load_skill tool, and a
// reference file with read_skill_file. So only models that can use tools use
// skills; the others answer without them.
const { HttpError } = require('./storage');
const { LEVELS, norm } = require('./safety');

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const TAG_RE = /^[a-z0-9_-]{1,32}$/;
// Optional in the frontmatter: "command: cryosparc" (the chat shortcut /cryosparc) and
const COMMAND_RE = /^[a-z][a-z0-9-]{1,23}$/;
const MAX = {
  name: 64,
  description: 1024,
  skillChars: 8000,      // the whole SKILL.md: load_skill returns it in one piece
  fileChars: 50000,      // one reference file, read in parts
  files: 10,
  totalChars: 250000,    // a skill with all its files
  listed: 40,            // skills named in the system prompt
  listedDescription: 300 // characters of each description in the system prompt
};
const PART_CHARS = 12000; // the processing rules (about 11k) in one read
// Skills are used only when the person starts one (/command) or the question clearly matches one;
// never by default. A simple question gets a direct answer, and what is not known is said, not invented.
const NO_SKILL_RULE = 'If no skill clearly fits the question, ignore the skills and answer directly: a simple question gets a short, direct answer, '
  + 'with no skill line. If you do not know something and no tool gives it, say that you do not know; never invent facts, names, numbers or sources.';
const CHOOSE_RULE = 'Choosing a skill: compare the request with each skill\'s description, "when to use" and example requests, not only its name. '
  + 'Only if one clearly fits the task, load it with load_skill BEFORE using any other tool for that task, and follow it. '
  + 'Start an answer that uses a skill with one line "(Skill: <name>)". ' + NO_SKILL_RULE;

// Keyword search through the whole text of skills (name, description, when, examples, steps), for find_skill.
const WORD_RE = /[a-z0-9]+/g;
// cryoSPARC-style numbers (P12, W3, J12) match any number of the same kind in a skill's text.
const stem = w => (/^[pwj]\d{1,5}$/.test(w) ? `${w[0]}#` : w.length > 5 ? w.slice(0, 5) : w);
const STOP = new Set(('the and for with from into this that what how can you your my our please want would like make run use get its are was '
  + 'is in of to on me it do be an at by or as about tell show give there which who when').split(' '));
function score(query, r) {
  const words = [...new Set((String(query).toLowerCase().match(WORD_RE) || []).filter(w => w.length > 1 && !STOP.has(w)).map(stem))];
  if (!words.length) return 0;
  const q = quickOf(r.content);
  const bag = (t, weight) => ({ set: new Set((String(t || '').toLowerCase().match(WORD_RE) || []).map(stem)), weight });
  const parts = [bag(r.name.replace(/-/g, ' '), 3), bag(r.description, 2), bag(q.when, 2), bag(q.examples.join(' '), 2), bag(r.content, 1)];
  let s = 0;
  for (const w of words) s += Math.max(0, ...parts.map(p => (p.set.has(w) ? p.weight : 0)));
  return s / (3 * words.length);
} // read_skill_file returns this much at a time

// Tools that a skill's steps name (`tool_name`) but that are not switched on for this person:
// the model is told, so it says so instead of getting the same data another way.
// Names in backticks that look like tool names (snake_case), each once.
const namedTools = body => [...new Set((String(body).match(/`([a-z][a-z0-9]*(?:_[a-z0-9]+)+)`/g) || []).map(x => x.slice(1, -1)))];

// For Setup -> Skills: the tools a skill's steps name that are not installed or are switched off on
// Setup -> Tools (the same saved state the chat offers tools from), as [{ tool, why }].
// byName: definition name -> tool key; state: tools.getState().
function toolsNeeded(body, byName, state) {
  return namedTools(body).filter(n => byName.has(n)).map((n) => {
    const s = state[byName.get(n)];
    return { tool: n, why: !s ? 'not installed' : !s.enabled ? 'switched off' : null };
  }).filter(x => x.why);
}

function missingTools(body, ctx) {
  if (!ctx || !Array.isArray(ctx.offered) || !Array.isArray(ctx.known)) return '';
  const named = namedTools(body);
  const off = named.filter(n => ctx.known.includes(n) && !ctx.offered.includes(n));
  if (!off.length) return '';
  const why = ctx.why && typeof ctx.why === 'object' ? ctx.why : {};
  return `\n\nNot available to this person (checked by the system for this answer): ${off.map(n => (why[n] ? `${n} (${why[n]})` : n)).join(', ')}. `
    + 'Where the steps need one of these, tell the person exactly that, with the reason given here, and that an administrator installs '
    + 'and switches tools on in the AI module, on its Setup -> Tools page (not in another module). '
    + 'Do not try to get the same data another way, for example with database queries.';
}

const SKILL_TOOLS = ['load_skill', 'find_skill', 'read_skill_file'];
// Tools that need a skill read first in the same answer (when that skill is offered to the person):
// the database tools need mff-database (which database, DESCRIBE before SELECT, stop after two errors);
// the cryoSPARC project summary needs cryosparc-read-workspace (what the numbers mean, the order of the answer).
const READ_FIRST = { db_query_mariadb: 'mff-database', abcfold_job_diagnosis: 'abcfold-debug', cryosparc_project_summary: 'cryosparc-read-workspace' };

const PROMPT_HEAD = 'Skills: written instructions from the facility for particular tasks. '
  + 'Only when the question clearly matches the description of a skill below, first call load_skill with its name, then follow the steps it gives. '
  + 'Do not load a skill that does not match the question; most questions need none. A skill loaded in an earlier answer may appear shortened in this conversation: '
  + 'load it again when you need its steps.\nAvailable skills:';

const TEMPLATE = `---
name: my-skill
description: What this skill does, and exactly when to use it (for which questions).
---

# My skill

1. First step.
2. Second step.
`;

// "---\nname: x\ndescription: y\n---\nbody" -> { name, description, body }
function parse(content) {
  const text = String(content || '').replace(/\r\n?/g, '\n');
  const m = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(text);
  if (!m) throw new HttpError(400, 'no_frontmatter', 'SKILL.md must start with a frontmatter block: a line "---", the lines "name: ..." and "description: ...", and a line "---".');
  const fields = {};
  const examples = [];
  let last = null;
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z_-]+):\s*(.*)$/.exec(line);
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (kv) {
      last = kv[1].toLowerCase();
      fields[last] = kv[2].trim();
    } else if (last === 'examples' && item) {
      examples.push(item[1].trim().replace(/^(["'])(.*)\1$/, '$2')); // "examples:" then one "- request" per line
    } else if (last && /^\s+\S/.test(line)) {
      fields[last] = `${fields[last]} ${line.trim()}`.trim(); // folded continuation line
    }
  }
  const unquote = v => (v && /^(["']).*\1$/.test(v) ? v.slice(1, -1) : v || '');
  return {
    name: unquote(fields.name), description: unquote(fields.description).replace(/^[>|]-?\s*/, ''), body: m[2].trim(),
    command: unquote(fields.command).replace(/^\//, '').toLowerCase(),
    when: unquote(fields.when), examples: examples.filter(Boolean),
    // every frontmatter field, unquoted (live skills read theirs from here: lib/live.js)
    fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, unquote(v)]))
  };
}

// A live skill (frontmatter "live: true") is only for live camera sessions (lib/live.js):
// never listed, loaded or started in the chat.
const isLive = (content) => {
  try { return String(parse(content).fields.live || '').toLowerCase() === 'true'; } catch (err) { return false; }
};

function check({ content, tag, files, audience }) {
  const text = String(content || '').replace(/\r\n?/g, '\n');
  if (text.length > MAX.skillChars) throw new HttpError(400, 'too_long', `SKILL.md is ${text.length} characters; the most is ${MAX.skillChars}. Move details to a reference file.`);
  const p = parse(text);
  if (!NAME_RE.test(p.name) || p.name.length > MAX.name) {
    throw new HttpError(400, 'bad_name', `The name must be lowercase letters, digits and hyphens (for example "buffer-recipe"), at most ${MAX.name} characters.`);
  }
  if (!p.description) throw new HttpError(400, 'no_description', 'The description is missing: it tells the AI when to use the skill.');
  if (p.command && !COMMAND_RE.test(p.command)) throw new HttpError(400, 'bad_command', 'The command is a short word for the chat ("command: cryosparc" gives /cryosparc): lowercase letters, digits and hyphens, 2 to 24 characters, starting with a letter.');
  if (p.when.length > 600) throw new HttpError(400, 'bad_when', '"When to use" is at most 600 characters.');
  if (p.examples.length > 12 || p.examples.some(e => e.length > 200)) throw new HttpError(400, 'bad_examples', 'At most 12 example requests, each up to 200 characters.');
  if (p.description.length > MAX.description) throw new HttpError(400, 'bad_description', `The description is longer than ${MAX.description} characters.`);
  if (!p.body) throw new HttpError(400, 'no_body', 'The steps are missing: write them below the frontmatter.');
  if (isLive(text)) {
    try { require('./live').specOf(p.fields); } catch (err) { throw new HttpError(400, 'bad_live', `Live skill: ${err.message}`); }
  }
  const cleanAudience = LEVELS.includes(norm(audience)) ? norm(audience) : 'standard';
  const cleanTag = tag === null || tag === undefined || tag === '' ? null : String(tag).trim().toLowerCase();
  if (cleanTag !== null && !TAG_RE.test(cleanTag)) throw new HttpError(400, 'bad_tag', 'A module tag is lowercase letters, digits, "-" or "_", at most 32 characters.');
  const list = Array.isArray(files) ? files : [];
  if (list.length > MAX.files) throw new HttpError(400, 'too_many_files', `A skill has at most ${MAX.files} reference files.`);
  const seen = new Set();
  let total = text.length;
  const cleanFiles = list.map((f) => {
    const name = String((f && f.name) || '').trim();
    const body = String((f && f.content) || '').replace(/\r\n?/g, '\n');
    if (!FILE_RE.test(name) || name === 'SKILL.md') throw new HttpError(400, 'bad_file_name', `"${name.slice(0, 60)}" is not a usable file name: letters, digits, ".", "-" and "_", starting with a letter or digit.`);
    if (seen.has(name.toLowerCase())) throw new HttpError(400, 'duplicate_file', `There are two files called ${name}.`);
    seen.add(name.toLowerCase());
    if (!body.trim()) throw new HttpError(400, 'empty_file', `${name} is empty.`);
    if (body.length > MAX.fileChars) throw new HttpError(400, 'file_too_long', `${name} is ${body.length} characters; the most is ${MAX.fileChars}.`);
    total += body.length;
    return { name, content: body };
  });
  if (total > MAX.totalChars) throw new HttpError(400, 'skill_too_long', `The skill and its files are longer than ${MAX.totalChars} characters together.`);
  return { ...p, content: text, tag: cleanTag, audience: cleanAudience, files: cleanFiles };
}

const quickOf = (content) => {
  try { const p = parse(content); return { command: p.command || null, when: p.when, examples: p.examples }; } catch (err) { return { command: null, when: '', examples: [] }; }
};
const row = r => ({
  id: Number(r.id), name: r.name, description: r.description, tag: r.module_tag || null, audience: norm(r.audience), enabled: Boolean(r.enabled),
  updatedAt: r.updated_at, updatedBy: r.updated_by === null ? null : Number(r.updated_by), ...(r.content !== undefined ? quickOf(r.content) : {})
});

async function list(pool) {
  const [skills, files] = await Promise.all([
    pool.query('SELECT id, name, description, content, module_tag, audience, enabled, updated_at, updated_by FROM ai_skills ORDER BY name'),
    pool.query('SELECT skill_id, name, CHAR_LENGTH(content) AS chars FROM ai_skill_files ORDER BY name')
  ]);
  return skills.map(s => ({ ...row(s), files: files.filter(f => Number(f.skill_id) === Number(s.id)).map(f => ({ name: f.name, chars: Number(f.chars) })) }));
}

async function get(pool, id) {
  const rows = await pool.query('SELECT * FROM ai_skills WHERE id = ?', [id]);
  if (!rows.length) throw new HttpError(404, 'no_skill', 'This skill no longer exists.');
  const files = await pool.query('SELECT name, content FROM ai_skill_files WHERE skill_id = ? ORDER BY name', [id]);
  return { ...row(rows[0]), content: rows[0].content, files: files.map(f => ({ name: f.name, content: f.content })) };
}

async function audit(pool, userId, skill, action) {
  await pool.query('INSERT INTO ai_skill_audit (user_id, skill, action) VALUES (?, ?, ?)', [userId || null, String(skill).slice(0, 64), action]);
}

// Creates (id 0) or replaces a skill with all its files. Returns the id.
async function save(pool, id, body, userId) {
  const s = check(body || {});
  const enabled = !body || body.enabled === undefined ? true : Boolean(body.enabled);
  const conn = await pool.getConnection();
  try {
    await conn.beginTransaction();
    const clash = await conn.query('SELECT id FROM ai_skills WHERE name = ? AND id <> ?', [s.name, id || 0]);
    if (clash.length) throw new HttpError(409, 'name_taken', `There is already a skill called ${s.name}.`);
    if (s.command) {
      const others = await conn.query('SELECT name, content FROM ai_skills WHERE id <> ?', [id || 0]);
      const same = others.find((o) => { try { return parse(o.content).command === s.command; } catch (err) { return false; } });
      if (same) throw new HttpError(409, 'command_taken', `The command /${s.command} is already used by the skill ${same.name}.`);
    }
    let skillId = id;
    let action = 'create';
    if (id) {
      const old = await conn.query('SELECT name FROM ai_skills WHERE id = ? FOR UPDATE', [id]);
      if (!old.length) throw new HttpError(404, 'no_skill', 'This skill no longer exists.');
      action = old[0].name === s.name ? 'edit' : `rename from ${old[0].name}`.slice(0, 80);
      await conn.query(
        'UPDATE ai_skills SET name = ?, description = ?, content = ?, module_tag = ?, audience = ?, enabled = ?, updated_by = ? WHERE id = ?',
        [s.name, s.description, s.content, s.tag, s.audience, enabled ? 1 : 0, userId || null, id]
      );
      await conn.query('DELETE FROM ai_skill_files WHERE skill_id = ?', [id]);
      // A skill saved before versions were kept: its text as it was becomes version 1.
      const had = await conn.query('SELECT COUNT(*) AS n FROM ai_skill_versions WHERE skill_id = ?', [id]);
      if (!Number(had[0].n)) {
        const before = await conn.query('SELECT * FROM ai_skills WHERE id = ?', [id]);
        const beforeFiles = await conn.query('SELECT name, content FROM ai_skill_files WHERE skill_id = ? ORDER BY name', [id]).catch(() => []);
        await conn.query(
          'INSERT INTO ai_skill_versions (skill_id, version, name, content, files, module_tag, audience, action, saved_by, saved_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?)',
          [id, before[0].name, before[0].content, JSON.stringify(beforeFiles.map(f => ({ name: f.name, content: f.content }))), before[0].module_tag, norm(before[0].audience), 'before history', before[0].updated_by, before[0].updated_at]
        );
      }
    } else {
      const r = await conn.query(
        'INSERT INTO ai_skills (name, description, content, module_tag, audience, enabled, created_by, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [s.name, s.description, s.content, s.tag, s.audience, enabled ? 1 : 0, userId || null, userId || null]
      );
      skillId = Number(r.insertId);
    }
    for (const f of s.files) await conn.query('INSERT INTO ai_skill_files (skill_id, name, content) VALUES (?, ?, ?)', [skillId, f.name, f.content]);
    const last = await conn.query('SELECT COALESCE(MAX(version), 0) AS v FROM ai_skill_versions WHERE skill_id = ?', [skillId]);
    await conn.query(
      'INSERT INTO ai_skill_versions (skill_id, version, name, content, files, module_tag, audience, action, saved_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [skillId, Number(last[0].v) + 1, s.name, s.content, JSON.stringify(s.files), s.tag, s.audience, (body && body.versionNote) || action, userId || null]
    );
    await conn.query('INSERT INTO ai_skill_audit (user_id, skill, action) VALUES (?, ?, ?)', [userId || null, s.name, action]);
    await conn.commit();
    return skillId;
  } catch (err) {
    await conn.rollback().catch(() => {});
    if (err.code === 'ER_DUP_ENTRY') throw new HttpError(409, 'name_taken', `There is already a skill called ${s.name}.`);
    throw err;
  } finally {
    conn.release();
  }
}

// The versions of a skill, newest first (without their text), and one version in full.
async function versions(pool, id) {
  const rows = await pool.query('SELECT version, name, action, saved_by, saved_at, CHAR_LENGTH(content) AS chars FROM ai_skill_versions WHERE skill_id = ? ORDER BY version DESC', [id]);
  return rows.map(r => ({ version: Number(r.version), name: r.name, action: r.action, savedBy: r.saved_by === null ? null : Number(r.saved_by), savedAt: r.saved_at, chars: Number(r.chars) }));
}
async function version(pool, id, v) {
  const rows = await pool.query('SELECT * FROM ai_skill_versions WHERE skill_id = ? AND version = ?', [id, v]);
  if (!rows.length) throw new HttpError(404, 'no_version', 'There is no such version of this skill.');
  const r = rows[0];
  let files = [];
  try { files = JSON.parse(r.files || '[]'); } catch (err) { files = []; }
  return { version: Number(r.version), name: r.name, content: r.content, files, tag: r.module_tag || null, audience: norm(r.audience), action: r.action,
    savedBy: r.saved_by === null ? null : Number(r.saved_by), savedAt: r.saved_at };
}
// Saves an earlier version again, as the newest version (the skill stays switched on or off as it is).
async function restore(pool, id, v, userId) {
  const old = await version(pool, id, v);
  const now = await get(pool, id);
  return save(pool, id, { content: old.content, files: old.files, tag: old.tag, audience: old.audience, enabled: now.enabled, versionNote: `restored version ${v}` }, userId);
}

async function setEnabled(pool, id, enabled, userId) {
  const rows = await pool.query('SELECT name FROM ai_skills WHERE id = ?', [id]);
  if (!rows.length) throw new HttpError(404, 'no_skill', 'This skill no longer exists.');
  await pool.query('UPDATE ai_skills SET enabled = ?, updated_by = ? WHERE id = ?', [enabled ? 1 : 0, userId || null, id]);
  await audit(pool, userId, rows[0].name, enabled ? 'enable' : 'disable');
}

async function remove(pool, id, userId) {
  const rows = await pool.query('SELECT name FROM ai_skills WHERE id = ?', [id]);
  if (!rows.length) throw new HttpError(404, 'no_skill', 'This skill no longer exists.');
  await pool.query('DELETE FROM ai_skill_files WHERE skill_id = ?', [id]);
  await pool.query('DELETE FROM ai_skills WHERE id = ?', [id]);
  await audit(pool, userId, rows[0].name, 'delete');
}

async function logUse(ctx, skill, file) {
  if (!ctx.pool) return;
  await ctx.pool.query(
    'INSERT INTO ai_skill_log (answer_id, user_id, skill, file_name, keyword) VALUES (?, ?, ?, ?, ?)',
    [ctx.answerId, ctx.userId || null, skill, file || null, ctx.keyword || null]
  ).catch(() => console.error('[ai] could not log a skill use'));
}

// What one answer gets: the text for the system prompt and the two tools,
// The stored values of the levels a person of this level may use.
const levelsFor = level => (norm(level) === 'advanced' ? ['user', 'standard', 'staff', 'developer', 'advanced'] : ['user', 'standard']);

// For the chat, the commands of the switched-on skills of this level (the "/" suggestions).
async function quick(pool, level = 'standard') {
  const rows = await pool.query('SELECT name, description, content FROM ai_skills WHERE enabled = 1 AND audience IN (?) ORDER BY name', [levelsFor(level)]);
  const skills = rows.filter(r => !isLive(r.content)).map(r => ({ name: r.name, description: r.description, ...quickOf(r.content) }));
  return { commands: skills.filter(s => s.command).map(s => ({ command: s.command, name: s.name, description: s.description })) };
}

// One switched-on skill of this level, read-only, for the chat's "Skill: … (open)" link.
async function view(pool, level, name) {
  const rows = await pool.query('SELECT id, name, description, content FROM ai_skills WHERE enabled = 1 AND audience IN (?) AND name = ?', [levelsFor(level), String(name)]);
  if (!rows.length) throw new HttpError(404, 'no_skill', 'This skill is not available to you (it may have been switched off or renamed).');
  const p = parse(rows[0].content);
  return { id: Number(rows[0].id), name: p.name, description: p.description, command: p.command || null, when: p.when, examples: p.examples, content: rows[0].content };
}

// The skill started with "/command": its name and steps, or null. The use is logged like load_skill.
async function byCommand(pool, level, command, ctx) {
  const rows = await pool.query('SELECT id, name, content FROM ai_skills WHERE enabled = 1 AND audience IN (?)', [levelsFor(level)]);
  const r = rows.find(x => !isLive(x.content) && quickOf(x.content).command === String(command).toLowerCase());
  if (!r) return null;
  const files = await pool.query('SELECT name, CHAR_LENGTH(content) AS chars FROM ai_skill_files WHERE skill_id = ? ORDER BY name', [r.id]);
  if (ctx) await logUse(ctx, r.name, null).catch(() => {});
  const extra = files.length ? `\n\nReference files of this skill (read one with read_skill_file when the steps need it): ${files.map(f => `${f.name} (${f.chars} characters)`).join(', ')}.` : '';
  return { name: r.name, body: `${parse(r.content).body}${extra}` };
}

// with only the skills meant for the asker's level (safety.js). Read once per
// answer, so the list and the tools agree. Every switched-on skill is listed with its
// description, when to use it and its example requests; the model chooses one only when the
// question clearly asks for its task (or the person starts one with its /command).
async function forAnswer(pool, level = 'standard') {
  // stored values of both the old and the new levels
  const levels = levelsFor(level);
  const rows = (await pool.query('SELECT id, name, description, content FROM ai_skills WHERE enabled = 1 AND audience IN (?) ORDER BY name', [levels]))
    .filter(r => !isLive(r.content)).slice(0, MAX.listed);
  if (!rows.length) return { prompt: '', tools: [] };
  const names = rows.map(r => r.name);
  const short = d => (d.length > MAX.listedDescription ? `${d.slice(0, MAX.listedDescription - 1)}…` : d);
  const detail = (r) => {
    const q = quickOf(r.content);
    return `- ${r.name}: ${short(r.description).replace(/\s+/g, ' ')}`
      + `${q.when ? `\n  When to use: ${q.when}` : ''}${q.examples.length ? `\n  Example requests: ${q.examples.slice(0, 4).map(e => `"${e}"`).join('; ')}` : ''}`;
  };
  const prompt = `${PROMPT_HEAD}\n${rows.map(detail).join('\n')}\n${CHOOSE_RULE}`;
  const find = (wanted) => {
    const w = String(wanted || '').trim().toLowerCase();
    const r = rows.find(x => x.name === w);
    if (!r) throw new Error(`there is no skill "${String(wanted).slice(0, 60)}"; skills: ${names.join(', ')}`);
    return r;
  };

  const loadSkill = {
    key: 'load_skill',
    name: 'Load skill',
    labelFor: args => `Load skill: ${String(args.name || '').slice(0, 64)}`,
    target: args => String(args.name || '').slice(0, 100),
    definition: {
      name: 'load_skill',
      description: 'Loads the full instructions of one skill from the list in the system prompt. Call it before answering when the question matches the skill\'s description, then follow its steps.',
      parameters: { type: 'object', properties: { name: { type: 'string', enum: names, description: 'The skill name' } }, required: ['name'] }
    },
    run: async (args, ctx) => {
      const r = find(args.name);
      const [skill] = await pool.query('SELECT content, enabled, audience FROM ai_skills WHERE id = ?', [r.id]);
      if (!skill || !skill.enabled || !levels.includes(skill.audience)) throw new Error('this skill has just been switched off or deleted');
      const files = await pool.query('SELECT name, CHAR_LENGTH(content) AS chars FROM ai_skill_files WHERE skill_id = ? ORDER BY name', [r.id]);
      await logUse(ctx, r.name, null);
      const { body } = parse(skill.content);
      const extra = files.length
        ? `\n\nReference files of this skill (read one with read_skill_file when the steps need it): ${files.map(f => `${f.name} (${f.chars} characters)`).join(', ')}.`
        : '';
      return `Skill "${r.name}". Follow these steps, with the tools they name:\n\n${body}${extra}${missingTools(body, ctx)}`;
    }
  };

  const readSkillFile = {
    key: 'read_skill_file',
    name: 'Read skill file',
    target: args => `${args.skill || ''}/${args.file || ''}`.slice(0, 100),
    definition: {
      name: 'read_skill_file',
      description: 'Reads a reference file of a skill, as listed by load_skill.',
      parameters: {
        type: 'object',
        properties: {
          skill: { type: 'string', enum: names, description: 'The skill name' },
          file: { type: 'string', description: 'The file name' },
          start: { type: 'integer', description: 'Optional position (character number) to read from; default 0.' }
        },
        required: ['skill', 'file']
      }
    },
    run: async (args, ctx) => {
      const r = find(args.skill);
      const files = await pool.query('SELECT name, content FROM ai_skill_files WHERE skill_id = ? ORDER BY name', [r.id]);
      const wanted = String(args.file || '').trim();
      const f = files.find(x => x.name === wanted) || files.find(x => x.name.toLowerCase() === wanted.toLowerCase());
      if (!f) throw new Error(files.length ? `this skill has no file "${wanted.slice(0, 60)}"; files: ${files.map(x => x.name).join(', ')}` : 'this skill has no reference files');
      await logUse(ctx, r.name, f.name);
      const start = Math.min(Math.max(0, Math.floor(Number(args.start) || 0)), f.content.length);
      const part = f.content.slice(start, start + PART_CHARS);
      const end = start + part.length;
      return `${f.name} of skill "${r.name}", characters ${start} to ${end} of ${f.content.length}${end < f.content.length ? ` (continue with start=${end})` : ' (end of file)'}:\n${part}`;
    }
  };

  const findSkill = {
    key: 'find_skill',
    name: 'Find skill',
    labelFor: args => `Find skill: ${String(args.query || '').slice(0, 60)}`,
    definition: {
      name: 'find_skill',
      description: 'Searches the full text of the skills (steps included) for the person\'s words, when no skill clearly fits by its description. Returns the best matches with a score (0 to 1).',
      parameters: { type: 'object', properties: { query: { type: 'string', description: 'The person\'s request, in their words' } }, required: ['query'] }
    },
    run: async (args) => {
      const ranked = rows.map(r => ({ r, s: score(args.query, r) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 5);
      if (!ranked.length) return 'No skill matches these words. Answer without a skill, or ask the person what they want to do.';
      const top = ranked[0].s;
      const close = ranked.filter(x => x.s >= top * 0.8 && x.s >= 0.25);
      return `${ranked.map(x => `- ${x.r.name}: score ${x.s.toFixed(2)} — ${x.r.description.replace(/\s+/g, ' ').slice(0, 160)}`).join('\n')}\n`
        + (close.length > 1 ? `${close.length} skills fit about equally: ask the person with ask_user "Which do you mean?" and these as choices.`
          : top >= 0.25 ? `Best: ${ranked[0].r.name}. Load it with load_skill if it fits the request.` : 'None fits well: answer without a skill, or ask the person.');
    }
  };
  const withFiles = new Set((await pool.query('SELECT DISTINCT skill_id FROM ai_skill_files')).map(f => Number(f.skill_id)));
  const skillTools = rows.some(r => withFiles.has(Number(r.id))) ? [loadSkill, findSkill, readSkillFile] : [loadSkill, findSkill];
  const readFirst = Object.fromEntries(Object.entries(READ_FIRST).filter(([, skill]) => names.includes(skill)));
  return { prompt, tools: skillTools, readFirst };
}

// Ready-made skills that come with the module (backend/skills/*.md): an
// administrator adds one on Setup -> Skills; after that it is an ordinary skill.
const READY_DIR = require('path').join(__dirname, '..', 'skills');
// A folder of the skill's name (backend/skills/<name>/) holds its reference files.
const READY_TAGS = { 'pdb-structure-gif': 'mx', 'cryosparc-standard-pipeline': 'cryoem', 'cryosparc-picking-2d': 'cryoem', 'cryosparc-ab-initio-refine': 'cryoem', 'cryosparc-validation': 'cryoem', 'cryoem-microscope': 'cryoem', 'cryoem-camera': 'cryoem', 'cryosparc-troubleshoot': 'cryoem', 'cryosparc-parameters': 'cryoem', 'cryosparc-assess': 'cryoem', 'cryoem-methods': 'cryoem', 'structure-literature-check': 'literature', 'mff-database': 'database', 'structural-biology-writing': 'writing', 'beam-centre': 'live', 'c2-centre': 'live', 'loop-locate': 'live', 'abcfold-debug': 'abcfold', 'cryosparc-read-workspace': 'cryoem', 'trackball-calibration': 'live', 'tem-control-reference': 'live', 'c2-centring': 'live', 'condenser-stigmation': 'live', 'parallel-illumination': 'live', 'gun-tilt': 'live', 'gun-shift': 'live', 'objective-aperture': 'live', 'vacuum-alignments': 'live', 'fine-alignment-carbon': 'live' };
// Database knowledge is for developers and administrators only (the user's rule).
// Live camera skills run as an instrument's AI user (lib/live.js), never in a person's chat.
const READY_AUDIENCE = { 'mff-database': 'advanced', 'beam-centre': 'advanced', 'c2-centre': 'advanced', 'loop-locate': 'advanced', 'trackball-calibration': 'advanced', 'tem-control-reference': 'advanced', 'c2-centring': 'advanced', 'condenser-stigmation': 'advanced', 'parallel-illumination': 'advanced', 'gun-tilt': 'advanced', 'gun-shift': 'advanced', 'objective-aperture': 'advanced', 'vacuum-alignments': 'advanced', 'fine-alignment-carbon': 'advanced' };
function ready() {
  const fs = require('fs');
  const path = require('path');
  return fs.readdirSync(READY_DIR).filter(f => f.endsWith('.md')).sort().map((f) => {
    const content = fs.readFileSync(path.join(READY_DIR, f), 'utf8');
    const p = parse(content);
    const dir = path.join(READY_DIR, f.slice(0, -3));
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => FILE_RE.test(x)).sort().map(x => ({ name: x, content: fs.readFileSync(path.join(dir, x), 'utf8') })) : [];
    return { name: p.name, description: p.description, content, files, tag: READY_TAGS[p.name] || (/^cryosparc-(job|error)-/.test(p.name) ? 'cryoem' : null), audience: READY_AUDIENCE[p.name] || 'standard' };
  });
}

// Ready-made instrument skills the instruments need without anyone clicking: added and switched on at start-up when
// missing, at their own level (Advanced); one that was ever deleted (the skill audit says so) is not added again. One
// that is there gets the newer text only while it is the module's own (added automatically and never saved by a
// person, or word for word a text the module shipped before); switched on or off stays as it is.
// sha256 of every text of these skills the module shipped before (backend/skills/shipped-ready.json, made from the
// git history of backend/skills/<name>.md: add the old text's hash there whenever one of these skills changes)
function shippedBefore(name, content) {
  let list;
  try { list = require('../skills/shipped-ready.json')[name] || []; } catch (err) { return false; }
  return list.includes(require('crypto').createHash('sha256').update(String(content), 'utf8').digest('hex'));
}
const AUTO_READY = ['trackball-calibration', 'tem-control-reference', 'beam-centre', 'c2-centring', 'condenser-stigmation', 'parallel-illumination', 'gun-tilt', 'gun-shift', 'objective-aperture', 'vacuum-alignments', 'fine-alignment-carbon'];
// The ready-made cryoSPARC and cryo-EM skills (tag cryoem) are also kept up to date at start-up while nobody edited
// them (0.1.193); the cryoSPARC job and error skills (cryosparc-job-*, cryosparc-error-*) are also added when missing, since the AI's runs and diagnoses rely on them.
const updateOnly = () => ready().filter(r => r.tag === 'cryoem' && !AUTO_READY.includes(r.name) && !/^cryosparc-(job|error)-/.test(r.name)).map(r => r.name);
const autoAdded = () => [...AUTO_READY, ...ready().filter(r => /^cryosparc-(job|error)-/.test(r.name)).map(r => r.name)];
async function addMissingReady(pool) {
  const added = [];
  const updated = [];
  const only = updateOnly();
  const all = ready();
  for (const name of [...autoAdded(), ...only]) {
    const r = all.find(x => x.name === name);
    if (!r) continue;
    const [had] = await pool.query('SELECT id, content, enabled FROM ai_skills WHERE name = ?', [name]);
    if (had) {
      // Our own unedited copy gets the module's newer text; once a person saved it, it is never changed again.
      // Switched on or off stays as it is.
      const [last] = await pool.query('SELECT action, saved_by FROM ai_skill_versions WHERE skill_id = ? ORDER BY version DESC LIMIT 1', [had.id]);
      // ...and so does a copy that is word for word a text the module shipped before (added by hand from the list)
      const auto = !!(last && last.saved_by === null && /^(added|updated) automatically/.test(String(last.action)));
      const ours = auto || shippedBefore(name, had.content);
      // a newer reference file alone also updates an automatic copy (never a copy a person saved)
      const key = list => JSON.stringify([...(list || [])].map(f => [f.name, f.content]).sort((p, q) => (p[0] < q[0] ? -1 : 1)));
      // (also a copy a person added from the list word for word and never saved since: its only version is that "create")
      const [n] = await pool.query('SELECT COUNT(*) AS n FROM ai_skill_versions WHERE skill_id = ?', [had.id]);
      const untouched = auto || (ours && last && last.action === 'create' && Number(n.n) === 1);
      const filesDiffer = untouched && key(await pool.query('SELECT name, content FROM ai_skill_files WHERE skill_id = ?', [had.id])) !== key(r.files);
      if ((ours && had.content !== r.content) || filesDiffer) {
        await save(pool, had.id, { content: r.content, files: r.files, tag: r.tag, audience: r.audience, enabled: Boolean(had.enabled), versionNote: 'updated automatically (newer ready-made version)' }, null);
        updated.push(name);
      }
      continue;
    }
    if (only.includes(name)) continue; // never added by itself: an administrator adds it on Setup -> Skills
    const [gone] = await pool.query("SELECT id FROM ai_skill_audit WHERE skill = ? AND action = 'delete' LIMIT 1", [name]);
    if (gone) continue;
    try {
      await save(pool, 0, { content: r.content, files: r.files, tag: r.tag, audience: r.audience, enabled: true, versionNote: `added automatically (ready-made ${/^cryosparc-job-/.test(name) ? 'cryoSPARC job' : /^cryosparc-error-/.test(name) ? 'cryoSPARC error' : 'instrument'} skill)` }, null);
      added.push(name);
    } catch (err) {
      if (err.code !== 'name_taken') throw err; // added meanwhile by another start
    }
  }
  added.updated = updated;
  return added;
}

module.exports = { AUTO_READY, addMissingReady, MAX, TEMPLATE, parse, isLive, check, list, get, save, setEnabled, remove, forAnswer, ready, versions, version, restore, quick, byCommand, view, score, missingTools, toolsNeeded, SKILL_TOOLS, COMMAND_RE };
