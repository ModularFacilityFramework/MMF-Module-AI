// Shared inline styles, from docs/MFF-Core_module-ui-guide.md, "Theme and layout (core v0.1.275)".
// Colours are core's theme variables only (no hex): the same names are redefined for dark mode,
// so the module follows core's light and dark themes. Core gives the page its 8 px padding:
// no outer padding or page headings here.

// Core's theme colours (the same strings as coreApi.theme.color).
export const C = {
  brand: 'var(--brand)',
  brandLight: 'var(--brand-light)',
  brandDark: 'var(--brand-dark)',
  chrome: 'var(--chrome)',
  onChrome: 'var(--on-chrome)',
  accent: 'var(--accent)',
  onAccent: 'var(--on-accent)',
  info: 'var(--info)',
  danger: 'var(--danger)',
  ink: 'var(--ink)',
  inkMuted: 'var(--ink-muted)',
  surface: 'var(--surface)',
  surfaceAlt: 'var(--surface-alt)',
  surfaceHover: 'var(--surface-hover)',
  line: 'var(--line)',
  ok: 'var(--status-ok)',
  warn: 'var(--status-warn)',
  bad: 'var(--status-danger)'
};
// A light wash of a theme colour over the page background (selected rows, banners).
export const tint = (colour, pct = 12) => `color-mix(in srgb, ${colour} ${pct}%, var(--surface))`;

export const subTabBar = {
  display: 'flex',
  borderBottom: `1px solid ${C.line}`,
  backgroundColor: C.surfaceAlt
};

export function subTab(isActive) {
  return {
    padding: '6px 14px',
    cursor: 'pointer',
    fontSize: '13px',
    color: isActive ? C.brand : C.ink,
    backgroundColor: isActive ? C.surface : 'transparent',
    borderBottom: isActive ? `2px solid ${C.brand}` : '2px solid transparent',
    fontWeight: isActive ? 600 : 'normal'
  };
}

export const contentPanel = { paddingTop: '8px', color: C.ink };

export const loading = { textAlign: 'center', padding: '20px' };

export const empty = {
  padding: '20px',
  color: C.inkMuted,
  fontStyle: 'italic',
  border: `1px solid ${C.line}`,
  borderRadius: '4px'
};

export const errorBanner = {
  textAlign: 'center',
  padding: '20px',
  color: C.danger,
  backgroundColor: tint(C.danger, 10),
  borderRadius: '4px',
  margin: '10px 0'
};

export const warningBanner = {
  padding: '10px 14px',
  border: `1px solid ${C.warn}`,
  backgroundColor: tint(C.warn, 15),
  color: C.ink,
  borderRadius: '4px',
  margin: '0 0 15px 0',
  fontSize: '13px'
};

export const paragraph = { color: C.inkMuted, fontSize: '14px' };

// A boxed panel (help text, editors, cards).
export const panel = { border: `1px solid ${C.line}`, borderRadius: '4px', padding: '12px' };
export const infoPanel = { backgroundColor: C.surfaceAlt, border: `1px solid ${C.line}`, borderRadius: '4px', padding: '12px 16px', marginBottom: '15px', fontSize: '13px' };
export const pre = { background: C.surfaceAlt, color: C.ink, border: `1px solid ${C.line}`, borderRadius: '4px', padding: '8px', fontSize: '12px', overflow: 'auto' };

export const tableWrapper = { border: `1px solid ${C.line}`, borderRadius: '4px', overflow: 'auto' };
export const table = { width: '100%', borderCollapse: 'collapse', color: C.ink };
export const thead = { backgroundColor: C.surfaceAlt };
export const th = { padding: '12px', textAlign: 'left', borderBottom: `1px solid ${C.line}`, fontSize: '13px' };
export const td = { padding: '12px', textAlign: 'left', borderBottom: `1px solid ${C.line}`, fontSize: '13px' };
export const selectedRow = { backgroundColor: tint(C.brand) };

export function chip(color) {
  const base = { display: 'inline-block', padding: '2px 6px', margin: '1px 3px 1px 0', borderRadius: '3px', fontSize: '11px' };
  if (color === 'warning') return { ...base, backgroundColor: tint(C.warn, 30), color: C.ink };
  if (color === GREY) return { ...base, backgroundColor: C.surfaceAlt, color: C.ink, border: `1px solid ${C.line}`, padding: '1px 5px' };
  // A chip is a status: red is the status colour, not the delete/error colour.
  return { ...base, color: C.onChrome, backgroundColor: color === RED ? C.bad : color };
}

// Button kinds: GREEN and BLUE are the main action (brand), RED delete only, GREY a secondary
// button (outlined), INFO a light action. Status colours stay for chips.
export const GREEN = C.ok;
export const RED = C.danger;
export const BLUE = C.brand;
export const GREY = 'secondary';
export const INFO = C.info;

export function button(color, disabled) {
  const base = {
    padding: '5px 12px', borderRadius: '4px', fontSize: '12px',
    cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.5 : 1, marginRight: '6px'
  };
  if (color === GREY) return { ...base, color: C.ink, backgroundColor: 'transparent', border: `1px solid ${C.line}` };
  const bg = color === GREEN ? C.brand : color;
  return { ...base, color: C.onChrome, border: `1px solid ${bg}`, backgroundColor: bg };
}

export const field = { padding: '5px 8px', border: `1px solid ${C.line}`, borderRadius: '4px', fontSize: '13px', backgroundColor: C.surface, color: C.ink };
export const heading = { fontSize: '14px', fontWeight: 600, margin: '14px 0 8px' };
export const small = { color: C.inkMuted, fontSize: '12px' };
export const muted = { color: C.inkMuted };
export const successBanner = {
  padding: '10px 14px', border: `1px solid ${C.ok}`, backgroundColor: tint(C.ok, 12), color: C.ink,
  borderRadius: '4px', margin: '0 0 15px 0', fontSize: '13px'
};
