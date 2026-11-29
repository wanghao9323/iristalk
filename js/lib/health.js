/* Calibration health: suggest recalibration only on sustained evidence. */

export const REJECT_RATIO = 0.3;
export const MIN_FRAMES = 30;
export const SNOOZE_MS = 24 * 3600 * 1000;

export function evaluateCalibrationHealth({ model, frames = 0, rejects = 0, now = Date.now(), snoozedUntil = 0 } = {}) {
  if (!model) return { show: false, reason: "no-model", ratio: 0 };
  if (now < snoozedUntil) return { show: false, reason: "snoozed", ratio: 0 };
  if (frames < MIN_FRAMES) return { show: false, reason: "few-frames", ratio: 0 };
  const ratio = rejects / frames;
  if (ratio < REJECT_RATIO) return { show: false, reason: "stable", ratio };
  const ageDays = (now - (model.createdAt || 0)) / 86400000;
  return { show: true, reason: ageDays > 7 ? "stale-and-noisy" : "noisy", ratio };
}