/* First-run choice. Never blocks the judge path; skip is always available. */

const CHOICES = new Set(["eye", "hand", "both", "skip"]);

export function normalizeChoice(value) {
  return CHOICES.has(value) ? value : null;
}
export function shouldShow(profile) {
  return !normalizeChoice(profile?.choice);
}
export function choose(profile, choice, now = Date.now()) {
  const c = normalizeChoice(choice);
  return c ? { choice: c, at: now } : profile;
}
export function ctaOrder(choice) {
  if (choice === "hand") return ["workspace", "demo", "desktop"];
  return ["demo", "workspace", "desktop"];
}