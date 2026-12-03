// Review of a multi-view episode (a rotation: one image per goniometer angle,
// e.g. Scouteum's crystal volume): the result (volume, calibration, overall
// agreement), a strip of every view's agreement score with outliers flagged,
// and a verdict per view (approve or reject; "unchecked" clears a saved one), kept
// in page state until it is sent to Nucleo (0.20.0: validation.images). Table: ai.training.views.
import React from 'react';
import SortedTable from './SortedTable';
import * as S from './styles';

export const VIEW_THRESHOLD = 0.8; // below this agreement a view is flagged when the record names no outliers
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
export const angleOf = img => num(img && img.meta && (img.meta.angle_deg ?? img.meta.angle ?? img.meta.omega));

// A record is reviewed view by view when it has two or more images, each with an angle.
export function isRotation(record) {
  const imgs = (record && record.images) || [];
  return imgs.length >= 2 && imgs.every(i => angleOf(i) !== null);
}

// The contour being reviewed on view i: the first polygon on it (a "crystal" one first).
export function contourOf(marks, i) {
  const here = marks.map((m, k) => ({ m, k })).filter(({ m }) => (m.image || 0) === i && m.kind === 'polygon');
  return here.find(({ m }) => m.label === 'crystal') || here[0] || null;
}

// One row per view: angle, agreement score, flagged, saved and pending verdicts.
export function viewRows(record, marks, pending) {
  const data = record.data || {};
  const outliers = Array.isArray(data.outliers) ? data.outliers : null;
  const threshold = num(data.threshold) ?? VIEW_THRESHOLD;
  const saved = {};
  const list = record.validation && Array.isArray(record.validation.images) ? record.validation.images : [];
  for (const v of list) if (Number.isInteger(v.index)) saved[v.index] = v.status;
  return record.images.map((img, i) => {
    const c = contourOf(marks, i);
    // Nucleo (crystal_volume, 0.20.0) keeps a view's agreement in the outline's data.agreement.
    const score = num(c && c.m.data && c.m.data.agreement) ?? num(c && c.m.score) ?? num(img.meta && img.meta.agreement);
    // a view whose outline a person drew is not flagged any more
    const human = Boolean(c && c.m.data && c.m.data.source === 'human');
    const flagged = !human && (outliers ? outliers.includes(i) : score !== null && score < threshold);
    return { i, n: i + 1, angle: angleOf(img), score, flagged, contour: c, source: c && c.m.data && c.m.data.source,
      saved: saved[i] || null, verdict: pending[i] === 'unchecked' ? null : pending[i] || saved[i] || null, pending: Boolean(pending[i]) };
  });
}

const VERDICT_COLOUR = { validated: S.GREEN, rejected: S.RED };
export const verdictColour = (row) => (row.verdict ? VERDICT_COLOUR[row.verdict] : row.flagged ? S.C.warn : null);
const fmt = (v, d = 0) => (v === null || v === undefined ? '-' : Number(v).toLocaleString('en-GB', { maximumFractionDigits: d, minimumFractionDigits: d }));

// The result Scouteum worked out, from record.data.
export function RotationResult({ record, rows }) {
  const d = record.data || {};
  const cal = d.calibration || {};
  const axis = cal.axis || {};
  const flagged = rows.filter(r => r.flagged).length;
  const volume = num(d.volume_um3);
  const items = [
    ['Volume', volume === null ? 'not worked out' : `${fmt(volume)} µm³`, volume === null ? null : `about a ${fmt(Math.cbrt(volume), 1)} µm cube`],
    ['Agreement', num(d.agreement) === null ? '-' : fmt(d.agreement, 2), 'of the outlines with the shape carved from all views (0 to 1)'],
    ['Views', `${rows.length}`, `${fmt(rows[0].angle, 1)}° to ${fmt(rows[rows.length - 1].angle, 1)}°${flagged ? `, ${flagged} flagged` : ''}`],
    ['Pixel size', num(cal.um_per_px) === null ? '-' : `${fmt(cal.um_per_px, 3)} µm/px`, cal.from ? `from the ${cal.from}` : null],
    ['Rotation axis', num(axis.x_px) === null && num(axis.y_px) === null ? '-' : `${num(axis.x_px) !== null ? `x ${fmt(axis.x_px, 1)} px` : `y ${fmt(axis.y_px, 1)} px`}${num(axis.tilt_deg) !== null ? `, tilt ${fmt(axis.tilt_deg, 2)}°` : ''}`, null],
    ['Image centre', Array.isArray(cal.centre_px) ? `${fmt(cal.centre_px[0], 1)}, ${fmt(cal.centre_px[1], 1)} px` : '-', null]
  ];
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 18px', margin: '8px 0', padding: '8px 10px', background: S.C.surfaceAlt, borderRadius: '4px' }} data-testid="rotation-result">
      {items.map(([k, v, hint]) => (
        <div key={k} style={{ minWidth: '120px' }}>
          <div style={S.small}>{k}</div>
          <div style={{ fontWeight: 600 }}>{v}</div>
          {hint && <div style={{ ...S.small, fontSize: '11px' }}>{hint}</div>}
        </div>
      ))}
    </div>
  );
}

// Every view's score as a bar, coloured by its verdict (green approved, red rejected,
// light red flagged); click a bar to go to that view.
export function ScoreStrip({ rows, index, onGo }) {
  const w = 12; const h = 46;
  return (
    <svg viewBox={`0 0 ${rows.length * w} ${h + 14}`} style={{ width: '100%', maxWidth: `${rows.length * 16}px`, height: '62px', display: 'block', margin: '6px 0' }} data-testid="score-strip" role="img"
      aria-label="Agreement score of every view">
      <line x1="0" x2={rows.length * w} y1={h - VIEW_THRESHOLD * h} y2={h - VIEW_THRESHOLD * h} style={{ stroke: S.C.line }} strokeDasharray="2 2" strokeWidth="0.5" />
      {rows.map((r) => {
        const s = r.score ?? 0;
        return (
          <g key={r.i} onClick={() => onGo(r.i)} style={{ cursor: 'pointer' }} data-view={r.i}>
            <rect x={r.i * w} y="0" width={w} height={h + 14} style={{ fill: r.i === index ? S.tint(S.C.brand) : 'transparent' }} />
            <rect x={r.i * w + 2} y={h - s * h} width={w - 4} height={Math.max(1, s * h)} style={{ fill: verdictColour(r) || S.C.inkMuted }} opacity={r.pending ? 0.6 : 1} />
            {r.flagged && <text x={r.i * w + w / 2} y={h + 11} fontSize="9" textAnchor="middle" style={{ fill: S.C.warn }}>!</text>}
            <title>{`View ${r.n}, ${r.angle}°: score ${r.score ?? '-'}${r.flagged ? ', flagged' : ''}${r.verdict ? `, ${r.verdict === 'validated' ? 'approved' : 'rejected'}${r.pending ? ' (not sent yet)' : ''}` : ''}`}</title>
          </g>
        );
      })}
    </svg>
  );
}

export function ViewTable({ coreApi, rows, index, onGo }) {
  return (
    <SortedTable
      coreApi={coreApi}
      rows={rows}
      rememberAs="ai.training.views"
      defaultSort={{ column: 'n', direction: 'asc' }}
      wrapperStyle={{ maxHeight: '260px' }}
      testId="training-views"
      columns={{ n: { value: r => r.n, type: 'number' }, angle: { value: r => r.angle, type: 'number' }, score: { value: r => r.score, type: 'number' },
        flagged: r => (r.flagged ? 'flagged' : ''), verdict: r => (r.verdict === 'validated' ? 'approved' : r.verdict || ''), source: r => (r.contour ? r.source : 'no outline') }}
      head={[{ key: 'n', label: 'View' }, { key: 'angle', label: 'Angle (°)' }, { key: 'score', label: 'Agreement' }, { key: 'flagged', label: 'Flag' },
        { key: 'verdict', label: 'Verdict' }, { key: 'source', label: 'Outline from' }]}
      rowKey={r => r.i}
      renderRow={r => (
        <tr onClick={() => onGo(r.i)} style={{ cursor: 'pointer', backgroundColor: r.i === index ? S.tint(S.C.brand) : undefined }}>
          <td style={S.td}>{r.n}</td><td style={S.td}>{fmt(r.angle, 1)}</td><td style={S.td}>{r.score === null ? '-' : fmt(r.score, 2)}</td>
          <td style={{ ...S.td, color: S.C.warn, fontWeight: 600 }}>{r.flagged ? 'flagged' : ''}</td>
          <td style={S.td}>{r.verdict ? <span style={S.chip(VERDICT_COLOUR[r.verdict])}>{r.verdict === 'validated' ? 'approved' : 'rejected'}{r.pending ? ' *' : ''}</span> : '-'}</td>
          <td style={S.td}>{r.contour ? r.source || '-' : 'no outline'}</td>
        </tr>
      )}
    />
  );
}

export const SHORTCUTS = [
  ['← / →', 'previous / next view'], ['A', 'approve this view, go to the next'], ['R', 'reject this view, go to the next'], ['U', 'clear this view\'s verdict'],
  ['F', 'next flagged view'], ['N', 'next view without a verdict'], ['E', 'redraw this view\'s outline (trace)'], ['Esc', 'back to Select'], ['Z', 'zoom on the outline'],
  ['Shift+A', 'approve the episode (all views not rejected)'], ['Shift+R', 'reject the episode'], ['Ctrl+S', 'save an edited outline']
];
