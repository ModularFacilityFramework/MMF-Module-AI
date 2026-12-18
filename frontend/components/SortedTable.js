// Every table of this module, sorted with core's shared table sorting (core
// 0.1.223: coreApi.useSortedRows + coreApi.ui.SortHeader): two buttons per
// column (ascending, descending), natural order, and the choice kept per user
// under <rememberAs>.sort. No home-made sorting anywhere else.
//
// head: [{ key, label, style?, tip? }] in column order; tip is what the header shows instead of
// the label (the label wrapped in a help tip), the label stays the sort buttons' name. A key with an entry in
// `columns` gets the sort buttons; a key without one (actions) is a plain
// header. columns: core's column definitions, given raw values (timestamps,
// numbers), not formatted text.
//
// A table longer than SEARCH_FROM rows gets a search box above it (rule 4b): it
// filters as you type, over the text of every column, and is kept per user under
// <rememberAs>.search. A table whose page has its own search says search={false}.
import React from 'react';
import { formatDateTime } from './dates';

const SEARCH_FROM = 8;

// The text a row is searched in: each column's value, dates as they are shown.
function textOf(row, columns) {
  return Object.values(columns).map((def) => {
    const get = typeof def === 'function' ? def : def.value;
    const v = get(row);
    if (v === null || v === undefined || v === '') return '';
    return typeof def !== 'function' && def.type === 'date' ? `${v} ${formatDateTime(v)}` : String(v);
  }).join(' ').toLowerCase();
}

function SortedTable({ coreApi, rows, columns, rememberAs, defaultSort = null, head, rowKey, renderRow, wrapperStyle, testId, search = true }) {
  const [typed, setTyped] = coreApi.usePageState(`${rememberAs}.search`, '', v => typeof v === 'string');
  const searchable = search && rows.length > SEARCH_FROM;
  const q = searchable ? typed.trim().toLowerCase() : '';
  const shown = q ? rows.filter(r => textOf(r, columns).includes(q)) : rows;
  const table = coreApi.useSortedRows(shown, columns, { rememberAs, defaultSort });
  const { SortHeader } = coreApi.ui;
  return (
    <>
    {searchable && (
      <div className="mff-toolbar" style={{ marginBottom: '6px' }}>
        <input type="search" className="mff-input" placeholder="Search this table" aria-label="Search this table" value={typed} onChange={e => setTyped(e.target.value)} />
        {q && <span className="mff-meta">{shown.length} of {rows.length}</span>}
      </div>
    )}
    <div className="mff-table-wrap" style={wrapperStyle} data-testid={testId}>
      <table className="mff-table">
        <thead>
          <tr>
            {head.map(h => (columns[h.key]
              ? <SortHeader key={h.key} table={table} column={h.key} label={h.label} style={h.style}>{h.tip || h.label}</SortHeader>
              : <th key={h.key} style={h.style}>{h.tip || h.label}</th>))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map(r => <React.Fragment key={rowKey(r)}>{renderRow(r)}</React.Fragment>)}
        </tbody>
      </table>
    </div>
    {q && !shown.length && <div className="mff-empty">Nothing matches.</div>}
    </>
  );
}

export default SortedTable;
