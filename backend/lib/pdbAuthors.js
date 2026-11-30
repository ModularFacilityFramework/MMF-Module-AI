// PDB entries by one author: an operation of the PDBe tool (mcp.js adds it to
// the family that holds the PDBe servers), written here because neither PDBe
// MCP server can do it well. The PDBe search index has one document per
// molecule (entity), not per entry, so a plain search counts molecules
// (261 for 205 entries); its author fields hold "surname initials" in lower
// case, with and without accents ("muller j", "müller j"); and the model cannot
// guess those forms. This operation:
//  1. finds the name forms the PDB holds for the surname and first initial
//     (PDBe search, facet of q_all_authors, accents ignored);
//  2. counts and lists the ENTRIES (grouped by pdb_id) where the person is a
//     depositor (the entry's authors), and also counts those where the person
//     is only an author of the entry's primary paper;
//  3. checks both counts with the RCSB Search API (audit_author.name, as
//     RCSB's own author search, and rcsb_primary_citation.rcsb_authors), and
//     names any entry found by one service and not the other.
// Only public data; the name is sent to PDBe (EMBL-EBI) and RCSB.
const SOLR = 'https://www.ebi.ac.uk/pdbe/search/pdb/select';
const RCSB = 'https://search.rcsb.org/rcsbsearch/v2/query';
const TIMEOUT_MS = 30000;
const MAX_ROWS = 1000;
const TITLE_CHARS = 90;
const PARTICLES = new Set(['van', 'von', 'de', 'der', 'den', 'du', 'da', 'di', 'del', 'della', 'dos', 'das', 'le', 'la', 'ter', 'ten', 'st']);

const fold = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// "Jane Smith", "Smith, J.", "Smith J", "Müller" -> { surname, initial }
function parseName(raw) {
  const s = String(raw || '').trim().replace(/\s+/g, ' ');
  if (!s) throw new Error('give the person\'s name, for example "Jane Smith" or "Smith, J."');
  if (s.length > 100 || !/^[\p{L}\p{M}' .,-]+$/u.test(s)) throw new Error('a name has only letters, spaces, hyphens, apostrophes, dots and one comma');
  let surname;
  let given = '';
  if (s.includes(',')) {
    [surname, given] = s.split(',', 2).map(x => x.trim());
  } else {
    const t = s.split(' ');
    if (t.length === 1) surname = t[0];
    else if (/^(\p{Lu}\.?-?){1,3}$/u.test(t[t.length - 1]) || /^\p{L}\.?$/u.test(t[t.length - 1])) { given = t.pop(); surname = t.join(' '); } // "Smith J.", "smith j"
    else {
      let i = t.length - 1;
      while (i > 1 && PARTICLES.has(t[i - 1].toLowerCase())) i -= 1;
      surname = t.slice(i).join(' ');
      given = t.slice(0, i).join(' ');
    }
  }
  surname = surname.replace(/\./g, '').trim();
  if (!surname) throw new Error('the name has no surname');
  // initials: "SH", "S.H." and "S H" as written; else the first letter of each given name ("Jane Mary" -> "JM")
  const g = given.replace(/\./g, ' ').trim();
  const initials = /^(\p{Lu}\s*-?\s*){1,4}$/u.test(g) || /^\p{L}$/u.test(g)
    ? fold(g).replace(/[^a-z]/g, '').toUpperCase()
    : g.split(/[\s-]+/).filter(Boolean).map(w => fold(w).replace(/[^a-z]/g, '').charAt(0)).join('').toUpperCase();
  const first = /^(\p{Lu}\s*-?\s*){1,4}$/u.test(g) || /^\p{L}$/u.test(g) ? '' : g.split(/\s+/)[0];
  return { surname, initial: fold(given).replace(/[^a-z]/g, '').charAt(0), initials, given: first };
}

async function solr(params) {
  const q = new URLSearchParams({ wt: 'json', ...params });
  const res = await fetch(`${SOLR}?${q}`, { signal: AbortSignal.timeout(TIMEOUT_MS) }).catch((err) => {
    throw new Error(err.name === 'TimeoutError' ? 'the PDBe search did not answer in time' : 'the PDBe search could not be reached');
  });
  if (!res.ok) throw new Error(`the PDBe search answered HTTP ${res.status}`);
  return res.json();
}

// The forms of this name in the PDB ("muller j", "müller j").
async function nameForms({ surname, initial }) {
  const term = `"${fold(surname).replace(/"/g, '')}"`;
  const d = await solr({
    q: `t_entry_authors:${term} OR t_citation_authors:${term}`, rows: '0',
    facet: 'true', 'facet.field': 'q_all_authors', 'facet.limit': '-1', 'facet.mincount': '1'
  });
  const f = (d.facet_counts && d.facet_counts.facet_fields && d.facet_counts.facet_fields.q_all_authors) || [];
  const forms = [];
  for (let i = 0; i < f.length; i += 2) {
    const form = String(f[i]);
    const cut = form.lastIndexOf(' ');
    if (cut < 1) continue;
    if (fold(form.slice(0, cut)) !== fold(surname)) continue;
    if (initial && !fold(form.slice(cut + 1)).startsWith(initial)) continue;
    forms.push(form);
  }
  return forms;
}

const quote = s => `"${String(s).replace(/["\\]/g, '')}"`;

// Entries (not molecules) matching an author query, newest release first.
async function pdbeEntries(field, forms, { start = 0, rows = 0 } = {}) {
  const d = await solr({
    q: `${field}:(${forms.map(quote).join(' OR ')})`,
    group: 'true', 'group.field': 'pdb_id', 'group.ngroups': 'true', 'group.limit': '1',
    fl: 'pdb_id,title,release_year,experimental_method,resolution', sort: 'release_date desc,pdb_id asc',
    start: String(start), rows: String(rows)
  });
  const g = d.grouped && d.grouped.pdb_id;
  if (!g) throw new Error('the PDBe search gave an unexpected answer');
  return {
    total: g.ngroups,
    entries: (g.groups || []).map((x) => {
      const doc = (x.doclist && x.doclist.docs && x.doclist.docs[0]) || {};
      const method = [].concat(doc.experimental_method || []).join(', ');
      return {
        id: String(x.groupValue || doc.pdb_id || '').toUpperCase(),
        year: doc.release_year || '',
        method,
        resolution: typeof doc.resolution === 'number' ? doc.resolution : null,
        title: String(doc.title || '').replace(/\s+/g, ' ').trim()
      };
    })
  };
}

// RCSB entry ids for the name forms; papers adds the primary paper's authors.
async function rcsbIds(forms, papers) {
  const phrases = [...new Set(forms.flatMap(f => [f, fold(f)]))];
  const nodes = [];
  for (const value of phrases) {
    nodes.push({ type: 'terminal', service: 'text', parameters: { attribute: 'audit_author.name', operator: 'contains_phrase', value } });
    if (papers) nodes.push({ type: 'terminal', service: 'text', parameters: { attribute: 'rcsb_primary_citation.rcsb_authors', operator: 'contains_phrase', value } });
  }
  const body = { query: { type: 'group', logical_operator: 'or', nodes }, return_type: 'entry', request_options: { return_all_hits: true } };
  const res = await fetch(RCSB, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(TIMEOUT_MS)
  }).catch(() => null);
  if (!res) return { error: 'the RCSB search could not be reached' };
  if (res.status === 204) return { ids: [] };
  if (!res.ok) return { error: `the RCSB search answered HTTP ${res.status}` };
  const d = await res.json().catch(() => null);
  if (!d) return { error: 'the RCSB search gave an unexpected answer' };
  return { ids: (d.result_set || []).map(r => String(r.identifier || r).toUpperCase()), total: d.total_count };
}

const diff = (a, b) => [...a].filter(x => !b.has(x));
const fmtRes = r => (typeof r === 'number' ? ` ${r.toFixed(2).replace(/0$/, '')} Å` : '');

async function run(args) {
  const name = parseName(args.name);
  const scope = args.scope === 'papers' ? 'papers' : 'depositor';
  const start = Math.max(0, Math.floor(Number(args.start) || 0));
  const rows = Math.min(MAX_ROWS, Math.max(1, Math.floor(Number(args.rows) || MAX_ROWS)));
  const forms = await nameForms(name);
  const who = `${name.surname}${name.initial ? `, ${name.initial.toUpperCase()}.` : ''}`;
  if (!forms.length) {
    const r = await rcsbIds([`${fold(name.surname)}${name.initial ? ` ${name.initial}` : ''}`], false);
    return `No PDB entry has an author "${who}" in the PDBe search index.${r.ids ? ` RCSB (audit_author.name): ${r.ids.length} entries${r.ids.length ? `: ${r.ids.join(' ')}` : ''}.` : ''}`
      + ' Check the spelling, or give the surname only.';
  }
  const [dep, all, rDep, rAll] = await Promise.all([
    pdbeEntries('q_entry_authors', forms, scope === 'depositor' ? { start, rows } : {}),
    pdbeEntries('q_all_authors', forms, scope === 'papers' ? { start, rows } : {}),
    rcsbIds(forms, false),
    rcsbIds(forms, true)
  ]);
  const listed = scope === 'depositor' ? dep : all;
  const lines = [
    `PDB entries by ${who} (name forms in the PDB: ${forms.map(f => `"${f}"`).join(', ')}; the PDB keeps only surname and initials, so anyone else with the same surname and initial is included).`,
    `As a depositor (author of the entry itself): PDBe ${dep.total} entries; RCSB ${rDep.ids ? `${rDep.ids.length} entries (audit_author.name, as RCSB's own author search)` : `not checked (${rDep.error})`}.`,
    `As a depositor or an author of the entry's primary paper: PDBe ${all.total} entries; RCSB ${rAll.ids ? `${rAll.ids.length} entries` : `not checked (${rAll.error})`}.`
  ];
  // the same entries in both services? (only when the whole list is here)
  const rList = scope === 'depositor' ? rDep : rAll;
  if (rList.ids && listed.entries.length === listed.total) {
    const p = new Set(listed.entries.map(e => e.id));
    const r = new Set(rList.ids);
    const onlyP = diff(p, r);
    const onlyR = diff(r, p);
    lines.push(onlyP.length || onlyR.length
      ? `The two services differ: only in PDBe: ${onlyP.join(' ') || 'none'}; only in RCSB: ${onlyR.join(' ') || 'none'} (for example obsolete entries, or entries released or changed in the last days).`
      : 'PDBe and RCSB list exactly the same entries.');
  }
  const end = start + listed.entries.length;
  lines.push(`Listed below: ${scope === 'depositor' ? 'entries deposited by this person' : 'entries by this person as depositor or paper author'}, ${listed.total ? `${start + 1} to ${end} of ${listed.total}` : 'none'}, newest release first.${end < listed.total ? ` More: use start=${end}.` : ''}`);
  lines.push('Counts are entries, not molecules. In the answer: give both totals, from PDBe and from RCSB, and the complete list of ids, '
    + 'every id written out in full (never shortened into ranges such as 5OLP-5OLS, which would include other entries), grouped by year as below.');
  const byYear = new Map();
  for (const e of listed.entries) {
    const y = e.year || 'unknown year';
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(e.id);
  }
  lines.push('', 'IDs by release year:');
  for (const [y, ids] of byYear) lines.push(`${y} (${ids.length}): ${ids.join(' ')}`);
  lines.push('', 'Entries (id | release year | method, resolution | title):');
  for (const e of listed.entries) {
    const t = e.title.length > TITLE_CHARS ? `${e.title.slice(0, TITLE_CHARS - 1)}…` : e.title;
    lines.push(`${e.id} | ${e.year} | ${e.method}${fmtRes(e.resolution)} | ${t}`);
  }
  return lines.join('\n');
}

// The operation, as mcp.js adds it to the PDBe tool.
const OPERATION = {
  source: 'PDBe and RCSB',
  name: 'entries_by_author',
  tool: {
    name: 'entries_by_author (built into this module)',
    description: 'ALL PDB entries by one person: use this for any question about the structures or PDB entries of a named person '
      + '(do not use search for that). Give the name as written ("Jane Smith", "Smith, J." or just "Smith"); accents and name order do not matter. '
      + 'Returns the exact number of ENTRIES as depositor and as depositor or paper author, from PDBe and checked against RCSB (the same count as '
      + 'RCSB\'s own author search), and every PDB id (by release year, then with year, method, resolution and title). '
      + 'scope "depositor" (default) lists the entries the person deposited; "papers" lists those where the person is a depositor or an author of the primary paper.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The person\'s name, for example "Jane Smith" or "Smith, J."' },
        scope: { type: 'string', enum: ['depositor', 'papers'] },
        start: { type: 'integer', description: 'First entry to list, for paging (default 0)' },
        rows: { type: 'integer', description: `How many entries to list (default and most ${MAX_ROWS})` }
      },
      required: ['name']
    }
  },
  run
};

module.exports = { OPERATION, parseName, nameForms, run, fold };
