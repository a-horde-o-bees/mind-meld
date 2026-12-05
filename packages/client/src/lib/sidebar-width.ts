export const SIDEBAR_DEFAULT = 268
const SIDEBAR_MIN = 200
const SIDEBAR_MAX = 520

/** A sidebar never so narrow it hides its controls, nor wider than half the window. */
export function clampSidebarWidth(width: number, windowWidth: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT
  const ceiling = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.floor(windowWidth / 2)))
  return Math.round(Math.max(SIDEBAR_MIN, Math.min(ceiling, width)))
}
