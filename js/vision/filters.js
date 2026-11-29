/* Small, dependency-free filters. One Euro is used because it keeps a cursor
   responsive during fast saccades while suppressing tremor when nearly still. */

class LowPass {
  constructor() {
    this.y = null;
  }
  filter(x, alpha) {
    this.y = this.y === null ? x : this.y + alpha * (x - this.y);
    return this.y;
  }
  reset(value = null) {
    this.y = value;
  }
}

export class OneEuroFilter {
  constructor({ minCutoff = 1.8, beta = 0.012, dCutoff = 1 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.x = new LowPass();
    this.dx = new LowPass();
    this.lastRaw = null;
    this.lastTime = null;
  }

  static alpha(cutoff, dt) {
    const tau = 1 / (2 * Math.PI * cutoff);
    return 1 / (1 + tau / dt);
  }

  filter(value, timeMs) {
    if (!Number.isFinite(value)) return this.x.y;
    if (this.lastTime === null) {
      this.lastTime = timeMs;
      this.lastRaw = value;
      return this.x.filter(value, 1);
    }
    const dt = Math.min(0.2, Math.max(1 / 240, (timeMs - this.lastTime) / 1000));
    const rawDeriv = (value - this.lastRaw) / dt;
    this.lastRaw = value;
    this.lastTime = timeMs;
    const edx = this.dx.filter(rawDeriv, OneEuroFilter.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    return this.x.filter(value, OneEuroFilter.alpha(cutoff, dt));
  }

  reset(value = null) {
    this.x.reset(value);
    this.dx.reset(null);
    this.lastRaw = value;
    this.lastTime = null;
  }
}

export function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function distance(ax, ay, bx, by) {
  return Math.hypot(ax - bx, ay - by);
}