// Publications by one author: an operation of the BioMCP tool (mcp.js adds it
// to the family that holds the BioMCP server), written here because BioMCP's
// article search waits on every federated source and, from the backend host,
// Europe PMC alone takes 10 to 40 seconds, so an author search went past the
// tool-server time limit. This operation:
//  1. counts and lists the person's PubMed records with NCBI E-utilities
//     (esearch on "Surname Initials[Author]", exactly PubMed's own author
//     search, so the count is PubMed's count; esummary for title, journal,
//     year and DOI), newest first, with paging;
//  2. also counts the full name ("Surname, Firstname"[Full Author Name],
//     indexed by PubMed from 2002) when a first name is given, and can narrow
//     by affiliation words;
//  3. checks the count with Europe PMC (AUTH:"Surname Initials" in its PubMed
//     records) and names the PMIDs found by only one of them; Europe PMC is
//     slow from here, so its check has its own time limit and is skipped,
//     saying so, when it does not answer.
// Only public data; the name is sent to NCBI (PubMed) and EMBL-EBI (Europe PMC).
const { parseName, fold } = require('./pdbAuthors');

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const EPMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const NCBI_TIMEOUT_MS = 20000;
const EPMC_TIMEOUT_MS = 45000;
const MAX_IDS = 2000;       // PMIDs listed by year
const MAX_ROWS = 200;       // publications listed in full
const DEFAULT_ROWS = 100;
const SUMMARY_BATCH = 200;
const TITLE_CHARS = 110;
const NCBI_GAP_MS = 350;    // NCBI allows 3 requests a second without a key

const wait = ms => new Promise(r => setTimeout(r, ms));
let lastNcbi = 0;
async function ncbi(path, params, post) {
  const gap = lastNcbi + NCBI_GAP_MS - Date.now();
  if (gap > 0) await wait(gap);
  lastNcbi = Date.now();
  const body = new URLSearchParams({ db: 'pubmed', retmode: 'json', tool: 'mff-ai', ...params });
  const res = await fetch(post ? `${EUTILS}/${path}` : `${EUTILS}/${path}?${body}`, {
    method: post ? 'POST' : 'GET', body: post ? body : undefined, signal: AbortSignal.timeout(NCBI_TIMEOUT_MS)
  }).catch((err) => { throw new Error(err.name === 'TimeoutError' ? 'PubMed did not answer in time' : 'PubMed could not be reached'); });
  if (!res.ok) throw new Error(`PubMed answered HTTP ${res.status}`);
  return res.json();
}

async function esearch(term, retmax) {
  const d = await ncbi('esearch.fcgi', { term, retmax: String(retmax), sort: 'pub_date' }, true);
  const r = d.esearchresult;
  if (!r || r.ERROR) throw new Error(`PubMed refused the search${r && r.ERROR ? `: ${r.ERROR}` : ''}`);
  return { count: Number(r.count) || 0, ids: r.idlist || [], translation: r.querytranslation || '' };
}

async function summaries(ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += SUMMARY_BATCH) {
    const d = await ncbi('esummary.fcgi', { id: ids.slice(i, i + SUMMARY_BATCH).join(',') }, true);
    const r = d.result || {};
    for (const uid of r.uids || []) {
      const x = r[uid] || {};
      const doi = (x.articleids || []).find(a => a.idtype === 'doi');
      out.set(uid, {
        pmid: uid,
        year: (/\d{4}/.exec(x.pubdate || x.sortpubdate || '') || [''])[0],
        journal: x.source || x.fulljournalname || '',
        title: String(x.title || '').replace(/\s+/g, ' ').trim(),
        doi: doi ? doi.value : ''
      });
    }
  }
  return out;
}

async function europePmc(query, wantIds) {
  const q = new URLSearchParams({ query, format: 'json', resultType: 'idlist', pageSize: wantIds ? '1000' : '1' });
  try {
    const res = await fetch(`${EPMC}?${q}`, { signal: AbortSignal.timeout(EPMC_TIMEOUT_MS) });
    if (!res.ok) return { error: `Europe PMC answered HTTP ${res.status}` };
    const d = await res.json();
    const ids = ((d.resultList && d.resultList.result) || []).map(r => String(r.pmid || r.id)).filter(Boolean);
    return { count: Number(d.hitCount) || 0, ids: wantIds ? ids : null };
  } catch (err) {
    return { error: err.name === 'TimeoutError' ? `Europe PMC did not answer within ${EPMC_TIMEOUT_MS / 1000} s` : 'Europe PMC could not be reached' };
  }
}

const cleanWords = s => fold(s).replace(/[^a-z0-9 -]/g, ' ').replace(/\s+/g, ' ').trim();

async function run(args) {
  const name = parseName(args.name);
  if (!name.initials) throw new Error('give at least the first initial with the surname, for example "Smith J" or "Jane Smith": a surname alone matches far too many people');
  // initials typed as initials are used as given; from written-out names only the first (PubMed often has no middle initial)
  const initials = name.given ? name.initials.charAt(0) : name.initials;
  const surname = cleanWords(name.surname);
  const author = `${surname} ${initials.toLowerCase()}`;
  const affiliation = args.affiliation ? cleanWords(String(args.affiliation)).slice(0, 100) : '';
  // each word must be in the affiliation; PubMed finds nothing for a stop word ("of", "the"), so those are left out
  const STOP = new Set(['of', 'the', 'and', 'for', 'in', 'at', 'de', 'du', 'des', 'la', 'le', 'a', 'an', 'to', 'on']);
  const affWords = affiliation.split(' ').filter(w => w && !STOP.has(w));
  const narrow = affWords.length ? ` AND ${affWords.map(w => `${w}[Affiliation]`).join(' AND ')}` : '';
  const term = `${author}[Author]${narrow}`;
  const start = Math.max(0, Math.floor(Number(args.start) || 0));
  const rows = Math.min(MAX_ROWS, Math.max(1, Math.floor(Number(args.rows) || DEFAULT_ROWS)));

  const epmcQuery = `AUTH:"${author}" AND SRC:MED${affiliation ? ` AND AFF:"${affiliation}"` : ''}`;
  const epmcPromise = europePmc(epmcQuery, true);
  const main = await esearch(term, MAX_IDS);
  // unquoted: PubMed then matches the full name as a prefix ("Smith, Jane" finds "Smith, Jane M"); quoted it would not
  const full = name.given ? await esearch(`${surname}, ${cleanWords(name.given)}[Full Author Name]${narrow}`, 0) : null;
  const all = main.ids;
  const sums = all.length ? await summaries(all) : new Map();
  const epmc = await epmcPromise;

  const who = `${name.surname} ${initials}`;
  const lines = [
    `Publications of ${who} in PubMed (search ${term}, the same search and count as PubMed's own author search; it matches everyone with this surname and these initials).`,
    `PubMed: ${main.count} publications.${full ? ` With the full name (${surname}, ${cleanWords(name.given)}[Full Author Name]; PubMed has full names from 2002 on, and some journals give only initials): ${full.count}.` : ''}`
  ];
  if (epmc.error) lines.push(`Europe PMC: not checked (${epmc.error}).`);
  else {
    lines.push(`Europe PMC (${epmcQuery}): ${epmc.count} publications.`);
    if (epmc.ids && epmc.count <= 1000 && main.count <= MAX_IDS) {
      const p = new Set(all);
      const e = new Set(epmc.ids);
      const onlyP = all.filter(x => !e.has(x));
      const onlyE = epmc.ids.filter(x => !p.has(x));
      const show = l => (l.length ? `${l.slice(0, 30).join(' ')}${l.length > 30 ? ` and ${l.length - 30} more` : ''}` : 'none');
      lines.push(onlyP.length || onlyE.length
        ? `Differences: only in PubMed ${onlyP.length} (${show(onlyP)}); only in Europe PMC ${onlyE.length} (${show(onlyE)}). The two index author names slightly differently and update on different days; PubMed's count is the reference.`
        : 'PubMed and Europe PMC list exactly the same PMIDs.');
    }
  }
  if (main.count > all.length) lines.push(`Only the newest ${all.length} PMIDs are listed by year; narrow the search (affiliation) to see the rest.`);
  const page = all.slice(start, start + rows);
  const end = start + page.length;
  lines.push(`Listed in full below: ${page.length ? `${start + 1} to ${end}` : 'none'} of ${all.length}, newest first.${end < all.length ? ` More: use start=${end}.` : ''}`);
  lines.push('In the answer: give the PubMed total (and the Europe PMC one), say that other people with the same surname and initials are included, '
    + 'and give the complete list of PMIDs by year, every PMID written out in full; give titles for the publications listed in full.');
  const byYear = new Map();
  for (const id of all) {
    const y = (sums.get(id) || {}).year || 'unknown year';
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y).push(id);
  }
  lines.push('', 'PMIDs by year:');
  for (const [y, ids] of byYear) lines.push(`${y} (${ids.length}): ${ids.join(' ')}`);
  lines.push('', 'Publications (PMID | year | journal | title | DOI):');
  for (const id of page) {
    const s = sums.get(id) || { year: '', journal: '', title: '', doi: '' };
    const t = s.title.length > TITLE_CHARS ? `${s.title.slice(0, TITLE_CHARS - 1)}…` : s.title;
    lines.push(`${id} | ${s.year} | ${s.journal} | ${t} | ${s.doi || '-'}`);
  }
  return lines.join('\n');
}

const OPERATION = {
  source: 'PubMed (NCBI) and Europe PMC',
  name: 'publications_by_author',
  tool: {
    name: 'publications_by_author (built into this module)',
    description: 'ALL publications of one person in PubMed: use this for any question about the papers or publications of a named person '
      + '(do not use search or web search for that). Give the name as written ("Jane Smith", "Smith J", "Smith, J. M."); accents do not matter. '
      + 'Returns PubMed\'s exact total (the same as PubMed\'s own author search), the full-name total when a first name is given, '
      + 'the Europe PMC total with the PMIDs found by only one of them, every PMID by year, and title, journal, year and DOI for each '
      + `publication listed in full (${DEFAULT_ROWS} by default, at most ${MAX_ROWS}; start for paging). `
      + 'affiliation narrows to papers whose author affiliations contain those words (for a common name).',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'The person\'s name, for example "Jane Smith" or "Smith J"' },
        affiliation: { type: 'string', description: 'Optional words of the affiliation, for example a university or institute name' },
        start: { type: 'integer', description: 'First publication to list in full (default 0)' },
        rows: { type: 'integer', description: `How many to list in full (default ${DEFAULT_ROWS}, at most ${MAX_ROWS})` }
      },
      required: ['name']
    }
  },
  run
};

module.exports = { OPERATION, run };
