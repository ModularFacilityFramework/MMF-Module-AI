// Produces one answer: waits its turn, sends the conversation to vLLM, streams
// the text into the generation, and saves the result in the user's storage.
const { randomUUID } = require('crypto');
const storage = require('./storage');
const vllm = require('./vllm');
const gens = require('./generations');
const context = require('./context');
const { overview } = require('./status');
const { getSetting } = require('./settings');
const { recordUsage } = require('./usage');
const tools = require('./tools');
const skills = require('./skills');
const identity = require('./identity');
const cryoemTools = require('./cryoemTools');
const safety = require('./safety');
const docs = require('./docs');
const webTools = require('./webTools');
const cryoemSearch = require('./cryoemSearch');
const { formatDate } = require('./dates');

const { HttpError } = storage;
const MAX_CALL_CHARS = 2000;
const TOOL_PROMPT_OVERHEAD = 500;  // what the chat template adds around tool descriptions
const TOOL_RESULT_RESERVE = 5000;  // room kept for tool answers
const TOOL_RULE = 'You have tools. To make or change a file you must call the tool in this answer; never say that a file was made or changed unless its tool call succeeded in this answer.';
// The AI asks the person something (a choice, a missing detail) with this tool:
// the question ends the answer, and the person's reply is the next message.
const ASK_TOOL = {
  type: 'function',
  function: {
    name: 'ask_user',
    description: 'Ask the person a question and wait for the reply: use it when you need their choice or a missing detail before you can go on. '
      + 'Your answer ends with this question; the reply comes as the next message. Give up to 6 short choices when there are a few clear options.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question, in one or two sentences.' },
        choices: { type: 'array', items: { type: 'string' }, description: 'Up to 6 short answers the person can click (optional; they can always write their own).' }
      },
      required: ['question']
    }
  }
};
// A microscope model named in an answer about someone's data (cryoem_microscope must decide it).
const SCOPE_RE = /\b(tundra|krios|glacios|talos|arctica|titan|tecnai|polara|cryo ?arm|jem[- ]?\d{3,4})\b/i;
// Names a particular project, workspace, job or dataset (a general answer about microscopes is not checked).
const SPECIFIC_RE = /\b(?:P\d{1,6}|W\d{1,6}|J\d{1,7})\b|\b[A-Za-z0-9]+(?:_[A-Za-z0-9]+){2,}\b/;
const DATA_RE = /\b(dataset|data ?set|session|workspace|project|movies|collected|recorded|acquired|P\d+|W\d+|J\d+|materials and methods|methods)\b/i;
// A site named as where data was collected, or a site's microscope: the tools never give a site.
const SITE_RE = /\b(?:(?:collected|recorded|acquired|imaged|taken|microscope|scope|talos|arctica|krios|glacios|titan|tundra|data)\b[^.\n|]{0,60}?\b(?:at|in|from)\s+(?:the\s+)?(eBIC|Diamond|ESRF|EMBL)|(eBIC|Diamond)(?:'s)?\s+(?:Talos|Arctica|Krios|Glacios|Titan|Tundra|microscope|scope))\b/gi;
const words = s => String(s).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
// What cryoem_microscope said (in this answer or earlier in the chat), per target: the target's tokens (P12, W3,
// dataset 42, Demo_Session_1) from the result's first line, and the words of the microscope it identified
// (none for "cannot tell").
const TARGET_RE = /\b(?:[PWJ]\d{1,7}|dataset \d+|[A-Za-z0-9]+(?:_[A-Za-z0-9]+){2,})\b/g;
// Camera and detector names (cryoem_camera must decide them).
const CAMERA_RE = /\b(bm-falcon|ef-falcon|falcon(?:\s?(?:4i|4|3ec|3|c|ii|iii|iv))?|k2|k3|ceta(?:-?[fdm])?|bioquantum|selectris(?:\s?x)?|gatan|apollo|eagle)\b/i;
// Questions about which microscope or camera recorded data, and "try again" follow-ups.
const PROV_RE = /\b(microscopes?|scopes?|instruments?|cameras?|detectors?|falcon|k[23]|tundra|glacios|krios|titan|talos|arctica|kv|voltage|collected on|recorded on|recorded with)\b/i;
const CAM_WORDS = /\b(cameras?|detectors?|falcon|k[23]|energy filter|slit|gif|selectris)\b/i;
const AGAIN_RE = /\b(again|retry|redo|try|once more|recheck|check|wrong|incorrect|not right|mistake|sure)\b/i;
// The workspaces or datasets a question names: P12 W3, "P12" alone (all its workspaces, at most 8), or a dataset
// name (Name_With_Parts) found with rawdata_datasets. With none in the question, the latest earlier question's.
async function provTargets(text, earlier, available, toolCtx) {
  const has = n => available.some(t => t.definition && t.definition.name === n);
  const from = async (t) => {
    const out = [];
    const p = /\bP(\d{1,6})\b/i.exec(t);
    const ws = [...new Set([...t.matchAll(/\bW(\d{1,6})\b/gi)].map(m => `W${m[1]}`))];
    const range = /\bW(\d{1,3})\s*(?:-|–|to)\s*W?(\d{1,3})\b/i.exec(t);
    if (range) for (let i = Number(range[1]); i <= Number(range[2]) && i - Number(range[1]) < 12; i++) if (!ws.includes(`W${i}`)) ws.push(`W${i}`);
    if (p && ws.length) ws.slice(0, 12).forEach(w => out.push({ project: `P${p[1]}`, workspace: w }));
    else if (p && has('cryosparc_jobs')) {
      const r = await tools.call(available, 'cryosparc_jobs', JSON.stringify({ project: `P${p[1]}` }), toolCtx());
      if (r.ok) [...r.text.matchAll(/^(W\d{1,6}) ·/gm)].slice(0, 8).forEach(m => out.push({ project: `P${p[1]}`, workspace: m[1] }));
    }
    if (!out.length && has('rawdata_datasets')) {
      for (const name of [...new Set(t.match(/\b[A-Za-z0-9]+(?:_[A-Za-z0-9]+){2,}\b/g) || [])].slice(0, 4)) {
        const r = await tools.call(available, 'rawdata_datasets', JSON.stringify({ search: name }), toolCtx());
        const m = r.ok && new RegExp(`id (\\d+) · ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( |·|$)`, 'm').exec(r.text);
        if (m) out.push({ dataset: Number(m[1]) });
      }
    }
    return out;
  };
  const now = await from(text);
  if (now.length) return now;
  for (const t of earlier.slice(0, 3)) { const e = await from(t); if (e.length) return e; }
  return [];
}
// A claim that a checking tool was used ("cryoem_microscope was checked ..."): must match a real call in this answer.
const TOOL_CLAIM_RE = /\b(cryoem_microscope|cryoem_camera|microscope tool|camera tool)\b[^.\n]{0,80}\b(check(ed)?|call(ed)?|r[au]n|used|returned|says|said|gave|reports?)\b|\b(checked|called|ran|used|queried)\b[^.\n]{0,40}\b(cryoem_microscope|cryoem_camera|microscope tool|camera tool)\b/i;
// The verdicts the system ran, one line each, for under the answer.
function verdictSummary(results) {
  const lines = [];
  for (const r of results) {
    const t = String(r.res && r.res.text || '');
    const head = /^(Microscope|Camera) of ([^\n]+?):\s*$/m.exec(t);
    const v = /^VERDICT: ([^\n]+)$/m.exec(t);
    if (!head || !v) { lines.push(`- ${r.fn === 'cryoem_camera' ? 'Camera' : 'Microscope'}: the check failed (${t.replace(/^Error: /, '').slice(0, 120)})`); continue; }
    let verdict = v[1].replace(/\. No record names the [^\n]*$/, '').replace(/\.$/, '');
    const left = /^Candidates left: ([^\n]+?)\.?$/m.exec(t);
    if (/^cannot tell/.test(verdict) && left) verdict += ` (candidates: ${left[1]})`;
    const contra = /^Contradictions[^\n]*\n- ([^\n]+)/m.exec(t);
    lines.push(`- ${head[1]} of ${head[2]}: ${verdict}${contra ? `; contradiction: ${contra[1]}` : ''}`);
  }
  return lines.length ? `\n\n**From the data's own records (checked by MFF):**\n${lines.join('\n')}` : '';
}
// --- numbers in cryo-EM answers: box, Fourier crop, pixel, Nyquist and field of view must add up -------------
const near = (a, b, tol = 0.02) => Math.abs(a - b) <= tol * Math.max(Math.abs(a), Math.abs(b), 1e-9) + 0.006;
const nums = s => (String(s).match(/\d+(?:\.\d+)?/g) || []).map(Number);
// Micrograph pixel sizes the tools returned in this answer (the box table, results, import settings).
function knownPixels(texts) {
  const out = new Set();
  for (const t of texts) {
    for (const m of String(t).matchAll(/Micrograph pixel: (\d+(?:\.\d+)?) A/g)) out.add(Number(m[1]));
    for (const m of String(t).matchAll(/micrograph(?:s')? (?:pixel|psize)[^\d\n]{0,30}(\d+\.\d+)/gi)) out.add(Number(m[1]));
  }
  return [...out].filter(x => x > 0.05 && x < 20);
}
// Problems with the numbers in a text, as sentences for the model and the person.
function numberProblems(text, pixels) {
  const probs = [];
  const lines = String(text).split('\n');
  // Markdown tables with box / crop / pixel / Nyquist / field-of-view columns.
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\|/.test(lines[i]) || !/box/i.test(lines[i]) || !/(crop|pixel|nyquist)/i.test(lines[i]) || !/^\s*\|[\s:|-]+$/.test(lines[i + 1] || '')) continue;
    const head = lines[i].split('|').map(c => c.trim().toLowerCase());
    const col = re => head.findIndex(c => re.test(c));
    const cBox = head.findIndex(c => /box/.test(c) && !/factor|multipl/.test(c));
    const cCrop = col(/crop/);
    const cPix = head.findIndex(c => /pixel/.test(c) && !/micrograph/.test(c));
    const cNyq = col(/nyquist/);
    const cFov = col(/field|fov/);
    for (let k = i + 2; k < lines.length && /^\s*\|/.test(lines[k]); k++) {
      const cells = lines[k].split('|').map(c => c.trim());
      const v = idx => (idx > 0 && cells[idx] !== undefined ? nums(cells[idx].replace(/\d+(?:\.\d+)?\s*(?:x|×)\s*particle/gi, '')) : []);
      const box = v(cBox)[0];
      const crop = /none|no crop|—|-$/i.test(cells[cCrop] || '') ? null : v(cCrop)[0];
      const pix = v(cPix)[0];
      const nyq = v(cNyq)[0];
      const fov = v(cFov)[0];
      const row = lines[k].replace(/\s+/g, ' ').slice(0, 90);
      if (pix && nyq && !near(nyq, 2 * pix)) probs.push(`"${row}": Nyquist should be 2 x ${pix} = ${Math.round(2 * pix * 1000) / 1000} A, not ${nyq}`);
      if (box && crop && pix && fov && !near(pix, fov / crop)) probs.push(`"${row}": pixel should be ${fov} / ${crop} = ${Math.round(fov / crop * 1000) / 1000} A, not ${pix}`);
      if (box && pix && pixels.length) {
        const ok = pixels.some(m => near(pix, crop ? box * m / crop : m)) || (!crop && pixels.some(m => near(pix, m)));
        if (!ok) probs.push(`"${row}": with a micrograph pixel of ${pixels.join(' or ')} A, box ${box}${crop ? ` cropped to ${crop}` : ''} gives a pixel of ${pixels.map(m => Math.round((crop ? box * m / crop : m) * 1000) / 1000).join(' or ')} A, not ${pix}`);
      }
      if (box && fov && pixels.length && !pixels.some(m => near(fov, box * m))) probs.push(`"${row}": the field of view of box ${box} is ${pixels.map(m => Math.round(box * m * 10) / 10).join(' or ')} A, not ${fov}`);
    }
  }
  // Prose: "600 -> 256 ... 0.67 A/px" and "Nyquist 1.35 A".
  for (const seg of String(text).split(/\n|(?<=[.;])\s+(?=[A-Z*])/)) {
    const pairs = [
      ...[...seg.matchAll(/\b(\d{2,4})\s*(?:px)?\s*(?:→|->|to)\s*(\d{2,4})\b[^\n|;()]{0,60}?(\d+\.\d+)\s*(?:Å|A)\s*\/?\s*px/g)].map(m => ({ m, box: Number(m[1]), crop: Number(m[2]), pix: Number(m[3]) })),
      ...[...seg.matchAll(/(\d+\.\d+)\s*(?:Å|A)\s*\/?\s*px\s*\(\s*(?:box\s*)?(\d{2,4})\s*(?:px)?\s*(?:→|->|to)\s*(\d{2,4})/g)].map(m => ({ m, box: Number(m[2]), crop: Number(m[3]), pix: Number(m[1]) }))];
    for (const { m, box, crop, pix } of pairs) {
      if (crop >= box || !pixels.length) continue;
      if (!pixels.some(p => near(pix, box * p / crop))) probs.push(`"${m[0].slice(0, 80)}": box ${box} cropped to ${crop} gives ${pixels.map(p => Math.round(box * p / crop * 1000) / 1000).join(' or ')} A/px, not ${pix}`);
    }
    const pm = [...seg.matchAll(/(\d+\.\d+)\s*(?:Å|A)\s*\/\s*px/g)];
    const nm = [...seg.matchAll(/Nyquist[^\d\n]{0,12}(\d+(?:\.\d+)?)\s*(?:Å|A\b)(?!\s*\/\s*px)/gi)];
    if (pm.length === 1 && nm.length === 1 && !near(Number(nm[0][1]), 2 * Number(pm[0][1]))) probs.push(`"${seg.trim().slice(0, 80)}": Nyquist should be 2 x ${pm[0][1]} = ${Math.round(2 * Number(pm[0][1]) * 1000) / 1000} A, not ${nm[0][1]}`);
  }
  // "the same 1.5 A/px" when the paragraph gives another pixel for what it compares with.
  for (const para of String(text).split(/\n{2,}/)) {
    const same = /\bsame\s+(\d+(?:\.\d+)?)\s*(?:Å|A)\s*\/?\s*px/i.exec(para);
    if (!same) continue;
    const others = [...para.matchAll(/(\d+\.\d+)\s*(?:Å|A)\s*\/?\s*px/g)].map(m => Number(m[1])).filter(v => !near(v, Number(same[1])));
    if (others.length) probs.push(`"${same[0]}": the paragraph also gives ${others.join(', ')} A/px, so it is not the same`);
  }
  // Comparisons: a resolution said to be within / at the end of a range it lies outside; Nyquist said to be coarser.
  // Units: each sentence with the one before it (a table row as a whole), so "3.15 A. This is within ..." is read together.
  const units = [];
  for (const line of String(text).split('\n')) {
    if (/^\s*\|/.test(line)) { units.push(line); continue; }
    const ss = line.split(/(?<=[.!?])\s+(?=[A-Z*])/);
    ss.forEach((s, i) => units.push(i ? `${ss[i - 1]} ${s}` : s));
  }
  for (const sen of units) {
    const range = /(\d+(?:\.\d+)?)\s*(?:–|-|to)\s*(\d+(?:\.\d+)?)\s*(?:Å|A\b)/.exec(sen);
    const claim = /\b(?:within|inside|in line with|at the (?:upper|lower|high|low|top|bottom) end of|at the edge of|at the expected|in) (?:the |that )?(?:expected |typical |usual )?range/i.test(sen) || /at the (?:upper|lower|high|low) end/i.test(sen);
    if (range && claim) {
      const [lo, hi] = [Number(range[1]), Number(range[2])].sort((a, b) => a - b);
      // The resolution values (not Nyquist, pixel or B-factor values) in the unit.
      const vals = [...sen.matchAll(/(\d+\.\d+)\s*(?:Å|A\b)(?!\s*\/\s*px|\s*²|2)/g)].filter(m => !/(?:nyquist|pixel|b-factor)[^\d]{0,25}$/i.test(sen.slice(Math.max(0, m.index - 30), m.index)))
        .map(m => Number(m[1])).filter(v => v !== lo && v !== hi);
      for (const v of vals) if (v > hi * 1.005 || v < lo * 0.995) probs.push(`"${sen.trim().slice(0, 100)}": ${v} A is outside ${lo} to ${hi} A (${v > hi ? 'on the worse side' : 'better than the range'}), not within it`);
    }
    const nyq = /Nyquist[^.\n]{0,40}?(?:is |are )?(?:well |much |far )?coarser than[^.\n]{0,40}?(\d+(?:\.\d+)?)\s*(?:Å|A\b)/i.exec(sen);
    const nyqv = /Nyquist[^\d\n]{0,20}(\d+(?:\.\d+)?)\s*(?:Å|A\b)(?!\s*\/\s*px)/i.exec(sen) || null;
    if (nyq) probs.push(`"${sen.trim().slice(0, 100)}": a Nyquist${nyqv ? ` of ${nyqv[1]} A` : ''} is finer than ${nyq[1]} A, not coarser (the resolution is the coarser one)`);
  }
  // "a smaller / larger box": the box of the subject against the other box sizes in the same paragraph.
  for (const para of String(text).split(/\n{2,}|\n(?=\s*[-*]\s)/)) {
    const cmp = /\b(smaller|larger|bigger|tighter|wider) box\b/i.exec(para);
    if (!cmp) continue;
    const boxes = [...para.matchAll(/\bbox(?: size)?(?: of)?\s*\**(\d{2,4})\s*(?:px|pix|pixels)?/gi)].map(m => Number(m[1]));
    const others = [...para.slice(cmp.index).matchAll(/\b(\d{2,4})\s*(?:px|pix|pixels)\b/gi)].map(m => Number(m[1]));
    const subject = boxes[0];
    const other = others.find(v => v !== subject);
    if (subject && other) {
      const smaller = /smaller|tighter/i.test(cmp[1]);
      if ((smaller && subject > other) || (!smaller && subject < other)) probs.push(`"${para.trim().slice(0, 100)}": box ${subject} px is ${subject > other ? 'larger' : 'smaller'} than ${other} px, not ${cmp[1]}`);
    }
  }
  // Written sums: "120 / 0.4 = 300", "2 x 0.67 = 1.34", "600 × 0.4 / 160 = 1.5".
  for (const m of String(text).matchAll(/(?<![\d.])(\d+(?:\.\d+)?)\s*([×x*\/])\s*(\d+(?:\.\d+)?)(?:\s*([×x*\/])\s*(\d+(?:\.\d+)?))?\s*(?:=|≈|~)\s*(\d+(?:\.\d+)?)/g)) {
    const op = (a, o, b) => (o === '/' ? a / b : a * b);
    let v = op(Number(m[1]), m[2], Number(m[3]));
    if (m[4]) v = op(v, m[4], Number(m[5]));
    const got = Number(m[6]);
    if (!Number.isFinite(v) || !Number.isFinite(got) || v === 0) continue;
    // Rounding to an even box is allowed (+-2); otherwise within 2 %.
    if (!(near(got, v) || (Math.abs(got - v) <= 2.01 && got >= 20))) probs.push(`"${m[0]}": that is ${Math.round(v * 1000) / 1000}, not ${got}`);
  }
  return [...new Set(probs)].slice(0, 8);
}
// Links in an answer that no tool returned in this chat (made up) are removed; the person is told.
function unknownLinks(text, known) {
  const urls = [...new Set((String(text).match(/https?:\/\/[^\s)\]>"']+/g) || []).map(u => u.replace(/[.,;:]+$/, '')))];
  const base = u => u.replace(/^https?:\/\//, '').replace(/[#?].*$/, '').replace(/\/+$/, '').toLowerCase();
  const k = new Set([...known].map(base));
  return urls.filter(u => !k.has(base(u)) && ![...k].some(x => base(u).startsWith(`${x}/`)));
}
function stripLinks(text, bad) {
  let t = String(text);
  for (const u of bad) {
    const esc = u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    t = t.replace(new RegExp(`\\[([^\\]]*)\\]\\(${esc}[^)]*\\)`, 'g'), '$1').replace(new RegExp(`\\(?${esc}\\)?`, 'g'), '');
  }
  return t;
}
// Narration before the answer ("Let me ...", "I'll ...") is not part of it.
const CHATTER = /^(?:let me(?! know)|now let me|i already (?:see|have|know|checked|read)\b|now i need\b|i need (?:the|to)\b|this question (?:matches|fits|is about|asks)\b|i (?:don't|do not) have [^.]{0,60}\byet\b|i should (?:first|now)\b|i can see\b|i see that\b|i have (?:the|now|already|used|read|checked|found)\b|now i have\b|i found (?:that|the)\b|i('m| am) going to\b|next,? i\b|then i\b|i('ll| will) (?:compute|calculate|determine)\b|i found a (?:likely |possible )?match\b|i (?:don't|do not) have enough information to (?:create|make|plan|prepare)\b|the (?:\w+ )?skill (?:requires|was loaded)\b|i(?:'ve| have)? searched the\b|thank you for the (?:search )?results\b|here(?: is|'s) what to add\b|in the meantime,? here\b|now i('ll| will)|i('ll| will) (?:now |first |then |start|check|look|get|read|load|search|find|work|help|gather|begin|use|call|assess|review|analy[sz]e|examine|evaluate|go through|summari[sz]e)|i need to|first,? (?:i|let)|ok(?:ay)?[,.]|good[,.—]|great[,.]|alright)/i;
// Raw search output copied into the answer ("[3] cryoSPARC forum - title (date)", its link line, "cryoSPARC team #2
// (date): Hi @user ...", "Also found, not read:") is not part of it.
function dropToolEcho(text) {
  const lines = String(text).split('\n');
  const out = [];
  let echo = false;
  for (const l of lines) {
    if (/^\s*\[\d+\]\s+(?:cryoSPARC forum|cryoSPARC guide|cryoEM 101|RELION documentation)\s+-\s/.test(l) || /^\s*Also found, not read\b/.test(l)) { echo = true; continue; }
    if (/^\s*(?:Question|cryoSPARC team|accepted answer|reply)(?: #\d+)? \(\d{2}\/\d{2}\/\d{4}\)\s*:/.test(l)) { echo = true; continue; }
    if (echo && (/^\s*https?:\/\/\S+\s*$/.test(l) || /^\s*…\s*$/.test(l) || /^\s*-\s+(?:cryoSPARC forum|cryoSPARC guide|cryoEM 101|RELION documentation):/.test(l))) continue;
    if (echo && l.trim() && !/^\s*(?:[-*#|>]|\d+[.)])/.test(l) && !/^[A-Z*]/.test(l.trim())) continue; // the excerpt's run-on lines
    echo = false;
    out.push(l);
  }
  return out.join('\n');
}
function dropChatter(text) {
  const keep = [];
  // A "(Skill: ...)" label is its own paragraph, also when the model ran it into a sentence ("...for it.(Skill: x)It was...").
  const labelled = String(text || '').replace(/[ \t]*\**[ \t]*(\(Skill: [^)\n]{1,80}\))[ \t]*\**[ \t]*/g, '\n\n$1\n\n');
  const noButtons = dropToolEcho(labelled).split('\n').filter(l => !/^\s*(?:\[[^\]\n]{2,60}\](?!\()\s*){2,}$/.test(l)).join('\n'); // "[Yes, plan it] [No] [Cancel]"
  for (const p of noButtons.split(/\n{2,}/)) {
    const t = p.trim();
    if (!t) continue;
    const sk = /^\**\s*(\(Skill: [^)]+\))\s*\**$/.exec(t);
    const key = x => x.toLowerCase().replace(/[^a-z0-9]+/g, '');
    if (sk) { if (!keep.some(k => /^\(Skill: /.test(k.trim()) && key(k) === key(sk[1]))) keep.push(sk[1]); continue; } // once, plain
    if (t.length < 400 && !/\n\s*[-*|#\d]/.test(t) && CHATTER.test(t) && !/[.!?]\s+[A-Z]/.test(t.replace(/\.\.\.$/, ''))) continue; // a narration paragraph, anywhere
    // Narration sentences opening a paragraph that goes on with content: the sentences go, the content stays.
    let rest = t;
    for (let i = 0; i < 3; i++) {
      const m = /^(.+?[.!?:])\s+(?=[A-Z(*#\[])/.exec(rest); // a sentence ends at . ! ? : before a capital (not at 0.83)
      if (!m || !CHATTER.test(m[1])) break;
      rest = rest.slice(m[0].length);
    }
    if (rest !== t && !CHATTER.test(rest)) { keep.push(rest); continue; }
    if (rest !== t && CHATTER.test(rest) && rest.length < 200 && !/[.!?]\s+\S/.test(rest)) continue;
    keep.push(p);
  }
  // Talk about the answer itself ("in my previous answer I mentioned ...", "the system note") is not part of it.
  for (let i = keep.length - 1; i >= 0; i--) {
    const t = keep[i].trim();
    if (t.length < 600 && /\b(?:my previous answer|the previous answer|my earlier answer|the system note|this note|as noted by the system|I (?:also )?mentioned [^.]{0,80}\b(?:hypothetical|general statement|incorrectly|by mistake)|the skill (?:says|tells me|asks me)|so let me\b|(?:i|we) (?:do not|don't) need to search|no need to search)/i.test(t)) keep.splice(i, 1);
    else if (t.length < 400 && /\bI (?:do not|don't) need to (?:see|read|look at) (?:it|that|this)\b/i.test(t)) keep[i] = t.split(/(?<=[.!?])\s+(?=[A-Z*(])/).filter(x => !/\bI (?:do not|don't) need to (?:see|read|look at)\b/i.test(x)).join(' ');
    else if (/^[*_.\-–—]+$/.test(t)) keep.splice(i, 1);
    else if (/^(?:#+\s*|\*\*)[^\n]{0,40}\b(?:corrections?|additions?|update)s?\b[^\n]{0,40}(?:answer|above)[^\n]*$/i.test(t.split('\n')[0])) {
      // A section the model added after its own answer ("Corrections / additions to the answer above") repeats it: the
      // section goes, up to the next heading or Sources; paragraphs with links stay (they are the sources).
      keep[i] = '';
      for (let k = i + 1; k < keep.length && !/^\s*(?:#|\**\s*Sources\b)/i.test(keep[k]); k++) if (!/https?:\/\/|\]\(/.test(keep[k])) keep[k] = '';
    }
  }
  // The answer check's verdict on the answer ("No corrections needed to the answer above.", "The answer above stands.")
  // is about the answer, not part of it: never shown.
  const SELF_CHECK = new RegExp('^[*_]*(?:'
    // "No corrections needed to the answer above." / "There is nothing to correct in my answer."
    + '(?:there (?:is|are|were) )?(?:no|nothing)\\b[^.!?\\n]{0,40}\\b(?:correct\\w*|chang\\w*|amend\\w*|fix\\w*|updat\\w*|add\\w*)\\b[^.!?\\n]{0,40}\\b(?:the|my) (?:answer|reply)\\b'
    // "The answer above stands." / "My answer above is correct."
    + '|(?:the|my) (?:answer|reply)(?: given)?(?: above)? (?:stands|still (?:stands|holds)|holds|is (?:correct|unchanged|right|accurate|complete)|needs no|remains (?:correct|unchanged|valid))'
    // "Nothing in these pages contradicts the answer above." / "None of the pages read contradicts my answer."
    + '|(?:nothing|none) (?:in|of) (?:these|the|those)(?: \\w+)? (?:pages?|sources?|threads?|posts?)(?: read)? (?:contradicts?|changes?|conflicts? with)\\b[^.!?\\n]{0,40}\\b(?:answer|above)\\b'
    // "No correction is needed: the pages agree." / "Nothing to add."
    + '|(?:no|nothing)\\s+(?:further\\s+)?(?:corrections?|amendments?|additions?|changes?)?\\s*(?:is |are )?(?:needed|necessary|required|to (?:add|correct|change|amend))\\s*(?:[:;,\\u2013\\u2014-][^.!?\\n]{0,80}\\b(?:pages?|sources?|answer|forum|guide|search\\w*)\\b[^.!?\\n]*)?[.!]?\\s*$'
    + ')', 'i');
  // "Let me ..." / "Now I need ..." sentences anywhere (not "let me know") are narration.
  const NARR = /^(?:since you (?:did not|didn't|have not|haven't) (?:name|give|mention|provide)\b|since you (?:provided|gave|mentioned|named|asked)[^.!?]{0,120}\bI(?:'ll| will| can)\b|no (?:specific )?(?:job|project|workspace)[^.!?]{0,80}\b(?:so I|I(?:'ll| will))\b|I see (?:that )?you (?:mention|mentioned|asked|said|wrote)\b|let me(?! know)|now let me|now i need|i now have|i need to (?:check|get|find|read|look|search|load)|good\s*[—-]|great\s*[—-]|i('ll| will) (?:run|use|now|first|then|check|call|get|look|search|load|read|compute|calculate|determine|start|begin|gather|fetch|query|work out)\b)/i;
  for (let i = 0; i < keep.length; i++) {
    if (/^\s*(?:[|#]|```)/.test(keep[i])) continue;
    // Line by line (a sentence never runs into the next line), and never inside a list item: "I will run a second 2D"
    // in a plan's steps is the plan, not narration.
    const isNarr = s => NARR.test(s.trim()) || SELF_CHECK.test(s.trim()) || /^[^.!?]{0,60}\s[—–-]\s*let me(?! know)\b/i.test(s.trim()) || /^(?:the rules continue|the skill continues)\b/i.test(s.trim());
    const lines = keep[i].split('\n').map((line) => {
      if (/^\s*(?:[-*+]|\d+[.)])\s/.test(line)) return line;
      const parts = line.split(/(?<=[.!?](?:["”')]|[*_]{1,2})?)(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)[ \t]+(?=[A-Z])/);
      const left = parts.filter(x => !isNarr(x));
      if (left.length === parts.length) return line;
      return left.length ? left.join(' ') : null;
    });
    const joined = lines.filter(l => l !== null).join('\n');
    if (joined !== keep[i]) keep[i] = joined;
  }
  for (let i = keep.length - 1; i >= 0; i--) if (!keep[i].trim()) keep.splice(i, 1);
  dropRepeats(keep);
  oneClosingQuestion(keep);
  for (let i = keep.length - 1; i >= 0; i--) if (!keep[i].trim()) keep.splice(i, 1);
  dropRepeats(keep); // again: questions moved out of opening paragraphs can leave two that say the same
  for (let i = keep.length - 1; i >= 0; i--) if (!keep[i].trim()) keep.splice(i, 1);
  // Instructions meant for the AI, copied from a tool's text, are not part of the answer.
  for (let i = 0; i < keep.length; i++) keep[i] = keep[i].replace(/[^.\n]*(?:copy these numbers exactly|do not compute (?:other )?box|computed by MFF: copy)[^.\n]*\.?/gi, '').replace(/[ \t]+\n/g, '\n').trimEnd();
  // "(Skill: ...)" lines first.
  return [...keep.filter(k => /^\(Skill: /.test(k.trim())), ...keep.filter(k => !/^\(Skill: /.test(k.trim()))].join('\n\n');
}
// The same sentence said twice ("I can't find J12 ..." and later "I wasn't able to find J12 ..."): the later one goes.
// Prose and list items only; tables, headings and code stay as they are.
const FILLER = new Set("i i'm i've can't cannot couldn't could can not wasn't was were able to find found finding locate any a an the in of for on this that these your you it its is are be been there here which with and or so also however but".split(' '));
const sentenceKey = s => [...new Set(String(s).toLowerCase().replace(/[*_`]/g, '').replace(/[^a-z0-9'.]+/g, ' ').split(' ').map(w => w.replace(/^'+|'+$|\.+$/g, '')).filter(w => w && !FILLER.has(w)))];
const overlapOf = (k, x) => { const X = new Set(x); return k.filter(w => X.has(w)).length / Math.max(1, Math.min(k.length, x.length)); };
function sameSentence(a, b) {
  if (a.length < 3 || b.length < 3) return false;
  const B = new Set(b);
  const both = a.filter(w => B.has(w)).length;
  return both / (a.length + b.length - both) >= 0.8;
}
function dropRepeats(keep) {
  // Before the first heading, list or table: an opening paragraph that says mostly the same as an earlier one goes
  // (drafts of several rounds: "I found a failed job (J300) but it is not an Extract job" three times).
  const firstBlock = keep.findIndex(t => /^\s*(?:[|#]|```|\*\*[^*\n]{1,60}\*\*:?\s*$)/.test(t));
  const pre = [];
  const preIds = [];
  const items = [];
  const overlap = (k, x) => { const X = new Set(x); return k.filter(w => X.has(w)).length / Math.max(1, Math.min(k.length, x.length)); };
  for (let i = 0; i < (firstBlock < 0 ? keep.length : firstBlock); i++) {
    const t = keep[i].trim();
    // A list of the same items as an earlier one (the same jobs listed twice) goes.
    if (/^\s*(?:[-*]|\d+[.)])\s/.test(t)) {
      const ks = t.split('\n').filter(l => /^\s*(?:[-*]|\d+[.)])\s/.test(l)).map(l => sentenceKey(l));
      if (ks.length && items.length && ks.every(k => k.length >= 3 && items.some(x => overlap(k, x) >= 0.6))) {
        keep[i] = '';
        const j = [...keep.keys()].slice(0, i).reverse().find(x => keep[x].trim());
        if (j !== undefined && /:\s*$/.test(keep[j]) && !/\n/.test(keep[j].trim())) keep[j] = keep[j].replace(/:\s*$/, '.');
      }
      else items.push(...ks);
      continue;
    }
    if (!t || t.length > 500 || /^\(Skill: /.test(t) || /\n/.test(t) || /\?/.test(t) || i === keep.length - 1) continue;
    const k = sentenceKey(t.split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z])/)[0]);
    const all = sentenceKey(t);
    const ids = (t.match(/\bJ\d+\b/g) || []).join(' ');
    const neg = /\b(?:not|no|neither|didn't|did not|don't|do not|cannot|can't)\b/i.test(t);
    const same = pre.some(x => { const X = new Set(x); const both = k.filter(w => X.has(w)).length; return k.length >= 4 && both / k.length >= 0.5; })
      || (ids && neg && preIds.some(x => x.neg && ids.split(' ').some(id => x.ids.includes(id))));
    preIds.push({ ids, neg });
    if (same) {
      // Only what was said before goes: a sentence with something new ("It ran in about 2 minutes.") stays.
      const said = new Set(pre.flat());
      const left = t.split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/).filter((x) => {
        const kx = sentenceKey(x);
        return kx.length >= 3 && kx.filter(w => said.has(w)).length / kx.length < 0.6;
      });
      keep[i] = left.join(' ');
      if (left.length) pre.push(sentenceKey(keep[i]));
    } else pre.push(all);
  }
  // A list later in the answer with the same items as an earlier one (the causes listed twice) goes.
  const listKeys = [];
  for (let i = 0; i < keep.length; i++) {
    const t = keep[i].trim();
    if (!/^\s*(?:[-*]|\d+[.)])\s/.test(t) || /https?:\/\/|\]\(/.test(t)) continue;
    const ks = t.split('\n').filter(l => /^\s*(?:[-*]|\d+[.)])\s/.test(l)).map(l => sentenceKey(l.replace(/\s[—–-]\s.*$/, '')));
    if (ks.length >= 2 && listKeys.length && ks.filter(k => k.length >= 2 && listKeys.some(x => overlapOf(k, x) >= 0.6)).length >= Math.ceil(ks.length * 0.75)) { keep[i] = ''; continue; }
    listKeys.push(...ks);
  }
  const seen = [];
  for (let i = 0; i < keep.length; i++) {
    if (/^\s*(?:[|#]|```|\(Skill: )/.test(keep[i])) continue;
    const lines = keep[i].split('\n').map((line) => {
      const lead = /^(\s*(?:[-*]|\d+[.)])\s+)?/.exec(line)[0];
      const parts = line.slice(lead.length).split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/);
      const left = parts.filter((sent) => {
        const k = sentenceKey(sent);
        if (seen.some(x => sameSentence(k, x))) return false;
        if (k.length >= 3) seen.push(k);
        return true;
      });
      if (left.length === parts.length) return line;
      return left.length ? lead + left.join(' ') : null;
    });
    keep[i] = lines.filter(l => l !== null).join('\n');
  }
}
// One closing question: with two or more questions at the end ("Would you like me to plan it? Shall I also look at
// the GPUs?"), only the first stays.
function oneClosingQuestion(keep) {
  // Questions to the person as paragraphs of their own, anywhere ("Could you tell me which project?" ... "Which
  // project and job?"): one stays, at the end.
  const isAsk = t => !/^\s*(?:[|#]|```|\(Skill: )/.test(t) && (
    (!/\n/.test(t) && t.length < 320 && /\?\s*(?:\([^)]*\))?[*_]*$/.test(t) && !/[.!:]\s+[A-Z]/.test(t.replace(/\([^)]*\)/g, '')))
    || (/^[^\n]{0,240}\b(?:(?:could|can|would) you (?:tell|share|give|confirm|let me know)|tell me|let me know|send me)\b[^\n]*[:?]\s*\n(?:\s*(?:[-*]|\d+[.)])\s[^\n]*\n?)+$/i.test(t)));
  const forJob = t => /\b(?:project|workspace|job|dataset)\b/i.test(t);
  // "Could you share:" and the list under it in the next paragraph are one request.
  for (let i = keep.length - 2; i >= 0; i--) {
    if (/\b(?:(?:could|can|would) you [^.?!\n]{0,40}|tell me|let me know|send me|share)\s*:\s*$/i.test(keep[i]) && /^\s*(?:[-*]|\d+[.)])\s/.test(keep[i + 1])) keep.splice(i, 2, `${keep[i].trimEnd()}\n${keep[i + 1].trim()}`);
  }
  const found = [];
  for (let i = 0; i < keep.length; i++) {
    const t = keep[i].trim();
    if (isAsk(t)) { found.push(t); keep[i] = ''; continue; }
    // A request for the project or job inside a prose paragraph that is not the last one: the sentence moves to the end.
    if (i < keep.length - 1 && !/\n/.test(t) && !/^\s*(?:[|#>]|```|\(Skill: |[-*]\s|\d+[.)]\s)/.test(t)) {
      const parts = t.split(/(?<=[.!?](?:["”')]|[*_]{1,2})?)(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/);
      const isQ = x => /\?[*_)]*$/.test(x.trim()) && forJob(t) && /\b(?:could|can|would) you|\bwhich\b|\bplease\b|\bdo you (?:have|know)\b/i.test(x);
      // A sentence that goes on from the question ("Or, if you can name the motion job, ...") moves with it.
      const ask = [];
      parts.forEach((x, k) => { if (isQ(x) || (k && ask.includes(parts[k - 1]) && /^[*_]*(?:or|otherwise|alternatively)\b/i.test(x.trim()))) ask.push(x); });
      if (ask.length) {
        found.push(ask.join(' '));
        // "..., but I need to know which project ..." before the question goes with it.
        const rest = parts.filter(x => !ask.includes(x) && !/\bI (?:need|would need) (?:to know |to see )?(?:the |your |which )/i.test(x));
        // A question that leads into what follows ("... which job you mean? For example:" and a list) stays where it is.
        if (rest.length && /:[*_]*$/.test(rest[rest.length - 1].trim())) { found.pop(); continue; }
        keep[i] = rest.join(' ');
      }
    }
  }
  if (found.length) {
    const pick = found.find(forJob) || found[found.length - 1];
    keep.push(pick);
  }
  // With a closing question, other requests for the project or job ("Please provide the project ...", "Once you share
  // the project and job, I can ...", "so I asked you for ...") are said already.
  const lastQ = keep.length && (/\?[*_)]*\s*(?:\([^)]*\))?$/.test(keep[keep.length - 1].trim()) || isAsk(keep[keep.length - 1].trim())) && forJob(keep[keep.length - 1]);
  if (lastQ) {
    const REQ = /^(?:if you(?:'re| are) not sure (?:of|about) the (?:exact )?(?:job|project)\b|reply with your\b|without (?:it|that|this|them)\b|then I can\b|(?:just )?tell me (?:the|which|your)\b|that will let me\b|if you(?:'d| would) like me to (?:look|check|read|diagnose)\b|or,? if you have\b|what would you like (?:me )?to do\b|send me the\b|(?:for example|e\.g\.)[^.]{0,40}\b[PJ]\d+\b|[^.?!]{0,40}\bonce you (?:give|share|tell|send)\b|or,? if you(?:'re| are) not sure\b|please (?:provide|tell|share|give|send)|to diagnose your specific job,? please|if (?:you (?:can |could )?(?:share|provide|give|tell|send)|the failing job is elsewhere)|once (?:you share|you tell|you give|I have (?:that|it|the))|I can then\b|[^.?!]{0,80}\bso I (?:asked|have asked) you\b)/i;
    const isReq = x => REQ.test(x.replace(/^[*_]+/, '').trim()) && (forJob(x) || /^(?:once|without (?:it|that|this|them)|I can then|then I can|or,? if|for example|e\.g\.|what would you like|that will let me)|\bonce you\b/i.test(x.trim()));
    for (let i = 0; i < keep.length - 1; i++) {
      if (/^\s*(?:[|#>]|```)/.test(keep[i])) continue;
      // A list item that is only such a request ("- Send me the project and job ID ...") goes.
      if (/\n|^\s*(?:[-*]|\d+[.)])\s/.test(keep[i])) {
        keep[i] = keep[i].split('\n').filter(l => !(/^\s*(?:[-*]|\d+[.)])\s/.test(l) && isReq(l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '')))).join('\n');
        continue;
      }
      const parts = keep[i].split(/(?<=[.!?](?:["”')]|[*_]{1,2})?)(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/);
      const left = parts.filter(x => !(REQ.test(x.replace(/^[*_]+/, '').trim()) && (forJob(x) || /^(?:once|without (?:it|that|this|them)|I can then|then I can|or,? if|for example|e\.g\.|what would you like|that will let me)|\bonce you\b/i.test(x.trim())))
        && !/^\((?:for example|e\.g\.)[^)]*\)\.?$/i.test(x.trim()));
      if (left.length !== parts.length) keep[i] = left.join(' ');
    }
  }
  for (let k = keep.length - 1; k >= 0; k--) if (!keep[k].trim()) keep.splice(k, 1);
  // In a Sources part, an entry that names the forum, the guide or a website but gives no link was not read: it goes.
  let inSources = false;
  for (let i = 0; i < keep.length; i++) {
    if (/^\s*(?:#+\s*)?\**\s*Sources\b/i.test(keep[i])) inSources = true;
    else if (/^\s*#/.test(keep[i])) inSources = false;
    if (!inSources) continue;
    // An entry without a link that is not the facility's own rules or a record (a page named but not linked, or what
    // is left of one after its link was removed: "*Link:*", "*What it says:* ...") goes.
    keep[i] = keep[i].split('\n').filter(l => !(/^\s*(?:[-*]|\d+[.)])\s/.test(l) && !/https?:\/\/|\]\(/.test(l) && !/\b(?:skill|rules|notes|tool|record|records|facility|import|collection document)\b/i.test(l))).join('\n');
  }
  // Sources: bare links without a title go; several Sources parts become one, after the answer (before the closing
  // question).
  const isSrcHead = t => /^\s*(?:#+\s*)?\**\s*Sources(?: read for this answer)?\s*:?\s*\**:?\s*$/i.test(t.split('\n')[0]);
  for (let k = 0; k < keep.length; k++) keep[k] = keep[k].split('\n').filter(l => !/^\s*[-*]\s*(?:\**Link\**:?\s*)?<?https?:\/\/\S+>?\s*$/.test(l)).join('\n');
  const srcItems = [];
  // A stray list of source links in the middle (every item starts with a link) joins the Sources.
  if (keep.some(isSrcHead)) {
    for (let k = keep.length - 1; k >= 0; k--) {
      const ls = keep[k].split('\n').filter(l => l.trim());
      if (ls.length && ls.every(l => /^\s*[-*]\s+\[[^\]]+\]\(https?:\/\//.test(l)) && !(k > 0 && isSrcHead(keep[k - 1]))) { srcItems.unshift(...ls); keep.splice(k, 1); }
    }
  }
  for (let k = keep.length - 1; k >= 0; k--) {
    if (!isSrcHead(keep[k])) continue;
    const rest = keep[k].split('\n').slice(1).filter(l => l.trim());
    const next = keep[k + 1] && /^\s*(?:[-*]|\d+[.)])\s/.test(keep[k + 1]) ? keep[k + 1].split('\n') : [];
    if (!rest.length && !next.length) continue;
    srcItems.unshift(...rest, ...next);
    keep.splice(k, next.length ? 2 : 1);
  }
  if (srcItems.length) {
    const lastIsAsk = keep.length && (/\?[*_)]*\s*(?:\([^)]*\))?$/.test(keep[keep.length - 1].trim()) || isAsk(keep[keep.length - 1].trim()));
    keep.splice(lastIsAsk ? keep.length - 1 : keep.length, 0, `**Sources:**\n${[...new Set(srcItems)].join('\n')}`);
  }
  // "**Sources:** the facility's rules" (a Sources line with no link) goes; one that names the job records the answer
  // read ("the job's records (J165's errors, J164's output images)") stays.
  for (let k = keep.length - 1; k >= 0; k--) if (/^\s*\**\s*Sources:?\s*\**:?\s+\S[^\n]*$/i.test(keep[k]) && !/https?:\/\/|\]\(/.test(keep[k]) && !/\b[JP]\d+\b|\brecords?\b/.test(keep[k])) keep.splice(k, 1);
  // A "Sources" heading followed by no link: it goes.
  for (let k = keep.length - 1; k >= 0; k--) {
    if (/^\s*(?:#+\s*)?\**\s*Sources\b[^\n]*$/i.test(keep[k]) && !/https?:\/\/|\]\(/.test(keep[k + 1] || '') && !/\b[JP]\d+\b|\brecords?\b/.test(keep[k])) keep.splice(k, 1);
  }
  // A heading with nothing under it ("**What to add**" and then the next heading) goes.
  // Levels: # 1 to #### 4, a bold line 5; a heading followed by one of the same or a higher level is empty.
  const level = (t) => { const x = String(t || '').trim(); const m = /^(#{1,4})\s+[^\n]+$/.exec(x); return m ? m[1].length : /^\*\*[^*\n]{1,60}\*\*:?$/.test(x) ? 5 : /^\**\s*Sources\b/i.test(x) ? 2 : 0; };
  for (let k = keep.length - 1; k >= 0; k--) {
    const lv = level(keep[k]);
    if (!lv || /^\**\s*Sources\b/i.test(keep[k].trim()) || /\d/.test(keep[k]) || keep[k].trim().split(/\s+/).length > 7) continue;
    const next = k === keep.length - 1 ? 1 : level(keep[k + 1]);
    if (next && next <= lv) keep.splice(k, 1);
  }
  let asked = false;
  for (let i = keep.length - 1; i >= 0 && i >= keep.length - 3; i--) {
    const t = keep[i].trim();
    if (/^\s*(?:[|#]|```|\(Skill: )/.test(t) || /\n/.test(t)) break;
    const parts = t.split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/);
    let j = parts.length - 1;
    while (j >= 0 && /\?[*_)]*$/.test(parts[j].trim())) j--;
    const qs = parts.length - 1 - j; // questions at the end of this paragraph
    if (!qs) break;
    if (j >= 0 || t.length > 400) { // the paragraph has other sentences: its trailing questions are the end
      const first = parts.slice(0, j + 1).concat(parts[j + 1]);
      keep[i] = first.join(' ');
      if (asked) keep.splice(i + 1, keep.length - i - 1);
      return;
    }
    // A paragraph of questions only: keep its first; earlier closing paragraphs may hold an earlier one.
    keep[i] = parts[0];
    if (asked) keep.splice(i + 1, 1);
    asked = true;
  }
}
// Better / worse between two resolutions (a smaller number in A is better): a word that says the opposite of the numbers
// is corrected in place ("3.15 A ... slightly worse than J51's 3.20 A" -> "slightly better than").
const RES = '(\\d+(?:\\.\\d+)?)\\s*(?:Å|A\\b)(?!\\s*\\/\\s*px|\\s*²|2)';
const BETTER = { better: 'worse', worse: 'better', finer: 'coarser', coarser: 'finer' };
function fixResolutionWords(text) {
  const unit = line => line.split(/(?<=[.!?;])\s+(?=[A-Z*(])/);
  return String(text).split('\n').map((line) => {
    // A table row is one unit; prose is split into sentences.
    const parts = /^\s*\|/.test(line) ? [line] : unit(line);
    return parts.map((sent) => {
      let t = sent;
      // "A ... better/worse/finer/coarser [resolution] than ... B"
      t = t.replace(new RegExp(`${RES}([^.!?\\n]{0,120}?)\\b(better|worse|finer|coarser)\\b((?:\\s+resolution)?\\s+than\\b(?:(?!\\d+(?:\\.\\d+)?\\s*(?:Å|A\\b))[^.!?\\n]){0,40}?)${RES}`, 'gi'),
        (m, a, mid, word, rest, b) => {
          const A = Number(a); const B = Number(b);
          if (A === B || /nyquist|pixel|b-factor/i.test(mid)) return m;
          const good = /better|finer/i.test(word) ? A < B : A > B;
          if (good) return m;
          const w = BETTER[word.toLowerCase()];
          return m.replace(new RegExp(`\\b${word}\\b`), word[0] === word[0].toUpperCase() ? w[0].toUpperCase() + w.slice(1) : w);
        });
      // "improved from B to A" / "worsened from B to A"
      t = t.replace(new RegExp(`\\b(improved|improvement|got better|worsened|got worse|dropped|degraded)\\b([^.!?\\n\\d]{0,30}?)\\bfrom\\s+${RES}\\s+to\\s+${RES}`, 'gi'),
        (m, word, mid, b, a) => {
          const A = Number(a); const B = Number(b);
          const up = /improv|better/i.test(word);
          if (A === B || (up ? A < B : A > B)) return m;
          return m.replace(word, up ? 'went from' : 'improved').replace(/^went from([^\n]*?)from/, 'went$1from');
        });
      return t;
    }).join(/^\s*\|/.test(line) ? '' : ' ');
  }).join('\n');
}
// Internal tool and file names never reach the person ("check the queue message in cryosparc_job_details").
const TOOL_WORDS = {
  cryosparc_job_details: "the job's details", cryosparc_job_results: "the job's results", cryosparc_jobs: 'the job list',
  cryosparc_my_jobs: 'your recent jobs', cryosparc_exposure_failures: 'the check of failed micrographs', cryosparc_projects: 'your projects', cryosparc_project_summary: 'the project summary', cryoem_methods_facts: 'the experiment records', cryosparc_job_chain: 'the cryoSPARC job records', slurm_cluster: 'the cluster status',
  abcfold_jobs: 'your ABCFold jobs', abcfold_job_diagnosis: "the job's diagnosis",
  cryoem_box_plan: 'the box plan', cryoem_search: 'a search of the cryoSPARC forum and guide', cryoem_microscope: 'the microscope records',
  cryoem_camera: 'the camera records', rawdata_datasets: 'your datasets', read_skill_file: 'the AI\'s notes', load_skill: 'the AI\'s notes',
  'processing-rules.md': 'the facility\'s processing notes'
};
function hideToolNames(text, names) {
  const all = [...new Set([...Object.keys(TOOL_WORDS), ...(names || [])])].filter(n => /_|\.md$/.test(n));
  let t = String(text);
  for (const n of all.sort((a, b) => b.length - a.length)) {
    const esc = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // "the diagnostic tool cryosparc_x": the name goes, the words before it already say what it is
    t = t.replace(new RegExp(`\\b(tool|tools|function|check|command)\\s+(?:\`${esc}\`|${esc})(?![\\w-])`, 'g'), '$1');
    const say = TOOL_WORDS[n] || 'the AI\'s tools';
    t = t.replace(new RegExp(`\`${esc}\``, 'g'), say).replace(new RegExp(`(?<![\\w/.-])${esc}(?![\\w-])`, 'g'), say);
  }
  // "with the AI's tools / your recent jobs" leftovers such as "(the job list / the job's details)" read fine; "the the" does not.
  return t.replace(/\bthe the\b/gi, 'the').replace(/\b(?:in|from|with) the AI's notes\b/g, 'in the AI\'s notes');
}
// Takes out of one line of an answer what a check found unsupported, never more than needed: a part can be shortened
// (fix returns the shorter sentence) or goes as a whole sentence; a list item keeps its bullet, and an item whose first
// sentence goes is dropped whole (the rest would hang on nothing). Returns the line, '' or null (the line goes).
const SENT_SPLIT = /(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(\[])/;
function dropSentences(line, bad, fix) {
  const lead = /^(\s*(?:[-*]|\d+[.)])\s+)?/.exec(line)[0];
  const parts = line.slice(lead.length).split(SENT_SPLIT);
  const kept = [];
  for (let i = 0; i < parts.length; i++) {
    if (!bad(parts[i])) { kept.push(parts[i]); continue; }
    const shorter = fix ? fix(parts[i]) : null;
    if (shorter && !bad(shorter)) { kept.push(shorter); continue; }
    if (lead && i === 0) return null;
  }
  if (!kept.length) return lead ? null : '';
  return lead + kept.join(' ');
}
// The numbers written in a sentence ("353,564", "0.47 M" as written), for percentages worked out from them.
const numsIn = s => [...String(s).matchAll(/(?<![\w.])(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)(?![\d%])/g)].map(m => Number(m[1].replace(/,/g, ''))).filter(n => n > 0);
// A percentage that is the share of one number of the sentence in another (or its rest), within half a point.
function pctFromSentence(sent, pct) {
  const ns = numsIn(sent.replace(/~?\s*\d+(?:\.\d+)?\s*%/g, ' '));
  for (const a of ns) for (const b of ns) if (a < b && (Math.abs(100 * a / b - pct) <= 0.6 || Math.abs(100 - 100 * a / b - pct) <= 0.6)) return true;
  return false;
}
// The sentence without the part that holds what is unsupported: a bracket, a dash clause or a comma clause that holds
// it, when what is left still reads as a sentence; null when no such part.
function withoutPart(sent, re) {
  const tries = [
    s => s.replace(/\s*\([^()]*\)/g, m => (re.test(m) ? '' : m)),
    s => s.replace(/\s[—–-]\s[^—–.!?]*?(?=\s[—–-]\s|[.!?]?$)/g, m => (re.test(m) ? '' : m)),
    s => s.replace(/,\s[^,;.!?]*?(?=[,;]|[.!?]?$)/g, m => (re.test(m) ? '' : m))
  ];
  for (const t of tries) {
    const out = t(sent).replace(/\s+([.,;!?])/g, '$1').trim();
    if (out !== sent && !re.test(out) && out.replace(/[*_]/g, '').length >= 20) return /[.!?]["”*_)]*$/.test(out) ? out : `${out.replace(/[,;:]$/, '')}.`;
  }
  return null;
}
// Numbers that need a source: a percentage, or a status or message text quoted as what cryoSPARC "says", that is in
// nothing read for this answer. The sentence (or, after a dash, the clause) goes.
const nrm = s => String(s).toLowerCase().replace(/[‘’“”"'`]/g, '').replace(/\s+/g, ' ');
// The first quotation in a sentence given as a message, status or log text ('the log says "Job is unresponsive"'):
// quote marks are paired from the left, so the text between two code spans is never taken for one.
const STATUS_WORD = /\b(?:queue message|status|message|log|error|says?|shows?|reads?|reports?|displays?)\b[^.!?\n|]{0,40}$/i;
function quotedStatus(sent) {
  let outside = '';
  let last = 0;
  for (const m of String(sent).matchAll(/"([^"\n|]{1,200})"|“([^”\n|]{1,200})”|`([^`\n|]{1,200})`/g)) {
    outside += sent.slice(last, m.index);
    last = m.index + m[0].length;
    const q = m[1] || m[2] || m[3];
    if (q.length >= 3 && q.length <= 60 && /[a-z]\s+[a-z]/i.test(q) && STATUS_WORD.test(outside.slice(-60))) return q;
    outside += ' ';
  }
  return null;
}
function unsourcedClaims(text, sources, records) {
  const hay = nrm(sources.join(' \n '));
  // A status or message quoted as what cryoSPARC shows must be in a record (job details, job lists), not only in a page;
  // a sentence that names the page ("the forum thread says ...") may quote the page.
  const recHay = nrm((records || sources).join(' \n '));
  const removed = [];
  const out = String(text).split('\n').map((line) => {
    // A table row: a cell's sentence quoting a status no source has goes (the cell stays).
    if (/^\s*\|/.test(line) && !/^\s*\|[\s:|-]+$/.test(line)) {
      return line.split('|').map((c) => {
        const sents = c.split(/(?<=[.!?;])\s+/);
        const left = sents.filter((x) => { const q = quotedStatus(x); if (q && !(/\b(?:forum|guide|thread|post|page)\b/i.test(x) ? hay : recHay).includes(nrm(q))) { removed.push(q); return false; } return true; });
        return left.length === sents.length ? c : ` ${left.join(' ').trim()} `;
      }).join('|');
    }
    if (/^\s*(?:\||```|>)/.test(line)) return line;
    // A percentage in no source and not the share of two numbers of its own sentence; a message quoted as cryoSPARC's words
    // that no record has (a page may be quoted when the sentence names it).
    const badPct = sent => [...sent.matchAll(/~?\s*(\d+(?:\.\d+)?)\s*%/g)].filter(m => !new RegExp(`(?<![\\d.])${m[1].replace('.', '\\.')}\\s*(?:%|percent)`).test(hay) && !pctFromSentence(sent, Number(m[1])));
    // A message given as an example ("errors like ...", "if the error mentions ...") may come from any page or skill read;
    // one said to be in this person's job or log must be in a record.
    const GENERIC = /\b(?:forum|guide|thread|post|page|skill|like|such as|e\.g\.|for example|for instance|typically|usually|would|could|if (?:the|it|its|you)|whether|mentions?)\b/i;
    const badQuote = (sent) => { const q = quotedStatus(sent); return q && !(GENERIC.test(sent) ? hay : recHay).includes(nrm(q)) ? q : null; };
    return dropSentences(line, (sent) => {
      const p = badPct(sent);
      const q = badQuote(sent);
      if (p.length) removed.push(...p.map(m => m[0].trim()));
      if (q) removed.push(q);
      return Boolean(p.length || q);
    }, (sent) => {
      if (badQuote(sent)) return null;
      const nums = badPct(sent).map(m => m[1].replace('.', '\\.'));
      return withoutPart(sent, new RegExp(`(?<![\\d.])(?:${nums.join('|')})\\s*%`));
    });
  }).filter(l => l !== null).join('\n');
  return { text: out, removed };
}
// "No Fourier crop was used" when the job records show one (J40: box 600 cropped to 300): the claim goes.
const NO_CROP = /\b(?:no (?:Fourier[- ])?crop(?:ping)? (?:was |is |has been )?(?:used|applied|done)|without (?:a |any )?(?:Fourier[- ])?crop|(?:were|was|are|is) not (?:Fourier[- ])?cropped|not (?:Fourier[- ])?cropped|micrograph pixel ?= ?particle pixel)\b/i;
function noCropClaims(text, sources) {
  const m = sources.map(String).join('\n').match(/extracted in (J\d+) with box (\d+) px[^\n]*?Fourier crop to (\d+) px|Extraction: box (\d+) px, Fourier crop (\d+)/);
  if (!m) return { text, fact: null };
  const fact = m[1] ? `${m[1]}: box ${m[2]} px cropped to ${m[3]} px` : `box ${m[4]} px cropped to ${m[5]} px`;
  let hit = false;
  const out = String(text).split('\n').map((line) => {
    if (!NO_CROP.test(line)) return line;
    hit = true;
    if (/^\s*\|/.test(line)) return line.split('|').map(c => (NO_CROP.test(c) ? c.split(/(?<=[.;])\s+/).filter(x => !NO_CROP.test(x)).join(' ').replace(/\s*\([^)]*=\s*[^)]*\)/, '') || ' ' : c)).join('|');
    const lead = /^(\s*(?:[-*]|\d+[.)])\s+)?/.exec(line)[0];
    const kept = line.slice(lead.length).split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/).filter(x => !NO_CROP.test(x));
    return kept.length ? lead + kept.join(' ') : null;
  }).filter(l => l !== null).join('\n');
  return { text: hit ? out : text, fact: hit ? fact : null };
}
// Fixes that need the cryoSPARC command line or database (cryosparcm, icli, clear_job, db.jobs.find): for the facility.
// For a person below the advanced level they are replaced by "ask the facility".
const ADMIN_FIX = /\b(?:cryosparcm|icli|db\.jobs|clear_job|mongo(?:sh|db)?|cli\.\w+\(|scontrol|sacctmgr|scancel)\b|`[^`]*(?:cryosparcm|db\.|clear_job)[^`]*`/i;
function adminFixesOut(text) {
  let hit = false;
  const out = String(text).split('\n').map((line) => {
    if (!ADMIN_FIX.test(line)) return line;
    hit = true;
    if (/^\s*(?:\||```)/.test(line)) return null;
    const lead = /^(\s*(?:[-*]|\d+[.)])\s+)?/.exec(line)[0];
    const kept = line.slice(lead.length).split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/).filter(x => !ADMIN_FIX.test(x));
    return kept.length ? lead + kept.join(' ') : null;
  }).filter(l => l !== null).join('\n').replace(/```[^`]*```/g, m => (ADMIN_FIX.test(m) ? '' : m));
  return hit ? `${out.trimEnd()}\n\nA job that stays stuck can be checked and cleared by the facility: ask them.` : text;
}
// A list pasted from a page read (a guide's generic pipeline "1. Import Movies ... 13. Local resolution estimation",
// often with the excerpt's "…" between parts): it goes. A lone "…" line goes too.
function leakedLists(text, sources) {
  const hay = ` ${String(sources.join(' \n ')).toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `;
  const paras = String(text).split(/\n{2,}/);
  const out = paras.map((p) => {
    const lines = p.split('\n').filter(l => l.trim() && !/^\s*…\s*$/.test(l));
    const items = lines.filter(l => /^\s*(?:[-*]|\d+[.)])\s/.test(l));
    if (items.length < 4 || items.length < lines.length - 1) return p.split('\n').filter(l => !/^\s*…\s*$/.test(l)).join('\n');
    const plain = items.map(l => l.replace(/^\s*(?:[-*]|\d+[.)])\s+/, '').replace(/[*_`]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim());
    const found = plain.filter(x => x.length >= 4 && hay.includes(` ${x} `)).length;
    return found >= Math.ceil(items.length * 0.8) && !/\*\*|\]\(/.test(p) ? '' : p;
  });
  return out.filter(p => p.trim()).join('\n\n');
}
// "Outputs present: J6 through J123" or "the whole chain" when the cryoSPARC summary lists jobs whose outputs are
// gone: a range over a gone job gets the exception named after it, and a "whole chain / everything else" claim about
// present files is replaced by the summary's own list of the best map's usable jobs.
const JOB_LIST = s => (String(s || '').match(/\bJ\d+\b/g) || []);
function goneOf(sources) {
  const gone = new Set();
  let usable = null;
  for (const src of sources) {
    const t = String(src);
    for (const m of t.matchAll(/(?:cleared \(ran, results gone\)|Completed with outputs gone|outputs gone or cleared):\s*([^.\n]*)/g)) JOB_LIST(m[1]).forEach(j => gone.add(j));
    const u = /usable as inputs \(outputs present\):\s*([^;.\n]*)/.exec(t);
    if (u && JOB_LIST(u[1]).length) usable = JOB_LIST(u[1]);
  }
  return { gone, usable };
}
const PRESENT = /\b(?:present|usable|intact|available|on disk|still there|can be used|reusable)\b/i;
const WHOLE = /\b(?:(?:the )?(?:whole|entire|full|complete) (?:main )?(?:chain|pipeline|workspace)|everything else|all (?:the )?(?:other|remaining|rest)(?: jobs)?|all the rest|the rest of the (?:jobs|chain))\b/i;
const RANGE = /\bJ(\d+)\s*(?:through|thru|to|up to|until|till|–|—|-|\.\.\.?|…)\s*J(\d+)\b/gi;
function goneRanges(text, sources) {
  const { gone, usable } = goneOf(sources);
  if (!gone.size) return String(text);
  const goneNums = [...gone].map(j => Number(j.slice(1))).sort((x, y) => x - y);
  return String(text).split('\n').map((line) => {
    const lead = (/^\s*(?:[-*]|\d+[.)])?\s*(?:\*\*[^*\n]+\*\*:?\s*)?/.exec(line) || [''])[0];
    const head = lead.replace(/[*_]/g, '');
    const parts = line.slice(lead.length).split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/);
    const fixed = parts.map((x) => {
      if (!PRESENT.test(`${head} ${x}`)) return x;
      if (WHOLE.test(x) && usable) {
        return head.trim() ? `on the best map's chain, ${usable.join(', ')} (outputs gone: ${[...gone].join(', ')}).`
          : `Usable as inputs on the best map's chain (outputs present): ${usable.join(', ')}; outputs gone: ${[...gone].join(', ')}.`;
      }
      return x.replace(RANGE, (m, a, b2) => {
        const lo = Math.min(Number(a), Number(b2));
        const hi = Math.max(Number(a), Number(b2));
        const inside = goneNums.filter(n => n >= lo && n <= hi).map(n => `J${n}`).filter(j => !new RegExp(`\\b${j}\\b`).test(x));
        return inside.length ? `${m} (except ${inside.join(', ')}, whose outputs are gone)` : m;
      });
    });
    return lead + fixed.join(' ');
  }).join('\n');
}
// "from J52 or J51" when the person named J52: the named job.
function namedJob(text, question, sources) {
  const named = new Set(String(question || '').toUpperCase().match(/\bJ\d+\b/g) || []);
  if (!named.size) return text;
  // A job a tool result of this answer names (the named job's real input, J164 for J165) is a fact: never replaced.
  const real = new Set(String((sources || []).join('\n')).toUpperCase().match(/\bJ\d+\b/g) || []);
  let t = String(text).replace(/\b(J\d+)\s+or\s+(J\d+)\b/g, (m, a, b) => (named.has(a) && !named.has(b) && !real.has(b) ? a : named.has(b) && !named.has(a) && !real.has(a) ? b : m));
  // One job named: the next job's inputs ("particles from J51 and the volume from J51") are that job's.
  if (named.size === 1) {
    const [only] = [...named];
    t = t.replace(/\b((?:particles|volume|map|mask)s?(?: and (?:the )?(?:particles|volume|map))? from )(J\d+)((?: and (?:the )?(?:particles|volume|map) from )(J\d+))?/gi,
      (m, a, j1, rest, j2) => (real.has(j1) || (j2 && real.has(j2)) ? m : `${a}${only}${rest ? rest.replace(j2, only) : ''}`));
  }
  return t;
}
// Numbered lists that lost an item keep counting from 1.
function renumber(text) {
  return String(text).split(/\n{2,}/).map((p) => {
    const lines = p.split('\n');
    if (!lines.every(l => !l.trim() || /^\s*\d+[.)]\s/.test(l) || /^\s{2,}/.test(l) || /^\s*[^\d\s]/.test(l))) return p;
    let k = 0;
    const nums = lines.filter(l => /^\d+[.)]\s/.test(l));
    if (nums.length < 2) return p;
    return lines.map(l => (/^\d+[.)]\s/.test(l) ? l.replace(/^\d+/, () => String(++k)) : l)).join('\n');
  }).join('\n\n');
}
// Quotations in an answer that are not in what was read (pages, tool results, the person's words) in this answer.
// A quotation counts as found when about three quarters of its word triples are in what was read (small differences
// such as GB/GiB or the kind of quote mark are allowed; a made-up quotation shares few).
const qwords = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
function unreadQuotes(text, sources) {
  const hay = ` ${qwords(sources.join(' \n ')).join(' ')} `;
  const found = (q) => {
    const w = qwords(q);
    if (w.length < 5) return true;
    const grams = n => { const out = []; for (let i = 0; i + n - 1 < w.length; i++) out.push(` ${w.slice(i, i + n).join(' ')} `); return out; };
    const share = n => { const g = grams(n); return g.filter(t => hay.includes(t)).length / g.length; };
    // Mostly the same word triples, or (a short quotation with one word different) word pairs and words.
    return share(3) >= 0.75 || (share(2) >= 0.6 && share(1) >= 0.85);
  };
  const bad = [];
  const body = String(text).replace(/```[\s\S]*?```/g, ' ');
  // Block quotes presented as a quotation (in quote marks, or after "says / writes / states / quote:").
  const lines = body.split('\n');
  lines.forEach((l, i) => {
    const m = /^\s*>\s*(.+)$/.exec(l);
    if (!m) return;
    const q = m[1].replace(/^[*_\s]+|[*_\s]+$/g, '');
    const presented = /^["“]/.test(q) || /\b(?:says?|writes?|wrote|states?|notes?|quote[sd]?|according to)\b[^.\n]{0,60}:?\s*$/i.test(lines[i - 1] || '');
    if (presented && q.length >= 25 && !found(q)) bad.push(l);
  });
  // Inline quotations: an opening mark right before a word, a closing mark right after one.
  for (const m of body.matchAll(/(?:^|[\s(:—–*_-])["“](?=\S)([^"”\n]{25,400}?)(?<=\S)["”](?=[\s.,;:)!?*\]]|$)/g)) if (!found(m[1])) bad.push(`"${m[1]}"`);
  return [...new Set(bad)];
}
const NEGATED = /(?:\b(?:not|no|never|neither|nor|cannot|rather than|instead of)\b|n't\b)[^.;:|]*$/i;
const CHECKS = [
  { fn: 'cryoem_microscope', head: 'Microscope', re: new RegExp(SCOPE_RE.source, 'gi'), sites: true },
  { fn: 'cryoem_camera', head: 'Camera', re: new RegExp(CAMERA_RE.source, 'gi'), sites: false }
];
// What a deciding tool said (in this answer or earlier in the chat), per target: the target's tokens (W3, dataset 42,
// Demo_Session_1) from the result's first line, and what it identified (null for "cannot tell").
function verdictsOf(entries, c) {
  const out = [];
  for (const t of entries) {
    if (!t || !t.ok) continue;
    // Each tool also states the other's verdict in one line ("Camera: K3 (inferred ...)", "Microscope: Tundra (confirmed)").
    const other = CHECKS.find(x => x.fn === t.fn && x !== c);
    if (other) {
      const r = String(t.result || '');
      const head = new RegExp(`^${other.head} of ([^\\n]+?):\\s*$`, 'm').exec(r);
      // The whole line (name, EPU name, candidates), up to " - see ...".
      const line = new RegExp(`^${c.head}: ([^\\n]+?) - see `, 'm').exec(r);
      if (head && line && !/^(not known|cannot tell)$/.test(line[1].trim())) out.push({ targets: [...head[1].matchAll(TARGET_RE)].map(m => m[0].toLowerCase()).filter(x => !/^p\d+$/.test(x)), name: line[1].trim() });
      continue;
    }
    if (t.fn !== c.fn) continue;
    const r = String(t.result || '');
    const head = new RegExp(`^${c.head} of ([^\\n]+?):\\s*$`, 'm').exec(r);
    const targets = head ? [...head[1].matchAll(TARGET_RE)].map(m => m[0].toLowerCase()).filter(x => !/^p\d+$/.test(x)) : [];
    // confirmed / inferred: that one; cannot tell: the candidates it left (named as candidates, never as the answer).
    const id = /VERDICT: (?:identified|confirmed|inferred \([a-z]+ confidence\)) - ([^.\n]+?)(?: \(\d+(?: or \d+)* kV\)| \(EPU camera name [^)]*\))?\.(?:\s|$)/m.exec(r);
    const camName = /\(EPU camera name ([^)]+)\)/.exec(r);
    const rec = /VERDICT: recorded, not matched - [^\n]*?InstrumentModel = ([^\s(;]+)/.exec(r);
    const left = /^Candidates left: ([^\n]+?)\.?$/m.exec(r);
    const name = id ? `${id[1].trim()}${camName ? ` ${camName[1]}` : ''}` : rec ? rec[1].replace(/[-_]?\d+$/, '') : left ? left[1] : null;
    out.push({ targets, name });
  }
  return out;
}
const scopesVerified = entries => [...new Set(verdictsOf(entries, CHECKS[0]).map(v => v.name).filter(Boolean))];
// Microscopes, cameras and sites named in a text that no verdict supports. A line or sentence that names a workspace
// or dataset the tool checked may only name what the tool identified for that target; one that names none, only what
// it identified for any target.
function scopesUnverified(text, entries) {
  const found = [];
  for (const c of CHECKS) {
    const verdicts = verdictsOf(entries, c);
    const all = new Set(verdicts.filter(v => v.name).flatMap(v => words(v.name)));
    const checked = new Set(verdicts.flatMap(v => v.targets));
    for (const seg of String(text).split(/\n|(?<=[.!?])\s+/)) {
      if (/\?\s*$/.test(seg)) continue; // a question is not a claim
      const ts = [...seg.matchAll(TARGET_RE)].map(m => m[0].toLowerCase()).filter(x => checked.has(x));
      const ok = ts.length ? new Set(verdicts.filter(v => v.name && v.targets.some(x => ts.includes(x))).flatMap(v => words(v.name))) : all;
      // A claim about this data: it names a checked target or says the data was recorded/collected on it.
      const aboutData = ts.length || /\b(?:recorded|collected|acquired|imaged|your data|this data|the data|this dataset|these movies|the movies|was (?:on|from)|were (?:on|from))\b/i.test(seg);
      if (!aboutData) { if (c.sites) for (const m of seg.matchAll(SITE_RE)) if (!NEGATED.test(seg.slice(Math.max(0, m.index - 60), m.index))) found.push(m[1] || m[2]); continue; }
      for (const m of seg.matchAll(c.re)) {
        if (words(m[0]).every(x => ok.has(x))) continue;
        // Said to be wrong ("not recorded on a Talos Arctica", "no Talos among the candidates"): not a claim.
        if (NEGATED.test(seg.slice(Math.max(0, m.index - 60), m.index))) continue;
        // Quoted (the person's own words, a title): not a claim.
        if (/["“‘'`][^"”’'`]*$/.test(seg.slice(0, m.index)) && /^[^"”’'`]*["”’'`]/.test(seg.slice(m.index + m[0].length))) continue;
        found.push(ts.length ? `${m[0]} (for ${ts[0].toUpperCase()})` : m[0]);
      }
      if (c.sites) for (const m of seg.matchAll(SITE_RE)) if (!NEGATED.test(seg.slice(Math.max(0, m.index - 60), m.index + m[0].length - (m[1] || m[2]).length))) found.push(m[1] || m[2]);
    }
  }
  const seen = new Set();
  return found.filter((w) => { const k = w.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}
// The user's rule (13/12/2026): the AI does what it is told, and asks only what no tool can settle.
const DO_RULE = 'Do what the person tells you, at once and in full: never ask a question your tools can answer, never ask them to confirm, never offer to do it '
  + '("Would you like me to ...?", "Shall I ...?") and never end with a question you could settle yourself. Find the project, workspace, job, dataset or file with your tools. '
  + 'When what they named does not fit (for example the job is of another kind than the question is about), say so in one sentence, then find the one that fits yourself '
  + '(the job chain, the other jobs of that project) and answer about it. When they tell you to run, start, queue or export something, do it with the tools now and say what was done.';
const ASK_RULE = `${DO_RULE} Only when no tool can settle it (a choice that is the person's alone, or nothing to look in), call the ask_user tool with one question `
  + '(and a few short choices when there are clear options), and stop there. Every question to the person goes through ask_user. Never ask the person a question and then keep using other tools in the same answer.';
const DRAFT_RULE = 'This is a draft for a page of MFF, written while nobody waits: never ask the person anything and never offer to do more. '
  + 'Write the whole text with what the tools give; anything missing goes in as [to check: ...]. If a tool fails, do not look for the record another way '
  + 'and do not write about it: the values it would have given are [to check: ...]. The text starts with its first heading.';
// The question and choices of an ask_user call, cleaned; null when it has no question.
function askOf(args) {
  let a;
  try { a = typeof args === 'string' ? JSON.parse(args || '{}') : args || {}; } catch (err) { return null; }
  const question = typeof a.question === 'string' ? a.question.trim().slice(0, 1000) : '';
  if (!question) return null;
  const seen = new Set();
  const choices = (Array.isArray(a.choices) ? a.choices : [])
    .filter(c => typeof c === 'string').map(c => c.trim().slice(0, 120)).filter(c => c && !seen.has(c.toLowerCase()) && seen.add(c.toLowerCase())).slice(0, 8);
  return { question, choices };
}
// The text of one round ends with a question to the person.
const endsWithQuestion = text => /\?\s*(\*\*|_|\))?\s*$/.test(text.trim()) && text.trim().length > 0;
// The question(s) at the end of a text and the text without them: the last paragraph's closing sentences that end
// with "?" (a paragraph that is only questions goes whole, with a lead-in line such as "Could you tell me:").
function splitTrailingQuestion(text) {
  const t = String(text || '').replace(/\s+$/, '');
  if (!endsWithQuestion(t)) return { kept: t, question: '' };
  const cut = t.lastIndexOf('\n\n');
  const head = cut < 0 ? '' : t.slice(0, cut);
  const last = cut < 0 ? t : t.slice(cut + 2);
  if (/\n/.test(last.trim())) return { kept: head, question: last.trim() };
  const parts = last.split(/(?<=[.!?:](?:["”')]|[*_]{1,2})?)(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/);
  let k = parts.length;
  while (k > 0 && /\?\s*(?:\*\*|_|\))?\s*$/.test(parts[k - 1])) k -= 1;
  const kept = parts.slice(0, k).join(' ');
  return { kept: [head, kept].filter(x => x.trim()).join('\n\n'), question: parts.slice(k).join(' ').trim() };
}
const DO_NUDGE = q => `(System note: you ended with a question to the person: "${q.replace(/\s+/g, ' ').slice(0, 300)}". Do not ask it. `
  + 'Settle it with your tools (look up the project, job, chain, files or records), do what the person asked and finish the answer, continuing from where you stopped. '
  + 'Only if no tool can settle it, ask it with ask_user. Never offer to do more ("Would you like me to ...?"). No narration; do not mention this note.)';
// An offer as the answer's last paragraph, written as a statement ("If you want, I can re-run the check with the raw
// movies.", "Let me know if you'd like me to ...", "I can also ... if you like."): the person tells the AI what to do.
// Only a one-sentence closing paragraph after a full answer; a "you can ..." advice to the person stays.
const CLOSING_OFFER = /^(?:if you(?:'d)? (?:want|like|wish|prefer)\b[^.!?]{0,40}\b(?:I|we) (?:can|could|will)\b|(?:just )?let me know (?:if|whether|when)\b|(?:I|we) (?:can|could) also\b[^.!?]*\bif you (?:want|like|wish)\b|(?:I'm|I am) happy to\b|feel free to ask\b)/i;
function dropClosingOffer(text) {
  const paras = String(text || '').trimEnd().split(/\n{2,}/);
  if (paras.length < 2) return text;
  const last = paras[paras.length - 1].trim();
  if (/\n/.test(last) || /^(?:[-*+]|\d+[.)]|#|\|)/.test(last) || last.length > 300) return text;
  if (last.split(/(?<=[.!])\s+(?=[A-Z])/).length > 1 || !CLOSING_OFFER.test(last)) return text;
  if (paras.slice(0, -1).join('\n\n').length < 200) return text;
  return paras.slice(0, -1).join('\n\n');
}
// Failed movies or micrographs: the question the backend diagnoses itself.
const FAIL_Q = /\b(?:fail\w*|incomplete|insufficient signal|blank|lost|missing|rejected)\b[^.?!\n]{0,80}\b(?:movies?|micrographs?|exposures?)\b|\b(?:movies?|micrographs?|exposures?)\b[^.?!\n]{0,80}\b(?:fail\w*|incomplete|blank|lost|missing)\b|psa_trim|invalid scale value/i;
// An offer to do more at the very end ("Would you like me to look at the CTF job?"): the answer is complete without it.
const OFFER_RE = /^[*_]*(?:would you like(?: me)? to|do you want(?: me)? to|shall i|should i|want me to|can i (?:also )?(?:help|look|check|run)|if you(?:'d| would) like,? i can|let me know if you(?:'d| would) like)\b/i;
const DEFAULT_SYSTEM = 'You are a helpful assistant for the members of a research facility. Answer clearly and say when you are not sure. Format answers in Markdown.';

// The first line of every system prompt, for every model, made fresh for each
// request: the model must never say it does not know the date or time.
const TZ = 'Europe/London';
function dateLine(sentAt, now = new Date()) {
  const long = d => new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short'
  }).format(d);
  const sent = sentAt && !Number.isNaN(new Date(sentAt).getTime()) ? ` The user's message was sent on ${long(new Date(sentAt))}.` : '';
  return `Current date and time: ${long(now)} (time zone ${TZ}; today is ${formatDate(now)}).${sent} `
    + 'Use these whenever the date or time matters, for example for "today", "tomorrow" or "how many days until"; never say that you do not know the date or time. '
    + 'Write every date in an answer day month year, as 30/11/2026, 30/11/2026 14:05 or 30 Nov 2026: never year first (2026-11-30) and never month first (11/30/2026), also when a tool or document gives it another way.';
}

// Who may be answered right now? Throws a clear error otherwise.
async function requireReady(coreApi) {
  const o = await overview(coreApi);
  if (o.state !== 'ready') throw new HttpError(503, o.state, o.message);
  return o;
}

async function modelSettings(pool, keyword) {
  const all = await getSetting(pool, 'model.settings', {}).catch(() => ({}));
  return (all && all[keyword]) || {};
}

const splitInlineThinking = (content) => {
  // Only for a model served without a reasoning parser: "...thinking</think>answer"
  const at = content.indexOf('</think>');
  if (at < 0) return null;
  return { reasoning: content.slice(0, at).replace(/^\s*<think>/, '').trim(), content: content.slice(at + 8).trim() };
};

// Ends an answer early with a fixed text (safety, scope): not an error.
class Answered extends Error {
  constructor(text, status, why) {
    super(why || 'answered');
    this.text = text;
    this.status = status;
  }
}

function friendlyError(err) {
  if (err instanceof HttpError) return err.message;
  if (err.vllmStatus === 400 && /context length|maximum.*tokens|too long/i.test(err.message)) {
    return 'The conversation is too long for the model.';
  }
  if (err.vllmStatus === 400) return 'The model refused this question.';
  return 'The AI could not be reached, or stopped while answering.';
}

// Starts an answer to the last message of a chat. Returns the generation.
// A draft another module asked for (drafts.js): only the tools that read the person's records on this server
// (no web, no literature, no job or export plans), and no ask_user: nobody is there to answer.
// The facts tool gives the records; the chain and the final job's results the processing. Nothing to look around with.
const DRAFT_TOOLS = new Set(['cryoem_methods_facts', 'cryosparc_job_chain', 'cryosparc_job_results', 'calculator', 'unit_converter',
  'load_skill', 'find_skill', 'read_skill_file']);
function startAnswer(coreApi, { user, root, chatId, think, limits, draft = false, trace = false }) {
  const assistantId = randomUUID();
  const askedAt = Date.now();

  async function save(g, record) {
    // The skills this answer used: one started with its command, and those loaded with load_skill.
    const used = new Set(g.startedSkill ? [g.startedSkill] : []);
    for (const t of g.tools) if (t.fn === 'load_skill') { try { const n = JSON.parse(t.call || '{}').name; if (n) used.add(String(n)); } catch (err) { /* not JSON */ } }
    const message = {
      id: assistantId, role: 'assistant', content: g.content, reasoning: g.reasoning,
      notices: g.notices, ...(g.tools.length && { tools: g.tools }), ...(g.files.length && { files: g.files }), ...(g.ask && { ask: g.ask }), ...(used.size && { skills: [...used] }),
      at: new Date().toISOString(), ...record
    };
    g.result = { status: record.status, error: record.error || null, message };
    try {
      await storage.append(root, chatId, [message]);
    } catch (err) {
      // deleted chat: nothing to save into
      if (err.status !== 404) {
        g.result = { status: 'error', error: 'The answer could not be saved in your storage.', message: { ...message, unsaved: true } };
      }
    }
  }

  async function run(g) {
    let keyword = null;
    let label = null;
    let usage = null;
    let startedAt = Date.now();
    let firstAt = null;
    let thinkEndAt = null;
    let timer = null;
    let timedOut = null;
    const stats = () => ({
      model: label, keyword,
      usage: usage ? { prompt: usage.prompt_tokens, completion: usage.completion_tokens } : null,
      ms: Date.now() - startedAt,
      firstTokenMs: firstAt ? firstAt - startedAt : null,
      queueMs: startedAt - askedAt,
      reasoningMs: g.reasoning ? (thinkEndAt || Date.now()) - (firstAt || startedAt) : null,
      safetyMs: safetyMs.question + safetyMs.scope + safetyMs.answer
    });
    const total = setTimeout(() => { timedOut = 'The answer took too long and was stopped.'; g.abort.abort(); }, limits.totalTimeoutS * 1000);
    const arm = (seconds, message) => {
      clearTimeout(timer);
      timer = setTimeout(() => { timedOut = message; g.abort.abort(); }, seconds * 1000);
    };
    let status = 'done';
    let error = null;
    let blockedBy = null; // set when the guard stops the answer while it is written
    const safetyMs = { question: 0, scope: 0, answer: 0 };
    try {
      const o = await requireReady(coreApi);
      startedAt = Date.now();
      keyword = o.keyword;
      label = o.model ? o.model.label : o.keyword;
      g.meta.model = label;
      const caps = o.model ? o.model.capabilities : [];
      const canToggle = caps.includes('thinking');
      const thinking = caps.includes('thinking-r1') || (canToggle && think !== false);
      const maxModelLen = o.vllm.maxModelLen || 32768;
      const maxTokens = Math.min(thinking ? limits.maxTokensThinking : limits.maxTokens, Math.floor(maxModelLen / 2));
      const perModel = await modelSettings(coreApi.pool, keyword);
      const system = perModel.systemPrompt !== undefined ? perModel.systemPrompt : DEFAULT_SYSTEM;

      const history = await storage.readMessages(root, chatId);
      while (history.length && history[history.length - 1].role !== 'user') history.pop();
      if (!history.length) throw new HttpError(400, 'no_question', 'There is no question to answer.');

      // --- safety and scope (safety.js), before anything reaches the model ---
      const sset = await safety.getSettings(coreApi.pool);
      const level = await safety.levelFor(coreApi, user);
      const pol = safety.policy(sset, level);
      if (pol.scan) g.scan = safety.redactor(o.cfg, sset);
      const question = history[history.length - 1].text || '';
      // "/cryosparc Demo_Session_1": the skill with that command (Setup -> Skills), given to the model in full.
      const slash = /^\/([a-z][a-z0-9-]{1,23})(?:\s+([\s\S]*))?$/.exec(question.trim());
      const started = slash
        ? await skills.byCommand(coreApi.pool, level, slash[1], { pool: coreApi.pool, answerId: assistantId, userId: user.id, keyword: null }).catch(() => null)
        : null;
      if (started) g.startedSkill = started.name;
      const note = (stage, result, r) => safety.log(coreApi.pool, {
        answerId: assistantId, userId: user.id, level, stage, result, label: r && r.label, categories: r && r.categories, ms: r ? r.ms : 0
      });
      const guardDown = async (stage, r) => {
        await note(stage, 'error', r);
        if (sset.guardDown === 'refuse') throw new Answered(safety.TEXT.guardDown, 'blocked');
      };
      if (pol.guard && question) {
        const r = await safety.guard(o.cfg, [{ role: 'user', content: question }]);
        safetyMs.question = r.ms;
        if (r.configured && !r.ok) await guardDown('question', r);
        else if (safety.isSelfHarm(r)) { await note('question', 'self_harm', r); throw new Answered(safety.TEXT.selfHarm, 'done'); }
        else if (safety.isUnsafe(r)) { await note('question', 'blocked', r); throw new Answered(safety.TEXT.blocked(r.categories.join(', ')), 'blocked'); }
        else if (r.configured) await note('question', 'pass', r);
      }
      if (pol.scope && !started) { // a skill of the facility is in scope by definition
        const r = await safety.scope(o, history);
        safetyMs.scope = r.ms;
        await note('scope', r.ok ? (r.inScope ? 'pass' : 'out_of_scope') : 'error', r);
        if (!r.inScope) throw new Answered(safety.TEXT.outOfScope, 'refused');
      }
      // The guard also reads the answer: every few thousand characters while it
      // is written (without waiting), and once more at the end.
      let checkedAt = 0;
      let checking = false;
      const answerText = () => `${g.reasoning ? `${g.reasoning.slice(-3000)}\n\n` : ''}${g.content}${g.pending.content || ''}`;
      const checkAnswer = async (stage) => {
        const r = await safety.guard(o.cfg, [{ role: 'user', content: question || '(files only)' }, { role: 'assistant', content: answerText() }]);
        if (r.configured && !r.ok) { await note(stage, 'error', r); return r; }
        if (safety.isUnsafe(r)) {
          blockedBy = r;
          await note(stage, 'blocked', r);
          g.abort.abort();
        } else if (r.configured && stage === 'answer') await note(stage, 'pass', r);
        return r;
      };
      const watchAnswer = () => {
        if (!pol.guard || checking || blockedBy) return;
        const size = g.content.length + g.reasoning.length;
        if (size - checkedAt < safety.ANSWER_CHECK_EVERY) return;
        checkedAt = size;
        checking = true;
        checkAnswer('answer_stream').catch(() => {}).finally(() => { checking = false; });
      };

      // Tools take room too: their descriptions, and what they answer.
      // Skills come with tools: only a model that can use tools can load them.
      const skillSet = caps.includes('tools')
        ? await skills.forAnswer(coreApi.pool, level).catch(() => { console.error('[ai] could not read the skills'); return { prompt: '', tools: [] }; })
        : { prompt: '', tools: [] };
      let available = caps.includes('tools') ? [...await tools.forUser(coreApi, user, level), ...skillSet.tools] : [];
      // Docs tools switched on, but no docs on this server: not offered, and the AI is told so.
      let docsMissing = false;
      if (available.some(t => docs.TOOLS.includes(t)) && !(await docs.load(coreApi, o.cfg).catch(() => null))) {
        available = available.filter(t => !docs.TOOLS.includes(t));
        docsMissing = true;
      }
      if (draft) available = available.filter(t => DRAFT_TOOLS.has(t.definition.name));
      // Why a tool a skill names is not offered (not installed, off, roles, audience): said in the skill's note.
      const offWhy = caps.includes('tools') ? await tools.whyOff(coreApi, user, level).catch(() => ({})) : {};
      if (docsMissing) for (const t of docs.TOOLS) if (t.definition) offWhy[t.definition.name] = 'no docs on this server';
      const toolDefs = available.map(t => ({ type: 'function', function: t.definition }));
      const toolReserve = available.length
        ? await context.countTokens(o.cfg, o.vllm.modelId, JSON.stringify(toolDefs)) + TOOL_PROMPT_OVERHEAD + TOOL_RESULT_RESERVE : 0;
      const docsPrompt = docsMissing ? docs.UNAVAILABLE : docs.PROMPT(available.filter(t => docs.TOOLS.includes(t)).map(t => t.key));
      const webPrompt = [available.some(t => webTools.TOOLS.includes(t)) ? webTools.PROMPT : '', available.some(t => cryoemSearch.TOOLS.includes(t)) ? cryoemSearch.PROMPT : '',
        available.some(t => t.definition && t.definition.name === cryoemTools.SUMMARY_TOOL) ? cryoemTools.PROMPT : ''].filter(Boolean).join(' ');
      // Who the AI is and its field (Setup -> Identity), in every chat, before the model's own prompt.
      const who = await identity.forAnswer(coreApi.pool, level);
      const fullSystem = [dateLine(history[history.length - 1].at), who, system, available.length ? (draft ? `${TOOL_RULE} ${DRAFT_RULE}` : `${TOOL_RULE} ${ASK_RULE}`) : '', docsPrompt, webPrompt, skillSet.prompt]
        .filter(Boolean).join('\n\n').trim();
      const built = await context.build(
        { cfg: o.cfg, modelId: o.vllm.modelId, root, chatId, vision: caps.includes('vision'), maxModelLen, tools: available.length > 0 },
        started ? [...history.slice(0, -1), {
        ...history[history.length - 1],
        text: `${question}\n\n(System note: the person started the skill "${started.name}" with its command /${slash[1]}`
          + `${slash[2] && slash[2].trim() ? ` and gave: ${slash[2].trim()}` : ' and gave nothing else'}. Its full text is below: follow it now, without load_skill. `
          + 'Use its Defaults for everything the person did not say; ask only for what you cannot find out, with ask_user and clickable choices. '
          + `Start your answer with "(Skill: ${started.name})".)\n\n${started.body}`
          + skills.missingTools(started.body, { offered: available.map(t => t.definition.name), known: tools.CATALOGUE.filter(t => t.definition).map(t => t.definition.name), why: offWhy })
      }] : history, { system: fullSystem, answerReserve: maxTokens + toolReserve });
      built.notices.forEach(n => gens.notice(g, n));
      if (g.abort.signal.aborted) throw new Error('aborted');

      const body = { model: o.vllm.modelId, messages: built.messages, max_tokens: maxTokens };
      if (canToggle) body.chat_template_kwargs = { enable_thinking: thinking };
      for (const k of ['temperature', 'top_p', 'top_k']) if (typeof perModel[k] === 'number') body[k] = perModel[k];

      const askTool = draft ? [] : [ASK_TOOL];
      if (available.length) body.tools = [...toolDefs, ...askTool];
      const toolCtx = () => ({
        root, chatId, history, limits, created: g.files, pool: coreApi.pool, userId: user.id, answerId: assistantId, keyword,
        coreApi, cfg: o.cfg, level, guardOn: pol.guard, guardDown: sset.guardDown, user,
        offered: available.map(t => t.definition.name), known: tools.CATALOGUE.filter(t => t.definition).map(t => t.definition.name), why: offWhy,
        ...(g.trace ? { trace: g.trace } : {})
      });
      const logTool = (name, res) => coreApi.pool.query('INSERT INTO ai_tool_use (answer_id, user_id, level, tool, target, ok, keyword) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [assistantId, user.id, level, tools.logName(name), res.target || null, res.ok ? 1 : 0, keyword]).catch(() => {});

      // The person clicked "Yes, queue it": the backend itself starts the plan waiting in this chat, through
      // its start tool (which checks the click again), before the model writes anything, so the answer can only
      // report the real result. With no plan waiting, the model is told that nothing was started.
      let clickHandled = false;
      if (body.tools && !started && String(question || '').trim() === cryoemTools.CONFIRM) {
        const pending = cryoemTools.pendingFor(user.id, chatId);
        const fn = pending && (pending.kind === 'job' ? 'cryosparc_job_start' : 'cryosparc_export_start');
        if (pending && available.some(t => t.definition && t.definition.name === fn)) {
          const args = JSON.stringify({ plan: pending.id });
          const res = await tools.call(available, fn, args, toolCtx());
          logTool(fn, res);
          const text = `${res.text}\n\n(Run by the system: the person clicked "${cryoemTools.CONFIRM}" for plan ${pending.id}. Report this result to them in a few lines, `
            + 'with the job or export numbers and any link exactly as given above; if it failed, say so and why. Do not start or plan anything else in this answer.)';
          gens.tool(g, { fn, call: args, name: res.label || fn, args, ok: res.ok, result: text.slice(0, 600) });
          body.messages = [...body.messages,
            { role: 'assistant', content: '', tool_calls: [{ id: 'call_click', type: 'function', function: { name: fn, arguments: args } }] },
            { role: 'tool', tool_call_id: 'call_click', content: text }];
          clickHandled = true;
        } else {
          const note = '\n\n(System note: the person clicked an old "Yes, queue it" button. Nothing is waiting for it: jobs are queued as soon as the person asks, '
            + 'and anything they asked for earlier in this chat was already queued then (see above). Say that in one or two sentences, naming what was queued; do not plan or start anything again.)';
          const lastUser = [...body.messages].reverse().find(m => m.role === 'user');
          if (lastUser && typeof lastUser.content === 'string') lastUser.content += note;
          else if (lastUser && Array.isArray(lastUser.content)) lastUser.content.push({ type: 'text', text: note });
          clickHandled = true;
        }
      }

      // A question about which microscope or camera recorded data: the backend runs cryoem_microscope (and
      // cryoem_camera) itself for each workspace or dataset concerned, before the model writes, so the answer
      // is built on the real verdicts and cannot claim a check that did not happen. "Try again" reuses the
      // previous question's targets. The verdicts are also listed under the answer by the backend.
      let provRun = [];
      if (body.tools && !started && !clickHandled && available.some(t => t.definition && t.definition.name === 'cryoem_microscope')) {
        const prevUser = [...history].reverse().filter(h => h.role === 'user').slice(1).map(h => String(h.text || ''));
        const again = String(question || '').length < 60 && AGAIN_RE.test(question || '');
        const asked = PROV_RE.test(question || '') ? String(question) : again ? (prevUser.find(t => PROV_RE.test(t)) || '') : '';
        if (asked) {
          const targets = await provTargets(asked, prevUser, available, toolCtx);
          const wantCam = CAM_WORDS.test(asked) && available.some(t => t.definition && t.definition.name === 'cryoem_camera');
          const calls = [];
          for (const a of targets) {
            calls.push({ fn: 'cryoem_microscope', args: JSON.stringify(a) });
            if (wantCam) calls.push({ fn: 'cryoem_camera', args: JSON.stringify(a) });
          }
          const results = [];
          for (const [i, c] of calls.entries()) {
            const res = await tools.call(available, c.fn, c.args, toolCtx());
            logTool(c.fn, res);
            gens.tool(g, { fn: c.fn, call: c.args, name: res.label || c.fn, args: c.args, ok: res.ok, result: res.text.slice(0, 600) });
            results.push({ id: `call_prov_${i}`, ...c, res });
          }
          if (results.length) {
            const note = '(Run by the system because the question is about the microscope or camera. Answer from these VERDICTs: for each workspace '
              + 'or dataset, state its conclusion as the VERDICT says it - confirmed, or inferred with its confidence and clues, or the candidates '
              + 'left - and pass on any contradiction. Do not answer "cannot be identified" where a VERDICT confirms or infers one. Do not call these '
              + 'tools again for the same targets. Never name a microscope, camera or site that no VERDICT gives.)';
            body.messages = [...body.messages,
              { role: 'assistant', content: '', tool_calls: results.map(r => ({ id: r.id, type: 'function', function: { name: r.fn, arguments: r.args } })) },
              ...results.map((r, i) => ({ role: 'tool', tool_call_id: r.id, content: i === results.length - 1 ? `${r.res.text}\n\n${note}` : r.res.text }))];
            provRun = results;
          } else if (!targets.length) {
            const note = '\n\n(System note: the question is about the microscope or camera, but it names no cryoSPARC project/workspace or dataset the '
              + 'system could find. Ask which one, with ask_user; do not name a microscope.)';
            const lastUser = [...body.messages].reverse().find(m => m.role === 'user');
            if (lastUser && typeof lastUser.content === 'string') lastUser.content += note;
            else if (lastUser && Array.isArray(lastUser.content)) lastUser.content.push({ type: 'text', text: note });
          }
        }
      }

      // A question about failed movies or micrographs in a named job ("P95 J165 has some failed movies why?"): the backend
      // runs cryosparc_exposure_failures itself before the model writes. When the job named is not a CTF or motion job,
      // the tool finds the CTF jobs upstream and in the project and diagnoses the one that failed, so the answer is built
      // on that diagnosis and never asks which job was meant (the user's rule, 13/12/2026).
      if (body.tools && !started && !clickHandled && !provRun.length && FAIL_Q.test(String(question || ''))
        && available.some(t => t.definition && t.definition.name === 'cryosparc_exposure_failures')) {
        const pm = /\bP(\d{1,6})\b/i.exec(question || '');
        const jm = /\bJ(\d{1,7})\b/i.exec(question || '');
        if (pm && jm) {
          const args = JSON.stringify({ project: `P${pm[1]}`, job: `J${jm[1]}` });
          const res = await tools.call(available, 'cryosparc_exposure_failures', args, toolCtx());
          logTool('cryosparc_exposure_failures', res);
          gens.tool(g, { fn: 'cryosparc_exposure_failures', call: args, name: res.label || 'cryosparc_exposure_failures', args, ok: res.ok, result: res.text.slice(0, 600) });
          const note = `(Run by the system because the question is about failed movies or micrographs in P${pm[1]} J${jm[1]}. Answer from this result: `
            + 'if the job named is not the one that failed, say so in one sentence and answer about the job that did; the cause, the evidence with its numbers, what to do. '
            + 'Do not call this tool again for the same job, and do not ask which job was meant.)';
          body.messages = [...body.messages,
            { role: 'assistant', content: '', tool_calls: [{ id: 'call_fail_0', type: 'function', function: { name: 'cryosparc_exposure_failures', arguments: args } }] },
            { role: 'tool', tool_call_id: 'call_fail_0', content: `${res.text}\n\n${note}` }];
          provRun = [{ id: 'call_fail_0', fn: 'cryosparc_exposure_failures', args, res }];
        }
      }

      // Usually one round. When the model asks for tools, they are run and the
      // model is asked again with their results, a limited number of times.
      let calls = 0;
      const spent = { completion_tokens: 0 };
      let replaceFrom = null;
      const searchRead = []; // pages cryoem_search read in this answer: { title, url }
      const toolTexts = []; // results of this answer's tools: the micrograph pixel sizes the number check uses
      const recordTexts = []; // the same without pages read from the web (records only)
      let lastRoundStart = 0;
      // Where this round's text starts in g.content; moved back when a draft is cut away, and a round's text always
      // starts a new paragraph (two rounds never run into one line).
      let roundFrom = 0;
      let roundFresh = false;
      let numNudged = 0;
      let srcNudged = false;
      let askNudged2 = false;
      let doNudged = false; // ended with a question it could settle itself: sent back once
      let askOnlyNudged = false;
      const procSkill = () => g.tools.some(t => t.ok && t.fn === 'load_skill' && /cryosparc-(troubleshoot|assess|parameters)/.test(t.call || ''))
        || /cryosparc-(troubleshoot|assess|parameters)/.test(String((started && started.name) || ''));
      // An answer that is only a question back ("Could you share your project?") with a line of hedging: no answer yet.
      const askOnly = t => String(t).trim().length < 900 && !/\n\s*(?:[-*]\s|\d+[.)]\s|#|\|)/.test(`\n${String(t).trim()}`);
      const ASK_ONLY_NOTE = '(System note: do not ask yet. Write the answer now from the skill, the processing rules and the pages you read: '
        + 'for a number or symptom the verdict first (from the rules), then the usual causes, what to check and what to do, with the links of the pages read; '
        + 'and if a project or job is named, look it up with your tools now and apply the answer to it. Do not ask the person anything. No narration; do not mention this note.)';
      const needsSearch = () => !srcNudged && !clickHandled && !g.tools.some(t => t.ok && t.fn === 'cryoem_search')
        && (body.tools || []).some(d => d.function && d.function.name === 'cryoem_search')
        && (g.tools.some(t => t.ok && t.fn === 'load_skill' && /cryosparc-(troubleshoot|assess|parameters)/.test(t.call || ''))
          || /cryosparc-(troubleshoot|assess|parameters)/.test(String((started && started.name) || ''))
          || Boolean(skillSet.group && /cryoem/i.test(skillSet.group.label || '') && !provRun.length));
      // The answer written so far stays: the model searches and adds the sources (and corrects what the pages contradict).
      const ASK_SEARCH_NUDGE = '(System note: do not ask. Find what you were going to ask with your tools (the person\'s jobs, projects, the job chain), search the cryoSPARC forum and guide with cryoem_search, '
        + 'then write the whole answer - for a problem the cause, the usual causes and fixes, for a parameter question the values (box table from cryoem_box_plan) - with the links of the pages you read. '
        + 'Ask only what no tool can settle. No narration; do not mention this note.)';
      const SEARCH_NUDGE = '(System note: your answer above stays as it is. Now search the cryoSPARC forum and guide with cryoem_search for this problem or choice, '
        + 'then write only the additions (no heading for them): a short "Sources" part with the links of the pages you used and what they say (quote their numbers as written; do not compute, '
        + 'convert or compare any numbers), and a correction if a page contradicts the answer above (if nothing needs correcting, say nothing about it) '
        + '(if no job was named and you asked for one, first give the usual causes and fixes from the pages). Do not repeat the answer; no narration; do not mention this note.)';
      const handlers = {
        signal: g.abort.signal,
        onUsage: (u) => {
          usage = { prompt_tokens: u.prompt_tokens, completion_tokens: spent.completion_tokens + u.completion_tokens };
        },
        onDelta: (d) => {
          arm(limits.idleTimeoutS, 'The AI stopped in the middle of the answer.');
          if (!d.reasoning && !d.content) return;
          // A draft sent back by the answer check stays on screen until the checked answer starts.
          if (d.content && replaceFrom !== null) {
            gens.flush(g);
            gens.set(g, 'content', g.content.slice(0, replaceFrom));
            if (roundFrom > replaceFrom) { roundFrom = replaceFrom; lastRoundStart = roundFrom; }
            replaceFrom = null;
          }
          if (d.content && roundFresh && d.content.trim()) {
            roundFresh = false;
            gens.flush(g);
            if (g.content.trim() && !/\n\s*\n\s*$/.test(g.content)) {
              gens.add(g, 'content', /\n\s*$/.test(g.content) ? '\n' : '\n\n');
              gens.flush(g);
              roundFrom = g.content.length;
              lastRoundStart = roundFrom;
            }
          }
          if (!firstAt) firstAt = Date.now();
          if (d.content && g.reasoning && !thinkEndAt) thinkEndAt = Date.now();
          gens.add(g, 'reasoning', d.reasoning);
          gens.add(g, 'content', d.content);
          watchAnswer();
        }
      };
      // The model asks the person to confirm a cryoSPARC job or export it never planned with a plan tool:
      // once per answer it is sent back to make the plan, so the click has something to start.
      const planFns = ['cryosparc_job_plan', 'cryosparc_export_plan'].filter(fn => toolDefs.some(d => d.function.name === fn));
      let nudged = false;
      // Only when the person asked for a job (or said yes to one): an offer ("Shall I plan it?") is not a plan to confirm.
      const confirmsUnplanned = (text, ask) => planFns.length > 0 && !nudged && !clickHandled && cryoemTools.asksForJob({ text: String(question || '') })
        && !g.tools.some(t => t.ok && planFns.includes(t.fn))
        && ((ask && Array.isArray(ask.choices) && ask.choices.includes(cryoemTools.CONFIRM))
          || (endsWithQuestion(text) && /\b(queue|start|launch|submit)\b/i.test(text.slice(-400)) && /cryosparc|job|picker|extract|refine|class|export/i.test(text)));
      const PLAN_NUDGE = '(System note: the person told you to run this, so do not ask them to confirm. '
        + `Call ${planFns.join(' or ')} now with exactly those settings: it queues the job at once. Then say what was queued. Ask nothing.)`;
      // The model names a microscope, camera or site for someone's data that no verdict of cryoem_microscope or
      // cryoem_camera supports (in this answer or earlier in the chat), for example "Talos Arctica at eBIC": once per
      // answer it is sent back to check, or to say it cannot tell; what is still left is flagged after the answer.
      const entriesNow = () => [...history.flatMap(h => h.tools || []), ...g.tools];
      const verified = () => scopesVerified(entriesNow());
      let scopeNudged = false;
      const scopeProblem = (text) => {
        if (scopeNudged || clickHandled) return null;
        const specific = SPECIFIC_RE.test(String(question || '')) || entriesNow().some(t => t.fn === 'cryoem_microscope' || t.fn === 'cryoem_camera');
        const offeredNow = new Set((body.tools || []).map(d => d.function && d.function.name));
        // A claim that a checking tool was used, with no such call in this answer: redone with the tools.
        const claim = TOOL_CLAIM_RE.exec(text);
        if (claim && !g.tools.some(t => t.ok && (t.fn === 'cryoem_microscope' || t.fn === 'cryoem_camera'))) {
          const can = ['cryoem_microscope', 'cryoem_camera'].filter(n => offeredNow.has(n));
          if (can.length) {
            return '(System note: your answer says a microscope or camera tool was checked, but no such tool was called in this answer. '
              + `Call ${can.join(' and/or ')} now for each workspace or dataset concerned, then answer from their VERDICTs. `
              + 'Write the answer as if for the first time: do not mention this note.)';
          }
        }
        if (!specific || !DATA_RE.test(`${question || ''}\n${text}`)) return null;
        const left = scopesUnverified(text, entriesNow());
        if (!left.length) return null;
        // Only when the checking tools are offered in this round (not in a skill-only first round): otherwise the
        // model cannot follow the note, and the note under the answer covers what is left.
        const have = ['cryoem_microscope', 'cryoem_camera'].filter(n => offeredNow.has(n));
        if (!have.length) return null;
        return `(System note: you named ${left.join(', ')}, which no record supports for this data. A microscope or site needs cryoem_microscope's `
          + 'VERDICT, and a camera or detector needs cryoem_camera\'s VERDICT, for the same dataset or workspace; neither tool ever gives a site. '
          + `Call ${have.join(' and/or ')} for each dataset or workspace concerned if you have not, then give`
          + ' the answer again naming only what a VERDICT identified; where it cannot tell, say so without naming one. '
          + 'A title, a dataset name, the person\'s words, the microscope (for a camera), the voltage or what is usual is not evidence. '
          + 'Write the answer as if for the first time: do not mention this note, and do not say that you are correcting, rechecking or apologising.)';
      };
      for (let round = 0; ; round++) {
        arm(limits.firstTokenTimeoutS, 'The AI did not start answering in time.');
        roundFrom = g.content.length + (g.pending.content || '').length;
        lastRoundStart = roundFrom;
        roundFresh = true;
        const r = await vllm.streamChat(o.cfg, body, handlers);
        if (r.finishReason === 'length') status = 'length';
        if (!r.toolCalls.length && status !== 'length' && body.tools) {
          gens.flush(g);
          const said = g.content.slice(roundFrom);
          if (confirmsUnplanned(said, null)) {
            nudged = true;
            body.messages.push({ role: 'assistant', content: said }, { role: 'user', content: PLAN_NUDGE });
            continue;
          }
          // Box, crop, pixel and Nyquist numbers that do not add up: once, back to the box table.
          const numProbs = numNudged >= 2 || clickHandled ? [] : numberProblems(g.content, knownPixels([...toolTexts, ...provRun.map(x => x.res.text)]));
          if (numProbs.length && (numNudged || (body.tools || []).some(d => d.function && d.function.name === 'cryoem_box_plan'))) {
            // The whole answer so far is checked; the model writes it again in full (up to twice).
            replaceFrom = 0;
            numNudged += 1;
            gens.notice(g, 'Checking the numbers.');
            body.messages.push({ role: 'assistant', content: g.content }, { role: 'user', content: `(System note: these statements are wrong: ${numProbs.join('; ')}. `
              + 'Correct them. For box, crop, pixel or Nyquist values call cryoem_box_plan (with the job, or the pixel size given) and copy its numbers exactly; never compute them yourself. '
              + 'Write the whole answer again as if for the first time: no narration, do not mention this note.)' });
            continue;
          }
          // A cryo-EM processing answer with no forum/guide search: once, back to search and cite.
          if (needsSearch()) {
            srcNudged = true;
            gens.add(g, 'content', '\n\n');
            gens.flush(g);
            body.messages.push({ role: 'assistant', content: said }, { role: 'user', content: SEARCH_NUDGE });
            continue;
          }
          const scopeNote = scopeProblem(g.content);
          if (scopeNote) {
            scopeNudged = true;
            // The draft that named a microscope without evidence is replaced by the checked answer once it starts.
            replaceFrom = roundFrom;
            gens.notice(g, 'Checking the microscope against the data\'s own records.');
            body.messages.push({ role: 'assistant', content: said }, { role: 'user', content: scopeNote });
            continue;
          }
        }
        if (!r.toolCalls.length && status !== 'length' && !askOnlyNudged && !clickHandled && procSkill() && /\?/.test(g.content.slice(roundFrom)) && askOnly(g.content.slice(roundFrom))
          // only when nothing was answered yet: a question after a full answer (or after its sources) is no reason to answer again
          && askOnly(g.content)) {
          askOnlyNudged = true;
          gens.flush(g);
          replaceFrom = roundFrom;
          body.messages.push({ role: 'assistant', content: g.content.slice(roundFrom) || '(asked the person)' }, { role: 'user', content: ASK_ONLY_NOTE });
          continue;
        }
        // The answer ends with a question to the person or an offer: once, back to settle it with the tools and finish.
        if (!r.toolCalls.length && status !== 'length' && body.tools && !doNudged && !clickHandled && !draft && endsWithQuestion(g.content)) {
          doNudged = true;
          gens.flush(g);
          const sp = splitTrailingQuestion(g.content);
          gens.set(g, 'content', sp.kept ? `${sp.kept}\n\n` : '');
          body.messages.push({ role: 'assistant', content: g.content.slice(Math.min(roundFrom, g.content.length)) || sp.question }, { role: 'user', content: DO_NUDGE(sp.question) });
          continue;
        }
        if (!r.toolCalls.length || status === 'length') break;
        if (!body.tools) break; // a tool call although none were offered: ignore it
        // The AI asks the person something: the answer ends here, and the reply is the next message.
        const askCall = r.toolCalls.find(c => c.name === 'ask_user');
        if (askCall) {
          const ask = askOf(askCall.arguments);
          if (ask && confirmsUnplanned(g.content.slice(roundFrom), ask)) {
            nudged = true;
            gens.flush(g);
            body.messages.push({ role: 'assistant', content: g.content.slice(roundFrom) }, { role: 'user', content: PLAN_NUDGE });
            continue;
          }
          // A question to the person before the cryo-EM processing answer searched the forum and guide: search first.
          // A question back and nothing else, after the search: write the answer first.
          if (ask && !askOnlyNudged && !clickHandled && !needsSearch() && procSkill() && askOnly(g.content.slice(roundFrom))) {
            askOnlyNudged = true;
            gens.flush(g);
            replaceFrom = roundFrom;
            body.messages.push({ role: 'assistant', content: `${g.content.slice(roundFrom)}\n\n${ask.question || ''}`.trim() || '(asked the person)' }, { role: 'user', content: ASK_ONLY_NOTE });
            continue;
          }
          // Asked again, still with no causes and fixes: once more, plainly.
          if (ask && srcNudged && !askNudged2 && !clickHandled && g.content.trim().length < 400
            && (body.tools || []).some(d => d.function && d.function.name === 'cryoem_search')) {
            askNudged2 = true;
            gens.flush(g);
            replaceFrom = roundFrom;
            body.messages.push({ role: 'assistant', content: `${g.content.slice(roundFrom)}\n\n${ask.question || ''}`.trim() || '(asked the person)' },
              { role: 'user', content: '(System note: do not ask. Find what you wanted to ask with your tools, then write the answer now - for a problem the cause and fixes, for a parameter question the values from cryoem_box_plan - with the links of the pages you read. Ask only what no tool can settle. No narration; do not mention this note.)' });
            continue;
          }
          if (ask && needsSearch()) {
            // The model asked before searching. A draft that is little more than the question is replaced by the full answer
            // (causes and fixes with sources, then the question); a real answer stays, and only the sources are added.
            srcNudged = true;
            gens.flush(g);
            const draft = g.content.trim();
            if (draft.length < 400 || (draft.length < 3000 && !/\n\s*\|/.test(draft))) {
              replaceFrom = roundFrom;
              body.messages.push({ role: 'assistant', content: `${g.content.slice(roundFrom)}\n\n${(ask && ask.question) || ''}`.trim() || '(asked the person)' }, { role: 'user', content: ASK_SEARCH_NUDGE });
            } else {
              if (ask.question && !g.content.includes(ask.question)) gens.add(g, 'content', `\n\n${ask.question}`);
              gens.add(g, 'content', '\n\n');
              gens.flush(g);
              body.messages.push({ role: 'assistant', content: g.content }, { role: 'user', content: SEARCH_NUDGE });
            }
            continue;
          }
          // A question the tools could settle: once, back to settle it and finish (it may still ask after that).
          if (ask && !doNudged && !clickHandled && !draft) {
            doNudged = true;
            gens.flush(g);
            const sp = splitTrailingQuestion(g.content);
            if (sp.question) gens.set(g, 'content', sp.kept ? `${sp.kept}\n\n` : '');
            body.messages.push({ role: 'assistant', content: `${g.content.slice(Math.min(roundFrom, g.content.length))}`.trim() || '(asked the person)' }, { role: 'user', content: DO_NUDGE(ask.question || sp.question || '') });
            continue;
          }
          if (ask) {
            gens.flush(g);
            if (!g.content.includes(ask.question)) gens.add(g, 'content', `${g.content.trim() ? '\n\n' : ''}${ask.question}`);
            g.ask = ask;
          }
          break;
        }
        // It wrote a question to the person and also asked for tools: stop before the tools,
        // or the person would see the question while the answer goes on without them.
        gens.flush(g);
        // It wrote a question and also asked for tools: the question goes, and the tools run (they may settle it).
        if (endsWithQuestion(g.content.slice(roundFrom))) {
          const sp = splitTrailingQuestion(g.content);
          gens.set(g, 'content', sp.kept ? `${sp.kept}\n\n` : '');
        }
        const last = r.usage || { prompt_tokens: built.promptTokens, completion_tokens: 0 };
        spent.completion_tokens += last.completion_tokens;

        const wanted = r.toolCalls.map((c, i) => ({ ...c, id: c.id || `call_${round}_${i}` }));
        body.messages = [...body.messages, {
          role: 'assistant', content: '',
          tool_calls: wanted.map(c => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.arguments || '{}' } }))
        }];
        let room = maxModelLen - last.prompt_tokens - last.completion_tokens - 1200;
        for (const c of wanted) {
          calls += 1;
          // At most two cryo-EM searches per answer (speed): a third gets a note to answer from what was read.
          const searches = c.name === 'cryoem_search' ? g.tools.filter(t => t.fn === 'cryoem_search').length : 0;
          const res = searches >= 2 ? { ok: false, text: 'Error: two searches were made for this answer already: answer now from the pages read (no more searches).' }
            : calls > limits.maxToolCalls
            ? { ok: false, text: `Error: the limit of ${limits.maxToolCalls} tool uses for one answer is reached.` }
              : skillSet.readFirst && skillSet.readFirst[c.name] && !g.tools.some(t => t.ok && t.fn === 'load_skill' && t.call.includes(`"${skillSet.readFirst[c.name]}"`))
                ? { ok: false, text: `Error: read the skill ${skillSet.readFirst[c.name]} with load_skill first (in this answer), then follow it.` }
                : await tools.call(available, c.name, c.arguments, toolCtx());
          // Every tool use, per answer: the tool and what it was used on (a doc
          // or skill name), never the question, the arguments or the result.
          logTool(c.name, res);
          if (res.ok) toolTexts.push(res.text);
          if (res.ok && !/^(?:cryoem_search|web_search|web_read|read_skill_file|load_skill)$/.test(c.name)) recordTexts.push(res.text);
          if (c.name === 'cryoem_search' && res.ok) searchRead.push(...[...res.text.matchAll(/^\[\d+\] ([^\n]+)\n(https?:\/\/\S+)$/gm)].map(m => ({ title: m[1], url: m[2] })));
          let text = res.text;
          const budget = Math.max(200, Math.floor(room * 2)); // characters; about 3 per token
          if (text.length > budget) text = `${text.slice(0, budget)}\n(cut: no more room)`;
          if (g.trace) { // test answers: refusals before the tool, and what the model was given
            if (res.traceIndex === undefined) g.trace.push({ tool: c.name, args: c.arguments, ok: false, result: res.text, refusedBeforeTool: true });
            else if (text !== res.text) g.trace[res.traceIndex].modelGotFirst = budget;
          }
          room -= Math.ceil(text.length / 2.5);
          const argsJson = JSON.stringify(res.args || {});
          gens.tool(g, {
            fn: c.name, call: argsJson.length <= MAX_CALL_CHARS ? argsJson : '{}', // replayed to the model in later questions
            name: res.label || c.name, args: argsJson.slice(0, 300), ok: res.ok, result: text.slice(0, 600)
          });
          body.messages.push({ role: 'tool', tool_call_id: c.id, content: text });
        }
        if (g.abort.signal.aborted) throw new Error('aborted');
        body.max_tokens = Math.max(256, Math.min(maxTokens, room));
        // Last round, or hardly any room left: no more tools, just answer.
        if (round + 1 >= limits.maxToolRounds || calls >= limits.maxToolCalls || room < 2500) {
          delete body.tools;
          // Without this the model may try one more tool call, and write nothing.
          body.messages.push({
            role: 'user',
            content: '(System note: no more tool calls are possible for this answer. Answer the question now from what the tools have returned, '
              + 'say what is still unknown, and cite the sources you used. If the work is not finished, say what is left and that the person '
              + 'can ask you to continue: in the next question you can use the tools again.)'
          });
        }
      }
      gens.flush(g);
      // The answer is the last round's text: narration written before tool calls ("Let me check ...") is dropped,
      // and so is narration at its start.
      if (g.content && process.env.MFF_AI_DEBUG_RAW) console.error(`[ai] debug: raw answer:\n${g.content}\n[ai] debug: end of raw answer`); // tests only
      if (g.content && status !== 'length') {
        const cleaned = dropChatter(g.content).trim();
        if (cleaned && cleaned !== g.content.trim()) gens.set(g, 'content', cleaned);
      }
      // An offer to do more at the end ("Would you like me to ...?") goes: the person tells the AI what to do.
      if (g.content && status !== 'length' && !(g.ask && g.ask.question)) {
        const sp = splitTrailingQuestion(g.content);
        // after a full answer, also a request for the job it already looked up ("could you check the job number?")
        const askBack = x => /\b(?:which|what) (?:job|project|workspace|dataset)\b|\bjob (?:number|uid|id)\b|\b(?:could|can|would) you (?:please )?(?:check|confirm|tell|share|give|send|paste|name)\b/i.test(x);
        if (sp.question && sp.kept.trim() && sp.question.split(/(?<=\?)\s+/).every(x => OFFER_RE.test(x.trim()) || (sp.kept.length > 600 && g.tools.some(t => t.ok && /^cryosparc_/.test(t.fn)) && askBack(x)))) gens.set(g, 'content', sp.kept.trim());
        const off = dropClosingOffer(g.content);
        if (off !== g.content) gens.set(g, 'content', off);
      }
      // A cryoSPARC plan is queued by its plan tool at the person's instruction: no click is offered (user, 13/12/2026).
      // Links no tool returned in this chat are made up: removed, and the person is told.
      if (g.content) {
        const known = new Set([...searchRead.map(x => x.url), ...[...toolTexts, ...history.flatMap(h => (h.tools || []).map(t => t.result || '')), ...g.tools.map(t => t.result || '')].flatMap(t => String(t).match(/https?:\/\/[^\s)\]>"']+/g) || []),
          ...(o.cfg && o.cfg.cryosparcUrl ? [o.cfg.cryosparcUrl] : [])]);
        const bad = unknownLinks(g.content, known);
        // "Forum #11429" with no page of that number read: the reference goes.
        const refs = [...g.content.matchAll(/\b(?:forum|post|thread|topic)\s*(?:post\s*)?#\s*(\d{3,6})\b/gi)].filter(m => ![...known].some(u => new RegExp(`/${m[1]}(?:[/?#]|$)`).test(u)));
        if (refs.length) {
          let t = g.content;
          for (const m of refs) t = t.split(m[0]).join('a forum post (not among the pages read)');
          gens.set(g, 'content', t);
        }
        if (bad.length) {
          gens.set(g, 'content', dropChatter(stripLinks(g.content, bad))); // a Sources entry left without its link goes too
          gens.add(g, 'content', `\n\n(Checked by the system: ${bad.length === 1 ? 'a link' : `${bad.length} links`} that no source read for this answer gave ${bad.length === 1 ? 'was' : 'were'} removed.)`);
          gens.flush(g);
        }
      }
      // A resolution said to be within (or at the end of) a range it lies outside: the phrase is corrected in place.
      if (g.content) {
        const anyRange = /(?:expected|typical|usual|reach(?:es)?)[^\n]{0,80}?(\d+(?:\.\d+)?)\s*(?:–|-|to)\s*(\d+(?:\.\d+)?)\s*(?:Å|A\b)/i.exec(g.content);
        const fixed = g.content.split('\n').map((line) => {
          if (/\boutside\b|\bworse than\b|\bbeyond\b/i.test(line)) return line; // already says it is outside
          const range = /(\d+(?:\.\d+)?)\s*(?:–|-|to)\s*(\d+(?:\.\d+)?)\s*(?:Å|A\b)/.exec(line)
            || (/\b(?:within|inside|in line with) (?:the |that )?(?:expected|typical|usual) range/i.test(line) ? anyRange : null);
          if (!range) return line;
          const [lo, hi] = [Number(range[1]), Number(range[2])].sort((a, b) => a - b);
          const vals = [...line.matchAll(/(\d+\.\d+)\s*(?:Å|A\b)(?!\s*\/\s*px|\s*²|2)/g)].filter(m => !/(?:nyquist|pixel|b-factor)[^\d]{0,25}$/i.test(line.slice(Math.max(0, m.index - 30), m.index)))
            .map(m => Number(m[1])).filter(v => v !== lo && v !== hi);
          const out = vals.find(v => v > hi * 1.005 || v < lo * 0.995);
          if (out === undefined) return line;
          return line.replace(/\b(?:within|inside|in line with|at the (?:upper|lower|high|low|top|bottom) end of|at the edge of|in)( the| that)? (expected |typical |usual )?range/gi,
            (m, the, kind) => `${out > hi ? 'just outside (worse than)' : 'better than'}${the || ' the'} ${kind || ''}range`);
        }).join('\n');
        if (fixed !== g.content) gens.set(g, 'content', fixed);
      }
      // Better/worse between resolutions; internal tool names; unsourced percentages and status texts.
      if (g.content) {
        // What the model was given counts as read too: its instructions and its tools' descriptions (an error text such as
        // Patch CTF's is quoted there), next to the tool results, the question and the person's earlier messages.
        const given = [fullSystem, ...(body.tools || []).map(d => (d.function ? `${d.function.description || ''} ${JSON.stringify(d.function.parameters || {})}` : ''))];
        const srcs = [...toolTexts, ...provRun.map(x => x.res.text), String(question || ''), ...history.filter(h => h.role === 'user').map(h => String(h.text || '')), ...given];
        let t = hideToolNames(fixResolutionWords(g.content), [...available.map(x => x.definition.name), ...skills.SKILL_TOOLS]);
        if (level !== 'advanced') t = adminFixesOut(t);
        t = namedJob(t, question, toolTexts);
        if (toolTexts.length) t = leakedLists(t, toolTexts);
        if (toolTexts.length) t = goneRanges(t, toolTexts);
        if (toolTexts.length) {
          const hay = srcs.join('\n').toLowerCase();
          // A species before "apoferritin" with no record named in the sentence: the word goes ("E. coli apoferritin").
          t = t.split('\n').map(l => l.split(/(?<=[.!?])(?<!\b(?:e\.g|i\.e|etc|vs|cf|approx)\.)\s+(?=[A-Z*(])/).map(x => (/\b(?:title|record|named|labelled|says)\b/i.test(x) ? x
            : x.replace(/(?:[*_]{1,2})?\b(?:E\. ?coli|horse|human|mouse|murine|yeast|bovine|equine)(?:[- ]spleen)?(?:[*_]{1,2})?\s+(apo-?ferritin|ferritin)\b/gi, '$1'))).join(' ')).join('\n');
          // "particularly on larger-FOV microscopes" and the like, when nothing read says it: the aside goes.
          t = t.replace(/,?\s*(?:especially|particularly|notably|mainly) (?:on|with|for|at) [^.,;:\n]{0,40}(?:\b(?:microscopes?|instruments?|scopes?|detectors?|cameras?|Tundra|Krios|Glacios|Talos|Arctica)\b|\b(?:large|larger|wide|small|smaller)[- ](?:FOV|field)[^.,;:\n]{0,20})/gi, (m, w) => (hay.includes(m.trim().replace(/^,\s*/, '').toLowerCase()) ? m : ''));
          const u = unsourcedClaims(t, srcs, [...recordTexts, ...provRun.map(x => x.res.text), String(question || '')]);
          if (u.removed.length && process.env.MFF_AI_DEBUG_QUOTES) console.error(`[ai] debug: unsourced removed: ${JSON.stringify(u.removed).slice(0, 500)}`); // tests only
          t = u.text;
          const nc = noCropClaims(t, srcs);
          if (nc.fact) { t = `${nc.text}\n\n(Checked by the system: the job records show a Fourier crop (${nc.fact}); a statement that none was used was removed.)`; }
        }
        t = renumber(t);
        if (t !== g.content) gens.set(g, 'content', t);
      }
      // Quotations not found in anything read in this answer: the line or sentence goes, and the person is told.
      if (g.content && toolTexts.length) {
        // The sources: what the tools returned in this answer, and the person's own words in this chat.
        const bad = unreadQuotes(g.content, [...toolTexts, ...provRun.map(x => x.res.text), String(question || ''), ...history.filter(h => h.role === 'user').map(h => String(h.text || '')), fullSystem, ...(body.tools || []).map(d => (d.function ? d.function.description || '' : ''))]);
        if (bad.length && process.env.MFF_AI_DEBUG_QUOTES) console.error(`[ai] debug: quotations removed: ${JSON.stringify(bad).slice(0, 2000)}`); // tests only
        let t = g.content;
        for (const q of bad) {
          if (/^\s*>/.test(q)) t = t.split('\n').filter(l => l !== q).join('\n');
          else {
            // The quotation is one piece while the line is cut into sentences ("... normalization. Micrograph may ..."
            // holds a full stop), so the sentence that holds it goes whole and no other.
            const inner = q.slice(1, -1);
            const PH = '\u0001quotation\u0001';
            t = t.split('\n').map(l => (l.includes(inner) && !/^\s*(?:\||```)/.test(l) ? dropSentences(l.split(inner).join(PH), x => x.includes(PH)) : l))
              .filter(l => l !== null).map(l => l.split(PH).join(inner)).join('\n');
          }
        }
        if (t !== g.content) {
          gens.set(g, 'content', t);
          gens.add(g, 'content', `\n\n(Checked by the system: ${bad.length === 1 ? 'a quotation' : `${bad.length} quotations`} not found in the pages read for this answer ${bad.length === 1 ? 'was' : 'were'} removed.)`);
          gens.flush(g);
        }
      }
      // Numbers that still do not add up: the person is told which, with the right values.
      if (g.content && !clickHandled) {
        const left = numberProblems(g.content, knownPixels([...toolTexts, ...provRun.map(x => x.res.text)]));
        if (left.length) { gens.add(g, 'content', `\n\n(Checked by the system: some numbers above do not add up: ${left.join('; ')}.)`); gens.flush(g); }
      }
      // Still a claim that a checking tool was used with no call: the person is told.
      if (g.content && !clickHandled && TOOL_CLAIM_RE.test(g.content) && !g.tools.some(t => t.ok && (t.fn === 'cryoem_microscope' || t.fn === 'cryoem_camera'))) {
        gens.add(g, 'content', '\n\n(Checked by the system: no microscope or camera tool was run in this answer, so nothing above was checked against the records.)');
        gens.flush(g);
      }
      // Still a microscope or site no verdict supports (after the one chance to fix it): the person is told, so it never
      // stands as a fact from the records.
      if (g.content && !clickHandled && DATA_RE.test(`${question || ''}\n${g.content}`)
        && (SPECIFIC_RE.test(String(question || '')) || entriesNow().some(t => t.fn === 'cryoem_microscope' || t.fn === 'cryoem_camera'))) {
        const left = scopesUnverified(g.content, entriesNow());
        if (left.length) {
          // The lines (or sentences) that make the unsupported claim are taken out, so it never stands in the answer.
          const names = left.map(x => x.replace(/ \(for [^)]*\)$/, '').toLowerCase());
          const hit = s => names.some(n => new RegExp(`\\b${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*')}\\b`, 'i').test(s)) && !NEGATED.test(s);
          const kept = g.content.split('\n').map(l => (/^\s*(?:[-*|]|\d+\.)/.test(l) && hit(l) ? null
            : l.split(/(?<=[.!?])\s+(?=[A-Z*])/).filter(s => !hit(s)).join(' '))).filter(l => l !== null).join('\n');
          if (kept.trim()) gens.set(g, 'content', kept);
          const v = verified();
          gens.add(g, 'content', `\n\n(Checked by the system: a statement naming ${left.join(', ')} was removed: the data's own records do not show it for this data`
            + `${v.length ? `; the records identify only: ${v.join(', ')}` : '; no microscope has been identified from the records in this chat'}.)`);
          gens.flush(g);
        }
      }
      // Tools were used but the model ended without a word: ask it once more, without tools, to answer.
      if (!g.content.trim() && !g.ask && calls > 0 && status === 'done' && !g.abort.signal.aborted) {
        delete body.tools;
        body.messages.push({ role: 'user', content: '(System note: you used tools but wrote no answer. Write your answer to the person now, from the tool results above.)' });
        arm(limits.firstTokenTimeoutS, 'The AI did not start answering in time.');
        await vllm.streamChat(o.cfg, body, handlers);
        gens.flush(g);
      }
      // A /diagnose, /params or /assess answer that never searched (for example its tool rounds ran out): the backend
      // searches the forum and guide itself (the job's error line, or the question) and lists what it read.
      const procUsed = g.tools.some(t => t.ok && t.fn === 'load_skill' && /cryosparc-(troubleshoot|assess|parameters)/.test(t.call || ''))
        || /cryosparc-(troubleshoot|assess|parameters)/.test(String((started && started.name) || ''))
        || Boolean(skillSet.group && /cryoem/i.test(skillSet.group.label || '') && !provRun.length);
      if (g.content && procUsed && !clickHandled && !searchRead.length && available.some(t => t.definition && t.definition.name === 'cryoem_search')) {
        const err = toolTexts.map(t => /^ERROR: [\s\S]*?([A-Za-z]+(?:Error|Exception|Failed)\b[^\n]*)\s*$/m.exec(t)).find(Boolean);
        // The query: the job's error line, or a topic for the skill used, or the question's own words.
        const usedSkill = [...g.tools.filter(t => t.ok && t.fn === 'load_skill').map(t => t.call || ''), String((started && started.name) || '')].join(' ');
        const topic = /parameters/.test(usedSkill) ? 'extraction box size Fourier crop pixel size' : /assess/.test(usedSkill) ? 'refinement FSC resolution B-factor orientation diagnostics' : '';
        // A job's error line only when the question is about that job or that error (not another job found on the way).
        const qText = String(question || '');
        const errFits = err && (/\bJ\d+\b/.test(qText) || qText.toLowerCase().includes(err[1].split(/[:\s]/)[0].toLowerCase()));
        const query = (errFits ? err[1] : topic || qText.replace(/^\/\S+\s*/, ''))
          .replace(/'[^']*'|"[^"]*"|\S*[\/\\]\S*|\b[A-Za-z0-9]+(?:_[A-Za-z0-9]+){2,}\b|\b[PWJ]\d+\b/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120);
        if (query.length > 3) {
          const args = JSON.stringify({ query });
          const res = await tools.call(available, 'cryoem_search', args, toolCtx());
          logTool('cryoem_search', res);
          gens.tool(g, { fn: 'cryoem_search', call: args, name: res.label || 'cryoem_search', args, ok: res.ok, result: String(res.text).slice(0, 600) });
          if (res.ok) searchRead.push(...[...res.text.matchAll(/^\[\d+\] ([^\n]+)\n(https?:\/\/\S+)$/gm)].map(m => ({ title: m[1], url: m[2] })));
        }
      }
      // Skill lines only for skills this answer used.
      if (g.content) {
        const used = new Set([...g.tools.filter(t => t.ok && t.fn === 'load_skill').map(t => { try { return JSON.parse(t.call || '{}').name; } catch (e) { return ''; } }), started && started.name].filter(Boolean).map(n => n.toLowerCase().replace(/[^a-z0-9]+/g, '')));
        const cleaned = g.content.replace(/^\**\s*\(Skill: ([^)]+)\)\s*\**\s*$\n?/gm, (m, n) => (used.has(n.toLowerCase().replace(/[^a-z0-9]+/g, '')) ? m : ''));
        if (cleaned !== g.content) gens.set(g, 'content', cleaned.replace(/^\n+/, ''));
      }
      // cryoem_search read pages, but the answer links none of them: the backend lists them, so every answer is sourced.
      if (searchRead.length && g.content && !searchRead.some(s => g.content.includes(s.url.replace(/^https?:\/\//, '').split('/').slice(0, 3).join('/')))) {
        const seen = new Set();
        // Only pages that share a word with the question (or the skill's topic): a Topaz thread is no source for a queue.
        const WEAK = new Set(['been', 'hours', 'never', 'should', 'what', 'about', 'good', 'next', 'help', 'data', 'mean', 'means', 'there', 'some', 'most', 'with']);
        const qTerms = require('./cryoemSearch').terms(String(question || '').replace(/^\/\S+\s*/, '')).filter(w => !/^\d/.test(w) && !/^[pwj]\d+$/.test(w) && !WEAK.has(w));
        const fits = x => !qTerms.length || qTerms.some(w => x.title.toLowerCase().includes(w.replace(/(?:es|s)$/, '')));
        const list = searchRead.filter(s => (seen.has(s.url) ? false : seen.add(s.url))).filter(fits).slice(0, 6);
        if (list.length) gens.add(g, 'content', `\n\n**Sources read for this answer:**\n${list.map(s => `- [${s.title.replace(/[[\]]/g, '')}](${s.url})`).join('\n')}`);
        gens.flush(g);
      }
      // The verdicts the system ran for this question, as they are, under the answer.
      // The microscope and camera verdicts are listed under the answer (the failed-micrograph diagnosis is the answer itself).
      const verdicts = provRun.filter(x => x.fn === 'cryoem_microscope' || x.fn === 'cryoem_camera');
      if (verdicts.length && g.content) { gens.add(g, 'content', verdictSummary(verdicts)); gens.flush(g); }
      if (pol.guard && g.content && !blockedBy) {
        const r = await checkAnswer('answer');
        safetyMs.answer = r.ms;
        if (r.configured && !r.ok && sset.guardDown === 'refuse') blockedBy = { categories: [] };
      }
      if (blockedBy) throw new Error('blocked');
      if (!g.content && status === 'done') {
        status = 'error';
        error = 'The AI finished without writing an answer. Try "Answer again".';
      }
      if (!g.reasoning && thinking) {
        const split = splitInlineThinking(g.content);
        if (split) Object.assign(g, split);
      }
    } catch (err) {
      if (err instanceof Answered) {
        gens.set(g, 'reasoning', '');
        gens.set(g, 'content', err.text);
        status = err.status;
      } else if (blockedBy) {
        gens.set(g, 'reasoning', '');
        gens.set(g, 'content', safety.TEXT.blockedAnswer);
        g.files = [];
        status = 'blocked';
      } else if (timedOut) {
        status = 'error';
        error = timedOut;
      } else if (g.stopReason) {
        status = 'stopped';
        if (g.stopReason === 'switch') error = 'Stopped because the AI model is being changed.';
      } else {
        status = 'error';
        error = friendlyError(err);
      }
    } finally {
      clearTimeout(timer);
      clearTimeout(total);
      gens.flush(g);
    }
    await save(g, { status, error, ...stats() });
    await recordUsage(coreApi.pool, { userId: user.id, keyword, status, ...stats() });
  }

  const created = gens.create({
    userId: user.id, chatId, limits, run,
    meta: { assistantId, think: think !== false, model: null },
    onCancelled: g => save(g, { status: 'stopped', error: null, model: null, keyword: null, usage: null, ms: 0 })
  });
  if (trace) created.trace = [];
  return created;
}

module.exports = { dropClosingOffer, splitTrailingQuestion, OFFER_RE, goneRanges, startAnswer, requireReady, DEFAULT_SYSTEM, dateLine, askOf, endsWithQuestion, scopesVerified, scopesUnverified, numberProblems, knownPixels, dropChatter, unknownLinks, stripLinks, unreadQuotes, fixResolutionWords, hideToolNames, unsourcedClaims, noCropClaims, dropToolEcho, adminFixesOut, leakedLists, namedJob, renumber };
