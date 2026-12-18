// "What the AI can and cannot do": a status per tool or skill (tested, done,
// planned), shown at the top of Setup -> Tools (closed at first) and Setup -> Skills. Open or
// closed persists per user under the key the page passes.
import React from 'react';
import SortedTable from './SortedTable';
import * as S from './styles';

const STATUS = {
  tested: { color: S.GREEN, text: 'tested', help: 'built, and tried with real questions on the AI server' },
  done: { color: S.BLUE, text: 'done', help: 'built, not yet tried in real answers' },
  planned: { color: S.GREY, text: 'planned', help: 'not built yet' }
};

const ORDER = { tested: 1, done: 2, planned: 3 };

function Overview({ title, items, coreApi, stateKey, defaultOpen = true }) {
  const [open, setOpen] = coreApi.usePageState(stateKey, defaultOpen, [true, false]);
  const count = k => items.filter(i => i.status === k).length;
  return (
    <div style={{ marginBottom: '15px' }} data-testid="overview">
      <div className="mff-box-title" style={{ marginTop: 0, cursor: 'pointer' }} onClick={() => setOpen(o => !o)}>
        {open ? '▾' : '▸'} {title}: {count('tested')} tested, {count('done')} done, {count('planned')} planned
      </div>
      {open && (
        <div>
          <SortedTable
            coreApi={coreApi}
            rows={items}
            rememberAs={`${stateKey}.table`}
            columns={{ status: { value: i => ORDER[i.status], type: 'number' }, name: i => i.name, note: i => i.note }}
            head={[{ key: 'status', label: 'Status', style: { width: '110px' } }, { key: 'name', label: 'What' }, { key: 'note', label: 'Note' }]}
            rowKey={i => i.name}
            renderRow={i => (
              <tr>
                <td style={{ padding: '6px 12px' }}><span className={S.chipClass(STATUS[i.status].color)} title={STATUS[i.status].help}>{STATUS[i.status].text}</span></td>
                <td style={{ padding: '6px 12px' }}>{i.name}</td>
                <td className="mff-muted" style={{ padding: '6px 12px' }}>{i.note}</td>
              </tr>
            )}
          />
          <div className="mff-meta" style={{ padding: '6px 12px' }}>Tested: {STATUS.tested.help}. Done: {STATUS.done.help}. Planned: {STATUS.planned.help}.</div>
        </div>
      )}
    </div>
  );
}

export default Overview;
