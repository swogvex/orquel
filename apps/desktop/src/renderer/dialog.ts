import type { MouseEvent } from 'react';

/**
 * True when a click on a modal <dialog> landed on its backdrop (outside the box), not on its padding.
 * Keyboard "clicks" (detail 0) never count, so Enter/Space on a control cannot close it by accident.
 */
export function isBackdropClick(e: MouseEvent<HTMLDialogElement>): boolean {
  if (e.target !== e.currentTarget || e.detail === 0) return false;
  const r = e.currentTarget.getBoundingClientRect();
  return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
}
