'use client';

import { useEffect, useRef } from 'react';

const RAMP = ' .·:-=+*#%@';
const WAVE_FPS = 8;
const GLOW = 9;

/**
 * The welcome field: a slow wave of characters in which the name is written with denser ones. The
 * pointer lights the characters around it at screen rate; the wave moves a few times per second.
 * It stops when hidden, off screen or with reduced motion. The page's own heading carries the words.
 *
 * It is laid out from the page: the name fills `.hero-word` and the field fades behind `.hero-copy`.
 */
export function Field() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current;
    const host = el?.parentElement;
    const ctx = el?.getContext('2d');
    if (!el || !host || !ctx) return;
    const calm = matchMedia('(prefers-reduced-motion: reduce)');
    let cols = 0;
    let rows = 0;
    // One character: its width and the height of its row. Smaller on a phone, so the name still reads.
    let cell = 7.2;
    let line = 14;
    let width = 0;
    let height = 0;
    let colours = { field: '', ink: '', live: '' };
    let letters = new Uint8Array(0);
    let bar = new Uint8Array(0);
    let shade = new Float32Array(0);
    let t = 0;
    let frame = 0;
    let timer = 0;
    let mx = -999;
    let my = -999;
    let onScreen = true;

    /** Sizes, colours and where the name goes: read only when they change. */
    const measure = () => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const root = getComputedStyle(document.documentElement);
      colours = {
        field: style.color,
        ink: root.getPropertyValue('--ink').trim(),
        live: root.getPropertyValue('--live').trim(),
      };
      const dpr = Math.min(devicePixelRatio || 1, 2);
      width = box.width;
      height = box.height;
      el.width = Math.round(width * dpr);
      el.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const word = host.querySelector('.hero-word')?.getBoundingClientRect();
      const font = Math.max(6, Math.min(12, (word?.width ?? 960) / 80));
      line = Math.round((font * 7) / 6);
      ctx.font = `700 ${font}px ${style.fontFamily}`;
      ctx.textBaseline = 'top';
      cell = ctx.measureText('M').width || cell;
      cols = Math.ceil(width / cell);
      rows = Math.ceil(height / line);

      // One pixel per character: how much of each one the name covers.
      const small = new OffscreenCanvas(cols, rows).getContext('2d', { willReadFrequently: true });
      letters = new Uint8Array(cols * rows);
      bar = new Uint8Array(cols * rows);
      if (small && word) {
        small.scale(1 / cell, 1 / line);
        small.font = `800 100px ${style.fontFamily}`;
        const size = (word.width / small.measureText('orquel_').width) * 100;
        small.font = `800 ${size}px ${style.fontFamily}`;
        small.textBaseline = 'alphabetic';
        const x = word.left - box.left;
        const y = word.top - box.top + word.height * 0.72;
        const read = (text: string, at: number, into: Uint8Array) => {
          small.clearRect(0, 0, width + cell, height + line);
          small.fillText(text, at, y);
          const { data } = small.getImageData(0, 0, cols, rows);
          for (let i = 0; i < into.length; i++) into[i] = data[i * 4 + 3] ?? 0;
        };
        read('orquel', x, letters);
        read('_', x + small.measureText('orquel').width, bar);
      }

      // The field fades behind the words, and towards the bottom edge.
      const copy = host.querySelector('.hero-copy')?.getBoundingClientRect();
      shade = new Float32Array(cols * rows).fill(1);
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < cols; x++) {
          let v = Math.min(1, (rows - y) / 8);
          if (copy) {
            const dx = Math.max(
              copy.left - box.left - x * cell,
              x * cell - (copy.right - box.left),
              0,
            );
            const dy = Math.max(
              copy.top - box.top - y * line,
              y * line - (copy.bottom - box.top),
              0,
            );
            v *= Math.min(1, Math.hypot(dx, dy) / 110);
          }
          shade[y * cols + x] = v;
        }
    };

    const draw = () => {
      ctx.clearRect(0, 0, width, height);
      const sx = Float32Array.from({ length: cols }, (_, x) => Math.sin(x * 0.07 + t));
      const layers = { field: '', ink: '', live: '' };
      const barOn = calm.matches || Math.floor(t * 1.6) % 2 === 0;
      for (let y = 0; y < rows; y++) {
        const cy = Math.cos(y * 0.19 - t * 0.6);
        layers.field = layers.ink = layers.live = '';
        for (let x = 0; x < cols; x++) {
          const i = y * cols + x;
          const wave = 0.5 + 0.5 * (sx[x] ?? 0) * cy;
          const dx = (x - mx) * 0.5;
          const dy = y - my;
          const near = Math.max(0, 1 - Math.sqrt(dx * dx + dy * dy) / GLOW);
          const cover = Math.max(letters[i] ?? 0, bar[i] ?? 0) / 255;
          const v = cover
            ? cover * (0.66 + 0.24 * wave + 0.2 * near)
            : (wave * wave * 0.55 + near * 0.5) * (shade[i] ?? 1);
          const char = RAMP[Math.min(RAMP.length - 1, Math.floor(v * RAMP.length))] ?? ' ';
          const isBar = (bar[i] ?? 0) > (letters[i] ?? 0);
          layers.field += cover ? ' ' : char;
          layers.ink += cover && !isBar ? char : ' ';
          layers.live += isBar && barOn ? char : ' ';
        }
        for (const name of ['field', 'ink', 'live'] as const) {
          if (!layers[name].trim()) continue;
          ctx.fillStyle = colours[name];
          ctx.fillText(layers[name], 0, y * line);
        }
      }
    };

    /** One draw on the next screen frame, however many events asked for it. */
    const request = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
    };
    const play = () => {
      clearInterval(timer);
      if (onScreen && !document.hidden && !calm.matches)
        timer = window.setInterval(() => {
          t += 0.05;
          request();
        }, 1000 / WAVE_FPS);
    };
    const reset = () => {
      measure();
      request();
      play();
    };
    const move = (e: PointerEvent) => {
      if (calm.matches || e.pointerType === 'touch') return;
      const box = el.getBoundingClientRect();
      mx = (e.clientX - box.left) / cell;
      my = (e.clientY - box.top) / line;
      request();
    };
    const leave = () => {
      mx = my = -999;
      request();
    };

    const resize = new ResizeObserver(reset);
    resize.observe(el);
    const seen = new IntersectionObserver(([entry]) => {
      onScreen = entry?.isIntersecting ?? true;
      play();
    });
    seen.observe(el);
    const theme = new MutationObserver(reset);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    host.addEventListener('pointermove', move, { passive: true });
    host.addEventListener('pointerleave', leave);
    document.addEventListener('visibilitychange', play);
    calm.addEventListener('change', reset);
    let gone = false;
    void document.fonts.load(`800 100px ${getComputedStyle(el).fontFamily}`).then(() => {
      if (!gone) reset();
    });
    return () => {
      gone = true;
      cancelAnimationFrame(frame);
      clearInterval(timer);
      resize.disconnect();
      seen.disconnect();
      theme.disconnect();
      host.removeEventListener('pointermove', move);
      host.removeEventListener('pointerleave', leave);
      document.removeEventListener('visibilitychange', play);
      calm.removeEventListener('change', reset);
    };
  }, []);
  return <canvas ref={canvas} className="field" aria-hidden="true" />;
}
