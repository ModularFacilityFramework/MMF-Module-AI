// A table in an answer, with core's two sort buttons per column. The sort is kept per user for each
// table (ai.chat.table.<answer>.<place in the answer>). Without core's sorting it is a plain table.
import React, { useContext } from 'react';
import { TableCore, TableOwner } from './tableSort';
import css from './chat.module.css';

const textOf = n => (n.type === 'text' ? n.value : (n.children || []).map(textOf).join(''));
const tags = (n, ...names) => ((n && n.children) || []).filter(c => c.type === 'element' && names.includes(c.tagName));
const kids = el => (el ? React.Children.toArray(el.props.children).filter(React.isValidElement) : []);

function Sorted({ coreApi, node, children, rememberAs }) {
  const { SortHeader } = coreApi.ui;
  const parts = kids({ props: { children } });
  const ths = kids(kids(parts.find(p => p.type === 'thead'))[0]);
  const trs = kids(parts.find(p => p.type === 'tbody'));
  const source = tags(tags(node, 'tbody')[0], 'tr');
  const rows = trs.map((tr, i) => ({ tr, cells: tags(source[i], 'td', 'th').map(c => textOf(c).trim()) }));
  const table = coreApi.useSortedRows(rows, Object.fromEntries(ths.map((th, c) => [`c${c}`, r => r.cells[c]])), { rememberAs });
  const headText = tags(tags(tags(node, 'thead')[0], 'tr')[0], 'th', 'td').map(c => textOf(c).trim());
  return (
    <table>
      <thead>
        <tr>
          {ths.map((th, c) => (
            // eslint-disable-next-line react/no-array-index-key
            <SortHeader key={c} table={table} column={`c${c}`} label={headText[c] || `column ${c + 1}`} style={th.props.style}>{th.props.children}</SortHeader>
          ))}
        </tr>
      </thead>
      <tbody>{table.rows.map(r => r.tr)}</tbody>
    </table>
  );
}

function AnswerTable({ node, children }) {
  const coreApi = useContext(TableCore);
  const owner = useContext(TableOwner);
  const at = (node && node.position && node.position.start && node.position.start.offset) || 0;
  const sortable = coreApi && coreApi.useSortedRows && coreApi.ui && coreApi.ui.SortHeader && node;
  return (
    <div className={css.tableWrap}>
      {sortable ? <Sorted coreApi={coreApi} node={node} rememberAs={`ai.chat.table.${owner}.${at}`}>{children}</Sorted> : <table>{children}</table>}
    </div>
  );
}

export default AnswerTable;
