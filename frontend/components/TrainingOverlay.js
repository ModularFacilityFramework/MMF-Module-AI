// The marks of one image drawn over it (SVG in the image's own pixels), and the
// tools that add and edit them. A mark's units ("fraction" of the width and
// height, or "px") decide how it scales; marks added here are fractions, and a
// mark edited here keeps its units.
// Tools: select (click a mark; a selected contour shows its corners: drag a
// corner to move it, drag a midpoint to add one, double-click a corner to
// remove it), point (click), box (drag), polygon (click the corners; close on
// the first corner, with a double-click or Enter; Backspace takes the last
// corner back, Escape cancels) and trace (draw the contour freehand).
import React, { useEffect, useRef, useState } from 'react';

// Core's theme colours. SVG attributes do not read CSS variables, so colours go in style.
const HI = 'var(--accent)';
const MARK = 'var(--brand-light)';
const OUTLINE = 'var(--chrome)';
const LIGHT = 'var(--on-chrome)';
const wash = pct => `color-mix(in srgb, var(--accent) ${pct}%, transparent)`;

export const TOOLS = ['select', 'point', 'box', 'polygon', 'trace'];
export const TOOL_LABEL = { select: 'Select', point: 'Add point', box: 'Add box', polygon: 'Draw contour', trace: 'Trace contour' };
export const TOOL_HELP = {
  select: 'Click a mark to select it. On a selected contour: drag a corner to move it, drag a midpoint to add a corner, double-click a corner to remove it.',
  point: 'Click on the image.',
  box: 'Drag on the image.',
  polygon: 'Click the corners; close on the first corner, with a double-click or Enter. Backspace: take the last corner back. Escape: cancel.',
  trace: 'Hold the button down and draw round the object; let go to close the contour.'
};
const r4 = v => Math.round(v * 10000) / 10000;

// Fewer points along a traced line (Ramer-Douglas-Peucker), in image pixels.
export function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const keep = new Array(points.length).fill(false);
  keep[0] = true; keep[points.length - 1] = true;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = points[a]; const [bx, by] = points[b];
    const dx = bx - ax; const dy = by - ay; const len = Math.hypot(dx, dy) || 1;
    let far = -1; let dist = 0;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs(dy * points[i][0] - dx * points[i][1] + bx * ay - by * ax) / len;
      if (d > dist) { dist = d; far = i; }
    }
    if (far > 0 && dist > tolerance) { keep[far] = true; stack.push([a, far], [far, b]); }
  }
  return points.filter((p, i) => keep[i]);
}

export default function Overlay({ image, marks, selected, tool, onAdd, onSelect, onChange, readOnly, colourOf, zoom = 1 }) {
  const svg = useRef(null);
  const [drag, setDrag] = useState(null); // a box being drawn
  const [poly, setPoly] = useState(null); // corners of a contour being drawn (image px)
  const [trace, setTrace] = useState(null); // a freehand line being drawn (image px)
  const [move, setMove] = useState(null); // { i, k, points } a corner being dragged
  const W = image.width || 1000; const H = image.height || 1000;
  const unit = Math.max(W, H) / zoom; // handles and names keep their size on screen when zoomed
  const px = (m, k, v) => (m.units === 'px' ? v : v * (k === 'x' ? W : H));
  const toUnits = (m, p) => (m.units === 'px' ? [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10] : [r4(p[0] / W), r4(p[1] / H)]);
  const at = (e) => {
    const p = svg.current.createSVGPoint(); p.x = e.clientX; p.y = e.clientY;
    const q = p.matrixTransform(svg.current.getScreenCTM().inverse());
    return { x: Math.min(W, Math.max(0, q.x)), y: Math.min(H, Math.max(0, q.y)) };
  };
  const capture = (e) => { try { svg.current.setPointerCapture(e.pointerId); } catch (err) { /* no capture: the drag still works inside the image */ } };
  const near = unit / 70;

  const closePoly = (corners) => {
    setPoly(null);
    if (corners && corners.length >= 3) onAdd({ kind: 'polygon', points: corners.map(p => [r4(p[0] / W), r4(p[1] / H)]) });
  };
  // Keys for the contour being drawn. Other keys are left to the page.
  useEffect(() => {
    if (!poly) return undefined;
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setPoly(null); }
      else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); closePoly(poly); }
      else if (e.key === 'Backspace') { e.preventDefault(); e.stopPropagation(); setPoly(p => (p.length > 1 ? p.slice(0, -1) : null)); }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { setPoly(null); setTrace(null); setDrag(null); }, [tool, image]);

  const down = (e) => {
    if (readOnly || e.button > 0) return;
    if (tool === 'select') { onSelect(null); return; }
    const p = at(e);
    if (tool === 'point') { onAdd({ kind: 'point', x: r4(p.x / W), y: r4(p.y / H) }); return; }
    if (tool === 'polygon') {
      if (poly && poly.length >= 3 && Math.hypot(poly[0][0] - p.x, poly[0][1] - p.y) < near) { closePoly(poly); return; }
      setPoly(c => [...(c || []), [p.x, p.y]]);
      return;
    }
    capture(e);
    if (tool === 'trace') { setTrace([[p.x, p.y]]); return; }
    setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
  };
  const moving = (e) => {
    if (move) {
      const p = at(e);
      setMove(mv => ({ ...mv, points: mv.points.map((q, k) => (k === mv.k ? [p.x, p.y] : q)) }));
    } else if (drag) { const p = at(e); setDrag(d => ({ ...d, x1: p.x, y1: p.y })); }
    else if (trace) {
      const p = at(e); const last = trace[trace.length - 1];
      if (Math.hypot(p.x - last[0], p.y - last[1]) > unit / 300) setTrace(t => [...t, [p.x, p.y]]);
    }
  };
  const up = () => {
    if (move) {
      const m = marks.find(x => x.i === move.i).m;
      const before = (m.points || []).map(p => [px(m, 'x', p[0]), px(m, 'y', p[1])]);
      const same = move.points.length === before.length && move.points.every((p, k) => Math.hypot(p[0] - before[k][0], p[1] - before[k][1]) < 0.5);
      if (!same) onChange(move.i, { ...m, points: move.points.map(p => toUnits(m, p)) });
      setMove(null);
      return;
    }
    if (trace) {
      const pts = simplify(trace, unit / 500);
      setTrace(null);
      if (pts.length >= 3) onAdd({ kind: 'polygon', points: pts.map(p => [r4(p[0] / W), r4(p[1] / H)]) });
      return;
    }
    if (!drag) return;
    const x = Math.min(drag.x0, drag.x1); const y = Math.min(drag.y0, drag.y1);
    const w = Math.abs(drag.x1 - drag.x0); const h = Math.abs(drag.y1 - drag.y0);
    setDrag(null);
    if (w >= 2 && h >= 2) onAdd({ kind: 'box', x: r4(x / W), y: r4(y / H), w: r4(w / W), h: r4(h / H) });
  };

  const colour = (m, i) => (i === selected ? HI : (colourOf && colourOf(m, i)) || MARK);
  const stroke = { fill: 'none', strokeWidth: 2 / zoom, vectorEffect: 'non-scaling-stroke' };
  const handle = unit / 160;
  const sel = !readOnly && tool === 'select' ? marks.find(x => x.i === selected && x.m.kind === 'polygon') : null;
  const selPoints = sel ? (move && move.i === sel.i ? move.points : (sel.m.points || []).map(p => [px(sel.m, 'x', p[0]), px(sel.m, 'y', p[1])])) : null;
  const startMove = (e, k, points) => { e.stopPropagation(); capture(e); setMove({ i: sel.i, k, points }); };

  return (
    <svg ref={svg} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" data-testid="training-overlay"
      style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', userSelect: 'none', cursor: readOnly || tool === 'select' ? 'default' : 'crosshair', touchAction: 'none' }}
      onPointerDown={down} onPointerMove={moving} onPointerUp={up}
      onDoubleClick={(e) => {
        // On a selected contour a double-click on a corner removes it. (It is handled here: the
        // corner's first click captured the pointer, so the double-click reaches the image.)
        if (sel && selPoints.length > 3) {
          const p = at(e);
          const k = selPoints.findIndex(q => Math.hypot(q[0] - p.x, q[1] - p.y) < handle * 2);
          if (k >= 0) onChange(sel.i, { ...sel.m, points: selPoints.filter((x, j) => j !== k).map(x => toUnits(sel.m, x)) });
          return;
        }
        // a double-click ends the contour; its two clicks left the same corner twice
        if (tool !== 'polygon' || !poly) return;
        const c = poly.filter((p, k) => k === 0 || Math.hypot(p[0] - poly[k - 1][0], p[1] - poly[k - 1][1]) > near / 4);
        closePoly(c);
      }}>
      {marks.map(({ m, i }) => {
        const x = px(m, 'x', m.x || 0); const y = px(m, 'y', m.y || 0);
        const name = `${i + 1}${m.label ? ` ${m.label}` : ''}${Number.isInteger(m.number) ? ` #${m.number}` : ''}`;
        const pts = sel && sel.i === i ? selPoints : m.kind === 'polygon' ? (m.points || []).map(p => [px(m, 'x', p[0]), px(m, 'y', p[1])]) : null;
        let shape;
        if (m.kind === 'box') shape = <rect x={x} y={y} width={px(m, 'x', m.w || 0)} height={px(m, 'y', m.h || 0)} {...stroke} style={{ stroke: colour(m, i) }} />;
        else if (m.kind === 'polygon') shape = <polygon points={pts.map(p => p.join(',')).join(' ')} {...stroke} style={{ stroke: colour(m, i), fill: i === selected ? wash(8) : 'none' }} />;
        else {
          shape = (
            <>
              <circle cx={x} cy={y} r={unit / 120} {...stroke} style={{ stroke: colour(m, i) }} />
              <line x1={x - unit / 60} y1={y} x2={x + unit / 60} y2={y} style={{ stroke: colour(m, i) }} strokeWidth={1 / zoom} vectorEffect="non-scaling-stroke" />
              <line x1={x} y1={y - unit / 60} x2={x} y2={y + unit / 60} style={{ stroke: colour(m, i) }} strokeWidth={1 / zoom} vectorEffect="non-scaling-stroke" />
            </>
          );
        }
        const lx = pts && pts[0] ? pts[0][0] : x + (m.kind === 'point' ? unit / 90 : 0);
        const ly = pts && pts[0] ? pts[0][1] : y;
        return (
          <g key={i} data-mark={i} onPointerDown={(e) => { if (!readOnly && tool === 'select') { e.stopPropagation(); onSelect(i); } }} style={{ cursor: !readOnly && tool === 'select' ? 'pointer' : undefined }}>
            {shape}
            <text x={lx} y={ly - unit / 150} fontSize={unit / 45} style={{ fill: colour(m, i), stroke: OUTLINE }} strokeWidth={unit / 900} paintOrder="stroke">{name}</text>
          </g>
        );
      })}
      {sel && selPoints.map((p, k) => {
        const q = selPoints[(k + 1) % selPoints.length];
        const mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
        return (
          <React.Fragment key={k}>
            <circle cx={mid[0]} cy={mid[1]} r={handle * 0.6} fillOpacity="0.5" strokeWidth={1 / zoom} vectorEffect="non-scaling-stroke" style={{ fill: LIGHT, stroke: HI, cursor: 'copy' }}
              data-testid="contour-midpoint" onPointerDown={(e) => { const pts = [...selPoints]; pts.splice(k + 1, 0, mid); startMove(e, k + 1, pts); }} />
            <rect x={p[0] - handle} y={p[1] - handle} width={handle * 2} height={handle * 2} strokeWidth={1 / zoom} vectorEffect="non-scaling-stroke" style={{ fill: HI, stroke: OUTLINE, cursor: 'move' }}
              data-testid="contour-corner"
              onPointerDown={e => startMove(e, k, selPoints)} />
          </React.Fragment>
        );
      })}
      {drag && <rect x={Math.min(drag.x0, drag.x1)} y={Math.min(drag.y0, drag.y1)} width={Math.abs(drag.x1 - drag.x0)} height={Math.abs(drag.y1 - drag.y0)}
        style={{ fill: wash(15), stroke: HI }} strokeDasharray="6 4" strokeWidth={2 / zoom} vectorEffect="non-scaling-stroke" />}
      {poly && (
        <>
          <polyline points={poly.map(p => p.join(',')).join(' ')} style={{ fill: wash(10), stroke: HI }} strokeDasharray="6 4" strokeWidth={2 / zoom} vectorEffect="non-scaling-stroke" />
          {poly.map((p, k) => <circle key={k} cx={p[0]} cy={p[1]} r={k === 0 ? near / 2 : handle * 0.8} style={{ fill: k === 0 ? wash(40) : HI, stroke: OUTLINE }} strokeWidth={1 / zoom} vectorEffect="non-scaling-stroke" />)}
        </>
      )}
      {trace && <polyline points={trace.map(p => p.join(',')).join(' ')} style={{ fill: 'none', stroke: HI }} strokeWidth={2 / zoom} vectorEffect="non-scaling-stroke" />}
    </svg>
  );
}
