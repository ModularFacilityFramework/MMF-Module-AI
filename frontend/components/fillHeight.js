// Make an element fill the window down to its bottom edge (less core's 8 px page padding),
// wherever core's bars leave it: 62 px of bars normally, none in Focus mode. Measured again
// when the window or any container above it changes size (a banner above), and after a click or
// a key (Focus mode is turned on and off with a button, F and Esc, which may move it without
// resizing anything).
// Returns a callback ref: the element may appear later (after loading).
import { useCallback, useEffect, useRef } from 'react';

const BOTTOM = 8;

export default function useFillHeight() {
  const stop = useRef(null);
  useEffect(() => () => { if (stop.current) stop.current(); }, []);
  return useCallback((el) => {
    if (stop.current) { stop.current(); stop.current = null; }
    if (!el) return;
    let frame = 0;
    let later = 0;
    let last = '';
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const top = el.getBoundingClientRect().top + window.scrollY;
        const v = `${Math.max(0, Math.round(top)) + BOTTOM}px`;
        if (v !== last) { last = v; el.style.setProperty('--ai-chat-offset', v); }
      });
    };
    const soon = () => { measure(); clearTimeout(later); later = setTimeout(measure, 150); };
    measure();
    window.addEventListener('resize', measure);
    document.addEventListener('click', soon, true);
    document.addEventListener('keyup', soon, true);
    const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    if (ro) for (let n = el.parentElement; n; n = n.parentElement) ro.observe(n);
    stop.current = () => {
      cancelAnimationFrame(frame); clearTimeout(later);
      window.removeEventListener('resize', measure);
      document.removeEventListener('click', soon, true);
      document.removeEventListener('keyup', soon, true);
      if (ro) ro.disconnect();
    };
  }, []);
}
