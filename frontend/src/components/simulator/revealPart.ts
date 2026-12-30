/**
 * How far the canvas moves, up or down, for a part to show in the strip that a
 * panel along the bottom leaves free. Nothing when it shows already; a part
 * taller than the strip shows its top.
 */
export interface Span {
  top: number;
  bottom: number;
}

export function revealShift(part: Span, free: Span): number {
  if (part.top >= free.top && part.bottom <= free.bottom) return 0;
  if (part.bottom - part.top >= free.bottom - free.top) return free.top - part.top;
  return (free.top + free.bottom - part.top - part.bottom) / 2;
}
