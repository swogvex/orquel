import { useEffect, useRef } from 'react';

/** The website hero's ASCII field (design DefCampo): same ramp, same wave, much quieter. */
const RAMP = ' .·:-=+*#%@';
const CELL_W = 8;
const CELL_H = 16;
/** The wave moves this many times per second; the pointer glow follows the pointer at screen rate. */
const WAVE_FPS = 6;
/** Radius of the pointer glow, in cells. */
const GLOW = 8;

/**
 * Living background for the chat: a slow wave of characters in a colour barely above the page.
 * It never takes the pointer or focus, pauses while hidden, unfocused or with reduced motion, and
 * reads its colour from `--field`, so night and day both work.
 *
 * Cost per frame is one sin per column and one cos per row (not per character), and the glow only
 * touches the cells inside its radius, so following the pointer stays smooth.
 */
export function ChatField({ active }: { active: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  // Read by the loop, which is set up once.
  const on = useRef(active);
  const resync = useRef<() => void>(() => undefined);
  useEffect(() => {
    on.current = active;
    resync.current();
  }, [active]);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext('2d', { alpha: true });
    if (!el || !ctx) return;
    let t = 0;
    let waveTimer = 0;
    let frame = 0;
    let mx = -999;
    let my = -999;
    let width = 0;
    let height = 0;
    let colour = '#34373c';
    let font = '13px monospace';

    const still = () =>
      document.documentElement.dataset['motion'] === 'reduce' ||
      (document.documentElement.dataset['motion'] !== 'full' &&
        matchMedia('(prefers-reduced-motion: reduce)').matches);
    const running = () => on.current && !still() && !document.hidden && document.hasFocus();

    /** Size and theme: read only when they change, never per frame. */
    const measure = () => {
      const dpr = devicePixelRatio || 1;
      const r = el.getBoundingClientRect();
      width = r.width;
      height = r.height;
      if (el.width !== Math.round(width * dpr) || el.height !== Math.round(height * dpr)) {
        el.width = Math.round(width * dpr);
        el.height = Math.round(height * dpr);
      }
      const style = getComputedStyle(el);
      colour = style.getPropertyValue('--field').trim() || colour;
      font = `13px ${style.fontFamily}`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    const draw = () => {
      if (!width || !height) return;
      ctx.clearRect(0, 0, width, height);
      ctx.fillStyle = colour;
      ctx.font = font;
      ctx.textBaseline = 'top';
      const cols = Math.ceil(width / CELL_W);
      const rows = Math.ceil(height / CELL_H);
      const sx = new Float32Array(cols);
      for (let x = 0; x < cols; x++) sx[x] = Math.sin(x * 0.07 + t);
      const chars = new Array<string>(cols);
      for (let y = 0; y < rows; y++) {
        const cy = Math.cos(y * 0.19 - t * 0.6);
        const near = Math.abs(y - my) < GLOW;
        for (let x = 0; x < cols; x++) {
          const w = 0.5 + 0.5 * (sx[x] ?? 0) * cy;
          let v = w * w * 0.5;
          if (near) {
            const dx = (x - mx) * 0.47;
            const dy = y - my;
            const d2 = dx * dx + dy * dy;
            if (d2 < GLOW * GLOW) v += (1 - Math.sqrt(d2) / GLOW) * 0.5;
          }
          chars[x] = RAMP[Math.min(RAMP.length - 1, Math.floor(v * RAMP.length))] ?? ' ';
        }
        ctx.fillText(chars.join(''), 0, y * CELL_H);
      }
    };

    /** One draw on the next screen frame, however many events asked for it. */
    const request = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          draw();
        });
    };
    const startWave = () => {
      clearInterval(waveTimer);
      waveTimer = 0;
      if (running())
        waveTimer = window.setInterval(() => {
          t += 0.035;
          request();
        }, 1000 / WAVE_FPS);
    };
    const sync = () => {
      if (!on.current) {
        clearInterval(waveTimer);
        waveTimer = 0;
        return;
      }
      measure();
      request();
      startWave();
    };
    resync.current = sync;

    // The pointer brightens the field around it, like the website hero, at screen rate.
    const host = el.parentElement;
    const onMove = (e: PointerEvent) => {
      if (!running()) return;
      const r = el.getBoundingClientRect();
      mx = (e.clientX - r.left) / CELL_W;
      my = (e.clientY - r.top) / CELL_H;
      request();
    };
    const onLeave = () => {
      mx = -999;
      my = -999;
      request();
    };
    const resize = new ResizeObserver(() => {
      if (!on.current) return;
      measure();
      request();
    });
    resize.observe(el);
    host?.addEventListener('pointermove', onMove, { passive: true });
    host?.addEventListener('pointerleave', onLeave);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('focus', sync);
    window.addEventListener('blur', sync);
    const scheme = matchMedia('(prefers-color-scheme: dark)');
    scheme.addEventListener('change', sync);
    const theme = new MutationObserver(sync);
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-motion', 'data-theme'],
    });
    sync();
    return () => {
      cancelAnimationFrame(frame);
      clearInterval(waveTimer);
      resize.disconnect();
      theme.disconnect();
      host?.removeEventListener('pointermove', onMove);
      host?.removeEventListener('pointerleave', onLeave);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('focus', sync);
      window.removeEventListener('blur', sync);
      scheme.removeEventListener('change', sync);
      resync.current = () => undefined;
    };
  }, []);

  return <canvas ref={canvas} className="chat-field" aria-hidden="true" />;
}
