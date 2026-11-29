/* Bounded adaptive dwell for desktop control. Safety gates always win. */

export const DWELL_MIN = 550;
export const DWELL_MAX = 1400;
export const DWELL_DEFAULT = 1150;
const UP = 80;
const DOWN = 40;
const WINDOW = 5;

export function clampDwell(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n)) return DWELL_DEFAULT;
  return Math.max(DWELL_MIN, Math.min(DWELL_MAX, Math.round(n)));
}

export function createProfile(initialMs = DWELL_DEFAULT) {
  return { targetMs: clampDwell(initialMs), enabled: true, window: [], updatedAt: 0 };
}

export function observe(profile, kind) {
  if (!profile?.enabled || (kind !== "complete" && kind !== "near-miss")) return { profile, changed: false };
  const next = { ...profile, window: [...(profile.window || []), kind] };
  if (next.window.length < WINDOW) return { profile: next, changed: false };
  const targetMs = clampDwell(next.targetMs + (next.window.includes("near-miss") ? UP : -DOWN));
  const changed = targetMs !== next.targetMs;
  return { profile: { ...next, targetMs, window: [], updatedAt: Date.now() }, changed };
}

export function setEnabled(profile, enabled) {
  return { ...profile, enabled: !!enabled };
}

export function resetProfile(initialMs = DWELL_DEFAULT) {
  return { targetMs: clampDwell(initialMs), enabled: true, window: [], updatedAt: Date.now() };
}