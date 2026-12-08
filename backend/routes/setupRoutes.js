// Setup page routes. The Setup page is the manifest page "setup": core's
// page access decides who may open it (core's Access page; a declared page with no grants
// is developer/administrator only). Switching the model and running benchmarks need the
// page "switch" too; changing limits, tools and other policy is for administrators and developers.
const express = require('express');
const { configStatus } = require('../lib/config');
const { overview } = require('../lib/status');
const switcher = require('../lib/switcher');
const { readConfig } = require('../lib/config');
const { getSetting, setSetting } = require('../lib/settings');
const { LIMITS, DEFAULTS, getLimits, saveLimits } = require('../lib/limits');
const vllm = require('../lib/vllm');
const gens = require('../lib/generations');
const tools = require('../lib/tools');
const skills = require('../lib/skills');
const identity = require('../lib/identity');
const { HttpError } = require('../lib/storage');
const precision = require('../lib/precision');
const safety = require('../lib/safety');
const capabilities = require('../lib/capabilities');
const docs = require('../lib/docs');
const mcp = require('../lib/mcp');
const benchmark = require('../lib/benchmark');
const liveBench = require('../lib/liveBench');
const perms = require('../lib/permissions');
const { DEFAULT_SYSTEM } = require('../lib/answer');

const baseName = p => (p || '').split('/').filter(Boolean).pop() || '';

module.exports = function buildSetupRouter(coreApi) {
  const router = express.Router();
  const setupGate = [coreApi.authenticateToken, coreApi.requirePage('setup')];
  const policyGate = [...setupGate, perms.requirePolicy(coreApi)];
  const switchGate = [...setupGate, coreApi.requirePage('switch')];
  const wrap = fn => (req, res) => Promise.resolve(fn(req, res)).catch((err) => {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code || null });
    console.error(`[ai] setup request failed: ${err.code || err.name}`);
    return res.status(500).json({ error: 'Something went wrong in the AI module.' });
  });

  // GET <api>/ai/setup/status - is the module configured? Answers 403 to a
  // user without the Setup page, which the frontend also uses to decide
  // whether to show the Setup tab at all.
  router.get('/setup/status', ...setupGate, (req, res) => {
    res.json({ config: configStatus(coreApi) });
  });

  // GET <api>/ai/setup/model?fresh=1 - everything for the "Model" card.
  // Model folders are reported by name only, never by full path.
  router.get('/setup/model', ...setupGate, async (req, res) => {
    try {
      const o = await overview(coreApi, { fresh: req.query.fresh === '1' });
      const infoData = o.info && o.info.ok ? o.info.data : null;
      const table = infoData ? infoData.controller_table || {} : {};
      const summaries = infoData ? infoData.models || {} : {};
      const vllmProc = infoData && infoData.vllm && infoData.vllm[0];
      const gpu = infoData && Array.isArray(infoData.gpu) ? infoData.gpu[0] : null;

      const contexts = infoData ? infoData.controller_context || {} : {};
      const loadedSummary = vllmProc ? summaries[vllmProc.args[0]] : null;
      const variantView = v => ({ key: v.key, label: v.label, context: contexts[v.key] || null });

      const catalogue = o.cfg.models.map(m => {
        const path = table[m.keyword];
        const s = path ? summaries[path] : null;
        return {
          keyword: m.keyword,
          label: m.label,
          capabilities: m.capabilities,
          knownToController: Boolean(path),
          variants: precision.offered(m.keyword, table).map(variantView),
          folder: path ? baseName(path) : null,
          details: s ? {
            architecture: s.architecture,
            dtype: s.dtype,
            quantized: s.quantized,
            nativeContext: s.native_context,
            layers: s.layers,
            weightsGB: s.weights_bytes ? Math.round(s.weights_bytes / 1e8) / 10 : null,
            vision: s.vision
          } : null
        };
      });
      const extraOnController = Object.keys(table).filter(kw => !o.cfg.models.some(m => m.keyword === precision.modelOf(kw)));

      res.json({
        state: o.state,
        message: o.message,
        keyword: o.keyword,
        model: o.model,
        // which precision variant the controller runs, and what is really loaded
        controllerKeyword: o.controller ? o.controller.keyword : null,
        variantLabel: o.controller && precision.variant(o.controller.keyword) && precision.offered(o.keyword, table).length
          ? precision.variant(o.controller.keyword).label : null,
        precision: precision.live(vllmProc ? vllmProc.args : null, loadedSummary),
        changedOutside: o.changedOutside,
        controller: o.controller ? { state: o.controller.state, keyword: o.controller.keyword, switching: o.controller.switching } : null,
        controllerError: o.info && !o.info.ok ? o.info.error : null,
        vllm: o.vllm ? {
          reachable: o.vllm.reachable,
          error: o.vllm.error,
          version: o.vllm.version,
          maxModelLen: o.vllm.maxModelLen,
          metrics: o.vllm.metrics
        } : null,
        // vllm serve arguments, with the model path shortened to its folder name
        serveArgs: vllmProc ? vllmProc.args.map((a, i) => (i === 0 ? baseName(a) : a)) : null,
        gpu: gpu ? {
          name: gpu.name,
          index: gpu.index,
          memoryUsedMiB: gpu.memory_used_mib,
          memoryTotalMiB: gpu.memory_total_mib,
          utilizationPct: gpu.utilization_pct,
          temperatureC: gpu.temperature_c,
          powerW: gpu.power_w
        } : null,
        catalogue,
        extraOnController,
        checkedAt: new Date().toISOString()
      });
    } catch (err) {
      res.status(500).json({ error: 'Could not read the model status' });
    }
  });

  // --- switching the model -----------------------------------------------------

  const personLabel = u => `${`${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username} (${u.username})`;

  router.get('/setup/switch', ...setupGate, wrap(async (req, res) => {
    const cfg = readConfig(coreApi);
    const s = switcher.state();
    const [load, o] = await Promise.all([switcher.load(cfg), overview(coreApi)]);
    const infoData = o.info && o.info.ok ? o.info.data : null;
    const table = infoData ? infoData.controller_table || {} : {};
    const contexts = infoData ? infoData.controller_context || {} : {};
    res.json({
      canSwitch: await perms.canSwitch(coreApi, req.user),
      canEditPolicy: await perms.isPolicyUser(coreApi, req.user),
      models: cfg.models.map(m => ({
        ...m, variants: precision.offered(m.keyword, table).map(v => ({ key: v.key, label: v.label, context: contexts[v.key] || null }))
      })),
      loaded: o.controller && o.controller.state === 'running' ? o.controller.keyword : null,
      ...s,
      load
    });
  }));

  router.post('/setup/switch', ...switchGate, wrap(async (req, res) => {
    const { keyword, variant, mode } = req.body || {};
    await switcher.start(coreApi, { keyword, variant: typeof variant === 'string' && variant ? variant : undefined, mode, user: req.user });
    res.status(202).json(switcher.state());
  }));

  router.post('/setup/switch/cancel', ...switchGate, wrap(async (req, res) => {
    switcher.cancel();
    res.json(switcher.state());
  }));

  router.get('/setup/switch/log', ...setupGate, wrap(async (req, res) => {
    const rows = await coreApi.pool.query('SELECT * FROM ai_model_switch_log ORDER BY id DESC LIMIT 50');
    const people = new Map((await coreApi.listUsers()).map(u => [Number(u.id), personLabel(u)]));
    const label = (kw) => {
      const m = readConfig(coreApi).models.find(x => x.keyword === precision.modelOf(kw));
      return m ? precision.label(m.label, kw) : kw;
    };
    const active = switcher.isActive();
    res.json({
      log: rows.map((r, i) => ({
        id: r.id, from: r.from_keyword && label(r.from_keyword), to: label(r.to_keyword), source: r.source,
        by: r.user_id ? people.get(Number(r.user_id)) || 'a removed user' : null,
        // "running" with no switch going on: the backend was restarted meanwhile
        status: r.status === 'running' && !(active && i === 0) ? 'interrupted' : r.status,
        message: r.message, seconds: r.seconds, startedAt: r.started_at
      }))
    });
  }));

  // --- per-model answer settings --------------------------------------------------

  const NUMBERS = { temperature: [0, 2], top_p: [0.01, 1], top_k: [1, 1000] };

  router.get('/setup/model-settings', ...setupGate, wrap(async (req, res) => {
    res.json({
      settings: await getSetting(coreApi.pool, 'model.settings', {}),
      defaultSystemPrompt: DEFAULT_SYSTEM,
      ranges: NUMBERS,
      models: readConfig(coreApi).models,
      canEdit: await perms.isPolicyUser(coreApi, req.user)
    });
  }));

  router.put('/setup/model-settings/:keyword', ...policyGate, wrap(async (req, res) => {
    const { keyword } = req.params;
    if (!readConfig(coreApi).models.some(m => m.keyword === keyword)) return res.status(404).json({ error: 'This model is not offered.' });
    const body = req.body || {};
    const clean = {};
    if (typeof body.systemPrompt === 'string') clean.systemPrompt = body.systemPrompt.slice(0, 8000);
    for (const [key, [min, max]] of Object.entries(NUMBERS)) {
      const v = body[key];
      if (v === null || v === undefined || v === '') continue;
      if (typeof v !== 'number' || !(v >= min && v <= max) || (key === 'top_k' && !Number.isInteger(v))) {
        return res.status(400).json({ error: `${key} must be between ${min} and ${max}` });
      }
      clean[key] = v;
    }
    const all = { ...(await getSetting(coreApi.pool, 'model.settings', {})) };
    if (Object.keys(clean).length) all[keyword] = clean; else delete all[keyword];
    await setSetting(coreApi.pool, 'model.settings', all, req.user.id);
    return res.json({ settings: all });
  }));

  // --- limits and usage --------------------------------------------------------

  router.get('/setup/limits', ...setupGate, wrap(async (req, res) => {
    res.json({
      values: await getLimits(coreApi.pool), defaults: DEFAULTS,
      specs: Object.entries(LIMITS).map(([key, s]) => ({ key, min: s.min, max: s.max, unit: s.unit, label: s.label, help: s.help })),
      canEdit: await perms.isPolicyUser(coreApi, req.user)
    });
  }));

  // Body: { key: number, or null for the default }
  router.put('/setup/limits', ...policyGate, wrap(async (req, res) => {
    res.json({ values: await saveLimits(coreApi.pool, req.body, req.user.id) });
  }));

  // Figures only: no names and no text, ever.
  router.get('/setup/usage', ...setupGate, wrap(async (req, res) => {
    const days = [1, 7, 30, 90, 365].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const cfg = readConfig(coreApi);
    const rows = await coreApi.pool.query(
      `SELECT DATE_FORMAT(created_at, '%Y-%m-%d') AS day, keyword, COUNT(*) AS answers, COUNT(DISTINCT user_id) AS people,
              CAST(COALESCE(SUM(prompt_tokens), 0) AS DOUBLE) AS prompt_tokens,
              CAST(COALESCE(SUM(completion_tokens), 0) AS DOUBLE) AS completion_tokens,
              CAST(AVG(duration_ms) AS DOUBLE) AS avg_ms, CAST(AVG(first_token_ms) AS DOUBLE) AS avg_first_ms,
              CAST(MAX(queue_ms) AS DOUBLE) AS max_queue_ms,
              CAST(SUM(status = 'error') AS DOUBLE) AS errors, CAST(SUM(status = 'stopped') AS DOUBLE) AS stopped
         FROM ai_usage WHERE created_at >= NOW() - INTERVAL ? DAY
        GROUP BY day, keyword ORDER BY day DESC, keyword`, [days]);
    const [people] = await coreApi.pool.query('SELECT COUNT(DISTINCT user_id) AS n FROM ai_usage WHERE created_at >= NOW() - INTERVAL ? DAY', [days]);
    const [disk] = await coreApi.pool.query('SELECT COUNT(*) AS people, CAST(COALESCE(SUM(used_bytes), 0) AS DOUBLE) AS bytes, MAX(checked_at) AS checked FROM ai_storage_users');
    const snap = await vllm.snapshot(cfg);
    let server = null;
    if (snap.metrics && snap.metrics.startedAt) {
      const [mff] = await coreApi.pool.query(
        `SELECT CAST(COALESCE(SUM(prompt_tokens), 0) AS DOUBLE) AS p, CAST(COALESCE(SUM(completion_tokens), 0) AS DOUBLE) AS c
           FROM ai_usage WHERE created_at >= FROM_UNIXTIME(?)`, [Math.floor(snap.metrics.startedAt / 1000)]);
      server = {
        since: new Date(snap.metrics.startedAt).toISOString(),
        read: snap.metrics.promptTokensTotal, written: snap.metrics.generationTokensTotal, mffRead: mff.p, mffWritten: mff.c
      };
    }
    const label = kw => (cfg.models.find(m => m.keyword === kw) || { label: kw || 'no model' }).label;
    res.json({
      days, people: Number(people.n), now: gens.counts(),
      rows: rows.map(r => ({ ...r, answers: Number(r.answers), people: Number(r.people), model: label(r.keyword) })),
      storage: { people: Number(disk.people), bytes: disk.bytes, checkedAt: disk.checked }, server
    });
  }));

  // --- tools -----------------------------------------------------------------------

  router.get('/setup/tools', ...setupGate, wrap(async (req, res) => {
    const state = await tools.getState(coreApi.pool);
    const cfg = readConfig(coreApi);
    const o = await overview(coreApi);
    const people = new Map((await coreApi.listUsers()).map(u => [Number(u.id), personLabel(u)]));
    const [log, uses] = await Promise.all([
      coreApi.pool.query('SELECT * FROM ai_tool_log ORDER BY id DESC LIMIT 30'),
      coreApi.pool.query('SELECT * FROM ai_tool_use ORDER BY id DESC LIMIT 50')
    ]);
    const docList = await docs.overview(coreApi, cfg).catch(() => null);
    res.json({
      tools: [
        ...(await tools.catalogue(coreApi.pool)).map(t => ({
          ...tools.card(t), available: true, installed: Boolean(state[t.key]), ...(state[t.key] || {}),
          audience: tools.levelOf(t, state[t.key]) // always 'standard' or 'advanced'; a direct tool is always advanced
        })),
        ...tools.UNAVAILABLE.map(t => ({ ...tools.card(t), available: false, installed: false }))
      ],
      capableModels: cfg.models.filter(m => m.capabilities.includes('tools')).map(m => m.label),
      loadedModel: o.model ? o.model.label : null,
      loadedCanUse: Boolean(o.model && o.model.capabilities.includes('tools')),
      roles: await coreApi.listRoles(),
      canEdit: await perms.isPolicyUser(coreApi, req.user),
      overview: capabilities.TOOLS,
      mcpServers: await mcp.overview(coreApi.pool, { fresh: req.query.fresh === '1' }),
      docs: docList,
      docsSource: await docs.sourceName(coreApi, cfg),
      uses: uses.map(u => ({
        id: Number(u.id), at: u.created_at, by: people.get(Number(u.user_id)) || 'a removed user', level: u.level,
        tool: u.tool, target: u.target, ok: Boolean(u.ok), answer: u.answer_id.slice(0, 8)
      })),
      log: log.map(r => ({ id: r.id, tool: r.tool, action: r.action, at: r.created_at, by: r.user_id == null ? 'the module (automatic)' : people.get(Number(r.user_id)) || 'a removed user' }))
    });
  }));

  // The "Tool servers" page: each MCP server, whether it answers, the family
  // (one tool of the AI) it belongs to and the operations it gives that tool,
  // and whether each family's tool is in use (installed and switched on).
  router.get('/setup/tool-servers', ...setupGate, wrap(async (req, res) => {
    const fresh = req.query.fresh === '1';
    const [servers, state, fams] = await Promise.all([
      mcp.getServers(coreApi.pool), tools.getState(coreApi.pool), mcp.families(coreApi.pool, { fresh })
    ]);
    const famOf = new Map(fams.map(f => [f.key, f]));
    const out = await Promise.all(servers.map(async (s) => {
      const list = s.enabled ? await mcp.listTools(s, { fresh }) : { tools: [], error: null };
      const group = mcp.groupOf(s);
      const f = famOf.get(group);
      const ops = f ? f.ops.filter(op => op.server && op.server.key === s.key) : [];
      const st = state[mcp.groupToolKey(group)];
      return {
        key: s.key, name: s.name, url: s.url, enabled: s.enabled, group, family: f ? f.name : group,
        state: !s.enabled ? 'off' : list.error ? 'error' : 'ok', error: list.error || null,
        operations: ops.map(op => ({
          key: `${s.key}:${op.tool.name}`, name: op.name, tool: op.tool.name,
          about: String(op.tool.description || '').replace(/\s+/g, ' ').trim().slice(0, 240)
        })),
        toolCount: list.tools.length, inUse: Boolean(st && st.enabled)
      };
    }));
    const families = fams.map((f) => {
      const st = state[mcp.groupToolKey(f.key)];
      return { key: f.key, tool: mcp.groupToolKey(f.key), name: f.name, servers: f.servers.map(s => s.name), operations: f.ops.length, inUse: Boolean(st && st.enabled) };
    });
    res.json({ servers: out, families, canEdit: await perms.isPolicyUser(coreApi, req.user) });
  }));

  // Put a family's one tool in use (install, or switch on) or out of use (switch off).
  router.post('/setup/tool-servers/families/:group', ...policyGate, wrap(async (req, res) => {
    const use = Boolean(req.body && req.body.use);
    if (!(await mcp.getServers(coreApi.pool)).some(s => mcp.groupOf(s) === req.params.group)) return res.status(404).json({ error: 'There is no such tool family.' });
    const key = mcp.groupToolKey(req.params.group);
    const state = await tools.getState(coreApi.pool);
    if (use) await tools.change(coreApi, key, { action: state[key] ? 'enable' : 'install' }, req.user.id);
    else if (state[key] && state[key].enabled) await tools.change(coreApi, key, { action: 'disable' }, req.user.id);
    return res.json({ success: true });
  }));

  // MCP servers (mcp.js): their tools then appear among the tools above.
  router.post('/setup/mcp-servers', ...policyGate, wrap(async (req, res) => {
    res.json({ servers: await mcp.saveServer(coreApi.pool, req.body, req.user.id) });
  }));
  router.post('/setup/mcp-servers/:key/enabled', ...policyGate, wrap(async (req, res) => {
    await mcp.setServerEnabled(coreApi.pool, req.params.key, req.body && req.body.enabled, req.user.id);
    res.json({ success: true });
  }));
  router.delete('/setup/mcp-servers/:key', ...policyGate, wrap(async (req, res) => {
    await mcp.removeServer(coreApi.pool, req.params.key, req.user.id);
    res.json({ success: true });
  }));

  router.post('/setup/tools/:key', ...policyGate, wrap(async (req, res) => {
    await tools.change(coreApi, req.params.key, req.body, req.user.id);
    res.json({ success: true });
  }));

  // --- skills ----------------------------------------------------------------------

  router.get('/setup/skills', ...setupGate, wrap(async (req, res) => {
    const cfg = readConfig(coreApi);
    const o = await overview(coreApi);
    const people = new Map((await coreApi.listUsers()).map(u => [Number(u.id), personLabel(u)]));
    const label = kw => (cfg.models.find(m => m.keyword === kw) || { label: kw || '?' }).label;
    const [list, uses, changes, texts] = await Promise.all([
      skills.list(coreApi.pool),
      coreApi.pool.query('SELECT * FROM ai_skill_log ORDER BY id DESC LIMIT 50'),
      coreApi.pool.query('SELECT * FROM ai_skill_audit ORDER BY id DESC LIMIT 30'),
      coreApi.pool.query('SELECT s.name, s.content, f.name AS file, f.content AS file_content FROM ai_skills s LEFT JOIN ai_skill_files f ON f.skill_id = s.id')
    ]);
    const textOf = new Map(texts.map(t => [t.name, t.content]));
    // Tools a skill names that are not installed or switched off on Setup -> Tools: shown with the skill.
    const [toolState, toolList] = await Promise.all([tools.getState(coreApi.pool), tools.catalogue(coreApi.pool)]);
    const byName = new Map(toolList.filter(t => t.definition).map(t => [t.definition.name, t.key]));
    const bodyOf = (content) => { try { return skills.parse(content || '').body; } catch (err) { return String(content || ''); } };
    const fileOf = new Map(texts.filter(t => t.file).map(t => [`${t.name}/${t.file}`, t.file_content]));
    const who = id => (id === null || id === undefined ? 'unknown' : people.get(Number(id)) || 'a removed user');
    res.json({
      skills: list.map(s => ({ ...s, updatedBy: s.updatedBy === null ? null : who(s.updatedBy), toolsMissing: skills.toolsNeeded(bodyOf(textOf.get(s.name)), byName, toolState) })),
      overview: await capabilities.skills(coreApi.pool),
      max: skills.MAX,
      template: skills.TEMPLATE,
      // added: a skill of that name exists; newer: its text differs from the one that comes with this version of the module
      ready: skills.ready().map(r => ({ name: r.name, description: r.description, added: textOf.has(r.name),
        newer: textOf.has(r.name) && (textOf.get(r.name) !== r.content || r.files.some(f => fileOf.get(`${r.name}/${f.name}`) !== f.content)) })),
      alwaysOn: await skills.alwaysOn(coreApi.pool),
      capableModels: cfg.models.filter(m => m.capabilities.includes('tools')).map(m => m.label),
      loadedModel: o.model ? o.model.label : null,
      loadedCanUse: Boolean(o.model && o.model.capabilities.includes('tools')),
      canEdit: await perms.isPolicyUser(coreApi, req.user),
      uses: uses.map(r => ({
        id: Number(r.id), answer: r.answer_id.slice(0, 8), skill: r.skill, file: r.file_name, model: label(r.keyword), by: who(r.user_id), at: r.created_at
      })),
      changes: changes.map(r => ({ id: Number(r.id), skill: r.skill, action: r.action, by: who(r.user_id), at: r.created_at }))
    });
  }));

  router.get('/setup/skills/:id', ...setupGate, wrap(async (req, res) => {
    res.json({ skill: await skills.get(coreApi.pool, intId(req.params.id) || -1) });
  }));
  // Who the AI is (identity.js): the text in every chat's system prompt, its versions, restore.
  router.get('/setup/identity', ...setupGate, wrap(async (req, res) => {
    const people = new Map((await coreApi.listUsers()).map(u => [Number(u.id), personLabel(u)]));
    const who = id => (id === null || id === undefined ? 'unknown' : people.get(Number(id)) || 'a removed user');
    const [cur, list] = await Promise.all([identity.current(coreApi.pool), identity.versions(coreApi.pool)]);
    res.json({
      ...cur, savedBy: cur.savedBy === null ? null : who(cur.savedBy), defaultText: identity.DEFAULT, advancedNote: identity.ADVANCED_NOTE,
      max: identity.MAX_CHARS, canEdit: await perms.isPolicyUser(coreApi, req.user),
      versions: list.map(v => ({ ...v, savedBy: who(v.savedBy) }))
    });
  }));
  router.put('/setup/identity', ...policyGate, wrap(async (req, res) => {
    const text = req.body && req.body.text;
    if (typeof text !== 'string') throw new HttpError(400, 'bad_text', 'The text is missing.');
    res.json({ version: await identity.save(coreApi.pool, text, req.user.id, req.body.reset ? 'back to the default' : 'edit') });
  }));
  router.get('/setup/identity/versions/:v', ...setupGate, wrap(async (req, res) => {
    res.json({ version: await identity.version(coreApi.pool, intId(req.params.v) || -1) });
  }));
  router.post('/setup/identity/versions/:v/restore', ...policyGate, wrap(async (req, res) => {
    res.json({ version: await identity.restore(coreApi.pool, intId(req.params.v) || -1, req.user.id) });
  }));
  // Skill groups that are always on (no button in the chat; "General" by default).
  router.put('/setup/skill-groups', ...policyGate, wrap(async (req, res) => {
    res.json({ alwaysOn: await skills.setAlwaysOn(coreApi.pool, req.body && req.body.alwaysOn, req.user.id) });
  }));

  // A skill's saved versions; one version in full; restore one (saved again as the newest).
  router.get('/setup/skills/:id/versions', ...setupGate, wrap(async (req, res) => {
    const people = new Map((await coreApi.listUsers()).map(u => [Number(u.id), personLabel(u)]));
    const list = await skills.versions(coreApi.pool, intId(req.params.id) || -1);
    res.json({ versions: list.map(v => ({ ...v, savedBy: v.savedBy === null ? 'unknown' : people.get(v.savedBy) || 'a removed user' })) });
  }));
  router.get('/setup/skills/:id/versions/:v', ...setupGate, wrap(async (req, res) => {
    res.json({ version: await skills.version(coreApi.pool, intId(req.params.id) || -1, intId(req.params.v) || -1) });
  }));
  router.post('/setup/skills/:id/versions/:v/restore', ...policyGate, wrap(async (req, res) => {
    res.json({ id: await skills.restore(coreApi.pool, intId(req.params.id) || -1, intId(req.params.v) || -1, req.user.id) });
  }));
  // Adds a ready-made skill that comes with the module.
  router.post('/setup/skills/ready/:name', ...policyGate, wrap(async (req, res) => {
    const r = skills.ready().find(x => x.name === req.params.name);
    if (!r) throw new HttpError(404, 'no_skill', 'There is no such ready-made skill.');
    const [had] = await coreApi.pool.query('SELECT id FROM ai_skills WHERE name = ?', [r.name]);
    if (had) {
      // Already added: replaced by the module's text and files as a new version (History keeps the old one);
      // its tag, audience and on/off stay as they are, and reference files of its own are kept.
      const cur = await skills.get(coreApi.pool, Number(had.id));
      const files = [...cur.files.filter(f => !r.files.some(m => m.name === f.name)), ...r.files];
      res.json({ id: await skills.save(coreApi.pool, cur.id, {
        content: r.content, tag: cur.tag, audience: cur.audience, enabled: cur.enabled, files, versionNote: 'updated to the module\'s version (ready-made)'
      }, req.user.id) });
      return;
    }
    res.status(201).json({ id: await skills.save(coreApi.pool, 0, { content: r.content, files: r.files, tag: r.tag, audience: r.audience, versionNote: 'added (ready-made)' }, req.user.id) });
  }));
  router.post('/setup/skills', ...policyGate, wrap(async (req, res) => {
    res.status(201).json({ id: await skills.save(coreApi.pool, 0, req.body, req.user.id) });
  }));
  router.put('/setup/skills/:id', ...policyGate, wrap(async (req, res) => {
    res.json({ id: await skills.save(coreApi.pool, intId(req.params.id) || -1, req.body, req.user.id) });
  }));
  router.post('/setup/skills/:id/enabled', ...policyGate, wrap(async (req, res) => {
    await skills.setEnabled(coreApi.pool, intId(req.params.id) || -1, Boolean(req.body && req.body.enabled), req.user.id);
    res.json({ success: true });
  }));
  router.delete('/setup/skills/:id', ...policyGate, wrap(async (req, res) => {
    await skills.remove(coreApi.pool, intId(req.params.id) || -1, req.user.id);
    res.json({ success: true });
  }));

  // --- safety and scope ------------------------------------------------------------

  router.get('/setup/safety', ...setupGate, wrap(async (req, res) => {
    const cfg = readConfig(coreApi);
    const days = [1, 7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7;
    const people = new Map((await coreApi.listUsers()).map(u => [Number(u.id), personLabel(u)]));
    const [settings, guard, events, delay, counts] = await Promise.all([
      safety.getSettings(coreApi.pool),
      safety.guardStatus(cfg),
      coreApi.pool.query("SELECT * FROM ai_safety_log WHERE result <> 'pass' ORDER BY id DESC LIMIT 50"),
      // added delay per answer: the checks the asker waits for
      coreApi.pool.query(
        `SELECT level, COUNT(*) AS answers, AVG(t) AS avg_ms, MAX(t) AS max_ms FROM (
           SELECT answer_id, level, SUM(ms) AS t FROM ai_safety_log
            WHERE stage IN ('question', 'scope', 'answer') AND created_at > NOW() - INTERVAL ? DAY GROUP BY answer_id, level) x
          GROUP BY level`, [days]),
      coreApi.pool.query(
        `SELECT stage, result, COUNT(*) AS n, AVG(ms) AS avg_ms FROM ai_safety_log
          WHERE created_at > NOW() - INTERVAL ? DAY GROUP BY stage, result ORDER BY stage, result`, [days])
    ]);
    res.json({
      settings,
      guard,
      roles: (await coreApi.listRoles()).filter(r => !perms.POLICY_ROLES.includes(r)),
      developerRoles: perms.POLICY_ROLES,
      levels: safety.LEVELS.map(l => ({ key: l, label: safety.LEVEL_LABEL[l] })),
      canEdit: await perms.isPolicyUser(coreApi, req.user),
      days,
      delay: delay.map(d => ({ level: d.level, answers: Number(d.answers), avgMs: Math.round(Number(d.avg_ms)), maxMs: Number(d.max_ms) })),
      counts: counts.map(c => ({ stage: c.stage, result: c.result, n: Number(c.n), avgMs: Math.round(Number(c.avg_ms)) })),
      events: events.map(e => ({
        id: Number(e.id), at: e.created_at, by: e.user_id ? people.get(Number(e.user_id)) || 'a removed user' : '-', level: e.level,
        stage: e.stage, result: e.result, label: e.label, categories: e.categories, ms: e.ms, answer: e.answer_id.slice(0, 8)
      }))
    });
  }));

  router.put('/setup/safety', ...policyGate, wrap(async (req, res) => {
    res.json({ settings: await safety.saveSettings(coreApi, req.body, req.user.id) });
  }));

  // --- benchmark -------------------------------------------------------------------

  const intId = (v) => { const n = Number(v); return Number.isInteger(n) && n > 0 ? n : 0; };

  // --- live-turn benchmark (lib/liveBench.js) ---------------------------------------

  // GET <api>/ai/setup/live-bench - the live skills with cases, and the last runs.
  router.get('/setup/live-bench', ...setupGate, wrap(async (req, res) => {
    const people = new Map((await coreApi.listUsers()).map(u => [Number(u.id), personLabel(u)]));
    const runs = await liveBench.runs(coreApi.pool);
    res.json({
      skills: liveBench.skillsWithCases(), running: liveBench.isRunning(), canRun: await perms.canSwitch(coreApi, req.user),
      runs: runs.map(r => ({ ...r, by: people.get(r.userId) || null }))
    });
  }));

  // POST <api>/ai/setup/live-bench {skill, think: off|low|on} - runs every case once on the loaded model.
  router.post('/setup/live-bench', ...switchGate, express.json(), wrap(async (req, res) => {
    res.json(await liveBench.run(coreApi, req.user, req.body));
  }));

  router.get('/setup/benchmark', ...setupGate, wrap(async (req, res) => {
    const cfg = readConfig(coreApi);
    const people = new Map((await coreApi.listUsers()).map(u => [Number(u.id), personLabel(u)]));
    const runs = await coreApi.pool.query('SELECT * FROM ai_benchmark_runs ORDER BY id DESC LIMIT 50');
    const active = benchmark.view();
    const label = kw => (cfg.models.find(m => m.keyword === kw) || { label: kw }).label;
    res.json({
      active, models: cfg.models, load: await switcher.load(cfg),
      canRun: await perms.canSwitch(coreApi, req.user), canEdit: await perms.isPolicyUser(coreApi, req.user),
      prompts: await benchmark.listPrompts(coreApi.pool),
      runs: runs.map(r => ({
        id: Number(r.id), by: people.get(Number(r.user_id)) || null, models: r.models.split(',').map(label), think: Boolean(r.think),
        status: r.status === 'running' && !(active && active.runId === Number(r.id)) ? 'interrupted' : r.status,
        message: r.status === 'running' && !(active && active.runId === Number(r.id))
          ? 'MFF was restarted while it ran. Check on Setup → Model which model is loaded.' : r.message,
        startedAt: r.started_at, finishedAt: r.finished_at
      }))
    });
  }));

  router.get('/setup/benchmark/runs/:id', ...setupGate, wrap(async (req, res) => {
    const id = intId(req.params.id);
    const [models, results] = await Promise.all([
      coreApi.pool.query('SELECT * FROM ai_benchmark_models WHERE run_id = ? ORDER BY id', [id]),
      coreApi.pool.query('SELECT * FROM ai_benchmark_results WHERE run_id = ? ORDER BY id', [id])
    ]);
    if (!models.length && !results.length) return res.status(404).json({ error: 'This benchmark has no results.' });
    return res.json({
      models: models.map(m => ({
        keyword: m.keyword, label: m.label, loadSeconds: m.load_seconds, gpuMemoryMiB: m.gpu_memory_mib,
        kvCacheTokens: m.kv_cache_tokens, maxConcurrency: m.max_concurrency, maxModelLen: m.max_model_len
      })),
      results: results.map(r => ({
        id: Number(r.id), keyword: r.keyword, promptId: Number(r.prompt_id), title: r.title, kind: r.kind, prompt: r.prompt, status: r.status,
        answer: r.answer, firstMs: r.first_ms, totalMs: r.total_ms, promptTokens: r.prompt_tokens, tokens: r.tokens,
        perSecond: r.tokens_per_second, pass: r.auto_pass === null ? null : Boolean(r.auto_pass), score: r.score
      }))
    });
  }));

  router.post('/setup/benchmark/start', ...switchGate, wrap(async (req, res) => {
    const { models, think, mode } = req.body || {};
    const runId = await benchmark.start(coreApi, { user: req.user, keywords: models, think, mode });
    res.status(202).json({ runId });
  }));

  router.post('/setup/benchmark/cancel', ...switchGate, wrap(async (req, res) => {
    benchmark.cancel();
    res.json({ success: true });
  }));

  router.put('/setup/benchmark/results/:id/score', ...switchGate, wrap(async (req, res) => {
    const score = req.body && req.body.score;
    if (score !== null && !(Number.isInteger(score) && score >= 1 && score <= 5)) return res.status(400).json({ error: 'A score is 1 to 5.' });
    await coreApi.pool.query('UPDATE ai_benchmark_results SET score = ?, scored_by = ? WHERE id = ?', [score, req.user.id, intId(req.params.id)]);
    return res.json({ success: true });
  }));

  router.post('/setup/benchmark/prompts', ...policyGate, wrap(async (req, res) => {
    res.status(201).json({ id: await benchmark.savePrompt(coreApi.pool, 0, req.body) });
  }));
  router.put('/setup/benchmark/prompts/:id', ...policyGate, wrap(async (req, res) => {
    res.json({ id: await benchmark.savePrompt(coreApi.pool, intId(req.params.id) || -1, req.body) });
  }));
  router.delete('/setup/benchmark/prompts/:id', ...policyGate, wrap(async (req, res) => {
    await benchmark.deletePrompt(coreApi.pool, intId(req.params.id));
    res.json({ success: true });
  }));

  return router;
};
