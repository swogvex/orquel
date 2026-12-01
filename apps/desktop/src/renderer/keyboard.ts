import type { KeyboardEvent } from 'react';

/**
 * Arrow keys (↑ ↓, Home, End) move the focus between the `selector` items of a list, like a native
 * list box; Tab still leaves the list. Put it on the list's container `onKeyDown`.
 */
export function arrowFocus(e: KeyboardEvent<HTMLElement>, selector = 'button'): void {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)].filter(
    (el) => !el.hasAttribute('disabled'),
  );
  const i = items.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  items.at(next % items.length)?.focus();
}

/** The index `step` places away from `i` in a list of `length`, wrapping at both ends. */
export const wrap = (i: number, step: number, length: number) =>
  length ? (((i + step) % length) + length) % length : 0;
