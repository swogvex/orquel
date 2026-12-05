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

/**
 * Opens a modal <dialog> from an effect and puts the focus in `first`. showModal moves focus to the
 * dialog's first button (×), which overrides React's autoFocus, so the field is focused a frame later.
 * Returns the effect's cleanup.
 */
export function openModal(dialog: HTMLDialogElement | null, first: () => HTMLElement | null) {
  if (dialog && !dialog.open) dialog.showModal();
  const frame = requestAnimationFrame(() => first()?.focus());
  return () => cancelAnimationFrame(frame);
}
