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
const { getSetting, setSetting } = require('./settings');

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const TAG_RE = /^[a-z0-9_-]{1,32}$/;
// Optional in the frontmatter: "command: cryosparc" (the chat shortcut /cryosparc) and
// "groups: cryoEM, MX" (the chat's "Use cryoEM skills" button gives the AI that group's skills).
const COMMAND_RE = /^[a-z][a-z0-9-]{1,23}$/;
const GROUP_RE = /^[A-Za-z0-9][A-Za-z0-9 _+-]{0,23}$/;
const MAX_GROUPS = 5;
const groupsOf = v => [...new Map(String(v || '').split(',').map(g => g.trim()).filter(Boolean).map(g => [g.toLowerCase(), g])).values()];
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
const CHOOSE_RULE = 'Choosing a skill: compare the request with each skill\'s description, "when to use" and example requests, not only its name. '
  + 'If one clearly fits, load it with load_skill BEFORE using any other tool for that task, and follow it. If none clearly fits but one might, call find_skill with the person\'s own words first. '
  + 'If two or more could fit, ask with ask_user "Which do you mean?" with those skills as choices. Start an answer that uses a skill with one line "(Skill: <name>)".';

// The group's skills ranked by the words of the question (the same scoring as find_skill),
// as a hint: a clear best match is loaded first; two about equal mean asking the person.
function rankingText(rows, question) {
  if (!question || !rows.length) return '';
  const ranked = rows.map(r => ({ r, s: score(question, r) })).sort((a, b) => b.s - a.s);
  if (!ranked[0].s) return '';
  const list = ranked.slice(0, 3).map(x => `${x.r.name} ${x.s.toFixed(2)}`).join(', ');
  const [a, b] = ranked;
  if (b && b.s >= 0.3 && a.s - b.s < 0.06) {
    return `\nMatch of this request's words with the group's skills: ${list}. ${a.r.name} and ${b.r.name} fit about equally: unless the request makes it plain, ask the person which they mean with ask_user, these two as choices, before using any tool.`;
  }
  return `\nMatch of this request's words with the group's skills: ${list}.${a.s >= 0.3 ? ` Best match: ${a.r.name}. If it fits, load it before any other tool.` : ''}`;
}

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
  const parts = [bag(r.name.replace(/-/g, ' '), 3), bag(r.description, 2), bag(q.when, 2), bag(q.examples.join(' '), 2), bag(q.groups.join(' '), 2), bag(r.content, 1)];
  let s = 0;
  for (const w of words) s += Math.max(0, ...parts.map(p => (p.set.has(w) ? p.weight : 0)));
  return s / (3 * words.length);
} // read_skill_file returns this much at a time

// The skill the backend loads by itself for a group: the only one, or a clear best match by
// the words of the question. null: the model chooses (or asks) in a first round with only skill tools.
function groupPick(chosen, question, groupNames) {
  const ranked = chosen.map(r => ({ name: r.name, s: score(question, r) })).sort((a, b) => b.s - a.s);
  const [a, b] = ranked;
  const clear = a.s >= 0.2 && (!b || b.s < 0.12 || a.s - b.s >= 0.12);
  return { names: groupNames, label: groupNames.join(' and '), ranked, pick: chosen.length === 1 || clear ? a.name : null };
}
const groupRule = label => `The ${label} skills come FIRST for this question: before any other tool (docs, databases, files, the web), `
  + 'read the one that fits with load_skill, then follow its steps and use the tools it names. Use docs or database tools only after that, '
  + 'and only for what the skill does not cover. Never guess at another module\'s database tables to find what a skill\'s tools give. '
  + `If none of the ${label} skills fits, call no_skill first. If two or more could fit, load the closest one yourself (never ask the person which skill to use). `
  + 'Start an answer that uses a skill with one line "(Skill: <name>)".';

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

const SKILL_TOOLS = ['load_skill', 'find_skill', 'read_skill_file', 'no_skill'];
// Tools that need a skill read first in the same answer (when that skill is offered to the person):
// the database tools need mff-database (which database, DESCRIBE before SELECT, stop after two errors).
const READ_FIRST = { db_query_mariadb: 'mff-database' };

const PROMPT_HEAD = 'Skills: written instructions from the facility for particular tasks. '
  + 'When the question matches the description of a skill below, first call load_skill with its name, then follow the steps it gives. '
  + 'Do not load a skill that does not match the question. A skill loaded in an earlier answer may appear shortened in this conversation: '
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
    command: unquote(fields.command).replace(/^\//, '').toLowerCase(), groups: groupsOf(unquote(fields.groups)),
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
  if (p.groups.length > MAX_GROUPS || p.groups.some(g => !GROUP_RE.test(g))) {
    throw new HttpError(400, 'bad_groups', `Groups are names such as cryoEM or MX, separated by commas: at most ${MAX_GROUPS}, each up to 24 letters, digits, spaces, "-", "_" or "+".`);
  }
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
  try { const p = parse(content); return { command: p.command || null, groups: p.groups, when: p.when, examples: p.examples }; } catch (err) { return { command: null, groups: [], when: '', examples: [] }; }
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

// For the chat, the switched-on skills of this level: their groups (one "Use <group> skills"
// button each) and their commands (the "/" suggestions).
// Skill groups that are always on: their skills are offered in every chat, with no button
// (the chat shows a small "General ✓" chip). Set on Setup -> Skills; "General" until changed.
const ALWAYS_ON_DEFAULT = ['General'];
async function alwaysOn(pool) {
  const v = await getSetting(pool, 'skills.alwaysOn', null).catch(() => null);
  return Array.isArray(v) ? v : ALWAYS_ON_DEFAULT;
}
async function setAlwaysOn(pool, value, userId) {
  const list = groupsOf(Array.isArray(value) ? value.join(',') : value);
  if (list.length > MAX_GROUPS) throw new HttpError(400, 'too_many_groups', `At most ${MAX_GROUPS} groups can be always on.`);
  const bad = list.find(g => !GROUP_RE.test(g));
  if (bad) throw new HttpError(400, 'bad_group', `"${bad.slice(0, 30)}" is not a valid group name (letters, digits, spaces, _ + -; up to 24 characters).`);
  await setSetting(pool, 'skills.alwaysOn', list, userId);
  await audit(pool, userId, '(groups)', `always on: ${list.join(', ') || 'none'}`.slice(0, 80));
  return list;
}

async function quick(pool, level = 'standard') {
  const rows = await pool.query('SELECT name, description, content FROM ai_skills WHERE enabled = 1 AND audience IN (?) ORDER BY name', [levelsFor(level)]);
  const skills = rows.filter(r => !isLive(r.content)).map(r => ({ name: r.name, description: r.description, ...quickOf(r.content) }));
  const always = new Set((await alwaysOn(pool)).map(g => g.toLowerCase()));
  const groups = new Map();
  for (const s of skills) for (const g of s.groups) { const k = g.toLowerCase(); if (!groups.has(k)) groups.set(k, { name: g, skills: [], alwaysOn: always.has(k) }); groups.get(k).skills.push(s.name); }
  return {
    groups: [...groups.values()].sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })),
    commands: skills.filter(s => s.command).map(s => ({ command: s.command, name: s.name, description: s.description }))
  };
}

// One switched-on skill of this level, read-only, for the chat's "Skill: … (open)" link.
async function view(pool, level, name) {
  const rows = await pool.query('SELECT id, name, description, content FROM ai_skills WHERE enabled = 1 AND audience IN (?) AND name = ?', [levelsFor(level), String(name)]);
  if (!rows.length) throw new HttpError(404, 'no_skill', 'This skill is not available to you (it may have been switched off or renamed).');
  const p = parse(rows[0].content);
  return { id: Number(rows[0].id), name: p.name, description: p.description, groups: p.groups, command: p.command || null, when: p.when, examples: p.examples, content: rows[0].content };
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
// answer, so the list and the tools agree.
// groups: the skill groups the person turned on for this question ("Use cryoEM skills"):
// their skills are listed first, named to the model, and it says which one it used.
async function forAnswer(pool, level = 'standard', groups = [], question = '') {
  // stored values of both the old and the new levels
  const levels = levelsFor(level);
  const all = (await pool.query('SELECT id, name, description, content FROM ai_skills WHERE enabled = 1 AND audience IN (?) ORDER BY name', [levels]))
    .filter(r => !isLive(r.content));
  const always = new Set((await alwaysOn(pool)).map(g => g.toLowerCase()));
  // A button group (cryoEM) puts its skills first, with the skill-first rule; an always-on
  // group (General) only makes sure its skills are always listed (name and description).
  const wanted = new Set((groups || []).map(g => String(g).toLowerCase()).filter(g => !always.has(g)));
  const inGroup = r => quickOf(r.content).groups.some(g => wanted.has(g.toLowerCase()));
  const isAlways = r => quickOf(r.content).groups.some(g => always.has(g.toLowerCase()));
  const chosen = all.filter(inGroup);
  const general = all.filter(r => !inGroup(r) && isAlways(r));
  const rows = [...chosen, ...general, ...all.filter(r => !inGroup(r) && !isAlways(r))].slice(0, Math.max(MAX.listed, chosen.length + general.length));
  if (!rows.length) return { prompt: '', tools: [] };
  const names = rows.map(r => r.name);
  const short = d => (d.length > MAX.listedDescription ? `${d.slice(0, MAX.listedDescription - 1)}…` : d);
  const groupNames = [...new Set(chosen.flatMap(r => quickOf(r.content).groups.filter(g => wanted.has(g.toLowerCase()))))];
  const detail = (r) => {
    const q = quickOf(r.content);
    return `- ${r.name}${q.groups.length ? ` (groups: ${q.groups.join(', ')})` : ''}: ${r.description.replace(/\s+/g, ' ')}`
      + `${q.when ? `\n  When to use: ${q.when}` : ''}${q.examples.length ? `\n  Example requests: ${q.examples.map(e => `"${e}"`).join('; ')}` : ''}`;
  };
  const others = rows.filter(r => !chosen.includes(r));
  const alwaysNames = [...new Set(general.flatMap(r => quickOf(r.content).groups.filter(g => always.has(g.toLowerCase()))))];
  const alwaysText = general.length
    ? `\nAlways available (${alwaysNames.join(', ')} skills, in every chat): read one with load_skill when the question needs it, for example before querying a database or writing methods.` : '';
  // The person turned a group on: the backend picks the skill when the words make it plain
  // (or the group has one skill) and loads it before the model starts; otherwise the model's
  // first round offers only the skill tools, so it must pick one (or say none fits) first.
  const group = chosen.length ? groupPick(chosen, question, groupNames) : null;
  const prompt = chosen.length
    ? `${PROMPT_HEAD}\nFor this question the person turned on the ${group.label} skills:\n${chosen.map(detail).join('\n')}`
      + `${others.length ? `\nOther skills:\n${others.map(r => `- ${r.name}: ${short(r.description).replace(/\s+/g, ' ')}`).join('\n')}` : ''}\n`
      + groupRule(group.label) + rankingText(chosen, question) + alwaysText
    : `${PROMPT_HEAD}\n${rows.map(r => `- ${r.name}: ${short(r.description).replace(/\s+/g, ' ')}`).join('\n')}\n${CHOOSE_RULE}${alwaysText}`;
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
      const among = chosen.length ? chosen : rows;
      const ranked = among.map(r => ({ r, s: score(args.query, r) })).filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, 5);
      if (!ranked.length) return 'No skill matches these words. Answer without a skill, or ask the person what they want to do.';
      const top = ranked[0].s;
      const close = ranked.filter(x => x.s >= top * 0.8 && x.s >= 0.25);
      return `${ranked.map(x => `- ${x.r.name}: score ${x.s.toFixed(2)} — ${x.r.description.replace(/\s+/g, ' ').slice(0, 160)}`).join('\n')}\n`
        + (close.length > 1 ? `${close.length} skills fit about equally: ask the person with ask_user "Which do you mean?" and these as choices.`
          : top >= 0.25 ? `Best: ${ranked[0].r.name}. Load it with load_skill if it fits the request.` : 'None fits well: answer without a skill, or ask the person.');
    }
  };
  const noSkill = {
    key: 'no_skill',
    name: 'No skill fits',
    labelFor: () => `No ${group.label} skill fits`,
    definition: {
      name: 'no_skill',
      description: `Says that none of the ${group ? group.label : ''} skills the person turned on fits this question. Call it only after comparing the question with every one of them; after it you may use the other tools.`,
      parameters: { type: 'object', properties: { reason: { type: 'string', description: 'In a few words, why none fits' } }, required: [] }
    },
    run: async () => `None of the ${group.label} skills fits this question. You may now use the other tools. `
      + 'The person is shown that no skill matched: do not write it yourself.'
  };
  const withFiles = new Set((await pool.query('SELECT DISTINCT skill_id FROM ai_skill_files')).map(f => Number(f.skill_id)));
  const skillTools = rows.some(r => withFiles.has(Number(r.id))) ? [loadSkill, findSkill, readSkillFile] : [loadSkill, findSkill];
  const readFirst = Object.fromEntries(Object.entries(READ_FIRST).filter(([, skill]) => names.includes(skill)));
  return { prompt, tools: group ? [...skillTools, noSkill] : skillTools, group, readFirst };
}

// Ready-made skills that come with the module (backend/skills/*.md): an
// administrator adds one on Setup -> Skills; after that it is an ordinary skill.
const READY_DIR = require('path').join(__dirname, '..', 'skills');
// A folder of the skill's name (backend/skills/<name>/) holds its reference files.
const READY_TAGS = { 'pdb-structure-gif': 'mx', 'cryosparc-standard-pipeline': 'cryoem', 'cryosparc-picking-2d': 'cryoem', 'cryosparc-ab-initio-refine': 'cryoem', 'cryosparc-validation': 'cryoem', 'cryoem-microscope': 'cryoem', 'cryoem-camera': 'cryoem', 'cryosparc-troubleshoot': 'cryoem', 'cryosparc-parameters': 'cryoem', 'cryosparc-assess': 'cryoem', 'cryoem-methods': 'cryoem', 'structure-literature-check': 'literature', 'mff-database': 'database', 'structural-biology-writing': 'writing', 'beam-centre': 'live', 'c2-centre': 'live' };
// Database knowledge is for developers and administrators only (the user's rule).
// Live camera skills run as an instrument's AI user (lib/live.js), never in a person's chat.
const READY_AUDIENCE = { 'mff-database': 'advanced', 'beam-centre': 'advanced', 'c2-centre': 'advanced' };
function ready() {
  const fs = require('fs');
  const path = require('path');
  return fs.readdirSync(READY_DIR).filter(f => f.endsWith('.md')).sort().map((f) => {
    const content = fs.readFileSync(path.join(READY_DIR, f), 'utf8');
    const p = parse(content);
    const dir = path.join(READY_DIR, f.slice(0, -3));
    const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter(x => FILE_RE.test(x)).sort().map(x => ({ name: x, content: fs.readFileSync(path.join(dir, x), 'utf8') })) : [];
    return { name: p.name, description: p.description, content, files, tag: READY_TAGS[p.name] || null, audience: READY_AUDIENCE[p.name] || 'standard' };
  });
}

module.exports = { MAX, TEMPLATE, parse, isLive, check, list, get, save, setEnabled, remove, forAnswer, ready, versions, version, restore, quick, byCommand, view, score, groupPick, missingTools, toolsNeeded, SKILL_TOOLS, alwaysOn, setAlwaysOn, COMMAND_RE };
