// What this module still needs of its own from styles: core's theme colours (the same strings as
// coreApi.theme.color, for inline colours), a light wash of a colour, and the two helpers that
// turn a colour kind into core's shared button and chip classes (mff-btn, mff-chip in
// core/styles/shared.css). Everything else is core's classes.

export const C = {
  brand: 'var(--brand)',
  brandLight: 'var(--brand-light)',
  chrome: 'var(--chrome)',
  onChrome: 'var(--on-chrome)',
  accent: 'var(--accent)',
  info: 'var(--info)',
  danger: 'var(--danger)',
  ink: 'var(--ink)',
  inkMuted: 'var(--ink-muted)',
  surface: 'var(--surface)',
  surfaceAlt: 'var(--surface-alt)',
  line: 'var(--line)',
  ok: 'var(--status-ok)',
  warn: 'var(--status-warn)',
  bad: 'var(--status-danger)'
};
// A light wash of a theme colour over the page background (selected rows, banners).
export const tint = (colour, pct = 12) => `color-mix(in srgb, ${colour} ${pct}%, var(--surface))`;

// Kinds of button and chip: GREEN and BLUE are the main action (brand), RED delete only, GREY a
// secondary button (outlined), INFO a light action; on a chip, 'warning' is the warning tint.
export const GREEN = C.ok;
export const RED = C.danger;
export const BLUE = C.brand;
export const GREY = 'secondary';
export const INFO = C.info;

const BUTTON = { [GREEN]: 'mff-btn mff-btn-primary', [BLUE]: 'mff-btn mff-btn-primary', [RED]: 'mff-btn mff-btn-danger', [INFO]: 'mff-btn mff-btn-accent', [GREY]: 'mff-btn' };
export const btn = color => BUTTON[color] || 'mff-btn mff-btn-primary';

const CHIP = { [GREEN]: 'mff-chip-ok', [BLUE]: 'mff-chip-brand', [RED]: 'mff-chip-danger', [INFO]: 'mff-chip-info', [GREY]: 'mff-chip-outline', warning: 'mff-chip-warn' };
export const chipClass = color => `mff-chip ${CHIP[color] || 'mff-chip-muted'}`;
