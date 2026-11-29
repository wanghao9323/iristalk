/* Personal sign recogniser.

   Quick gestures are rule-based hand shapes (works with zero setup).
   Personal signs are recorded by the user: three short takes become three
   landmark sequences, compared with DTW on rotation-normalised features.
   Nothing is uploaded and no pretrained "CSL translator" is implied. */

import { QUICK_BY_ID } from "../data/signs.js";

const QUICK_RULES = {
  open: (h) => h.extendedCount >= 4 && h.pinch > 0.95,
  fist: (h) => h.extendedCount <= 1 && !h.fingers[1].extended && !h.fingers[2].extended && h.pinch < 0.95,
  point: (h) => h.fingers[1].extended && !h.fingers[2].extended && !h.fingers[3].extended && !h.fingers[4].extended,
  thumb: (h) => h.fingers[0].extended && !h.fingers[1].extended && !h.fingers[2].extended && !h.fingers[3].extended && !h.fingers[4].extended,
  ok: (h) => h.pinch < 0.42 && h.fingers[2].extended && h.fingers[3].extended && h.fingers[4].extended,
  victory: (h) => h.fingers[1].extended && h.fingers[2].extended && !h.fingers[3].extended && !h.fingers[4].extended && h.pinch > 0.55,
};

const QUICK_ORDER = ["ok", "victory", "thumb", "point", "fist", "open"];

export function pickPrimaryHand(hands) {
  if (!Array.isArray(hands) || !hands.length) return null;
  return hands.reduce((best, hand) => (!best || hand.score > best.score ? hand : best), null);
}

export function classifyQuick(hand) {
  if (!hand) return null;
  for (const rule of QUICK_ORDER) {
    if (QUICK_RULES[rule]?.(hand)) return QUICK_BY_ID[rule] || null;
  }
  return null;
}

export function handVector(hand) {
  if (!hand) return null;
  const v = new Float32Array(50);
  v.set(hand.features.subarray(0, 42), 0);
  let o = 42;
  v[o++] = (hand.palmCenter.x - 0.5) * 2;
  v[o++] = (hand.palmCenter.y - 0.5) * 2;
  for (let i = 0; i < 5; i += 1) v[o++] = Math.min(1.2, hand.fingers[i].curl / Math.PI);
  v[o++] = Math.min(3, hand.pinch);
  return v;
}

function vecDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

function dtw(a, b) {
  const n = a.length;
  const m = b.length;
  if (!n || !m) return Infinity;
  let prev = new Float32Array(m + 1).fill(Infinity);
  let cur = new Float32Array(m + 1);
  prev[0] = 0;
  for (let i = 1; i <= n; i += 1) {
    cur[0] = Infinity;
    for (let j = 1; j <= m; j += 1) {
      const cost = vecDistance(a[i - 1], b[j - 1]);
      cur[j] = cost + Math.min(prev[j], cur[j - 1], prev[j - 1]);
    }
    const swap = prev;
    prev = cur;
    cur = swap;
  }
  return prev[m] / Math.max(n, m);
}

function resample(frames, count) {
  if (!frames.length) return [];
  if (frames.length === 1) return Array.from({ length: count }, () => frames[0].vec);
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const idx = Math.round((i * (frames.length - 1)) / (count - 1));
    out.push(frames[idx].vec);
  }
  return out;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function pairwiseMedian(samples) {
  const ds = [];
  for (let i = 0; i < samples.length; i += 1) {
    for (let j = i + 1; j < samples.length; j += 1) {
      ds.push(dtw(samples[i], samples[j]));
    }
  }
  if (!ds.length) return 0;
  ds.sort((a, b) => a - b);
  return ds[Math.floor(ds.length / 2)];
}

export class SignRecognizer {
  constructor({ onCommit, onPreview } = {}) {
    this.onCommit = onCommit;
    this.onPreview = onPreview;
    this.mode = "quick";
    this.templates = {};
    this.buffer = [];
    this.candidate = null;
    this.candidateSince = 0;
    this.lastPreview = 0;
    this.holdUntil = 0;
    this.armed = true;
    this.personalAt = 0;
    this.personalCandidate = null;
    this.personalHits = 0;
    this.enrollment = null;
    this.lastCommit = null;
    this.lastHandAt = 0;
  }

  setMode(mode) {
    this.mode = mode === "personal" ? "personal" : "quick";
    this.candidate = null;
    this.personalCandidate = null;
    this.personalHits = 0;
    this.armed = true;
  }

  setTemplates(map) {
    this.templates = map && typeof map === "object" ? map : {};
  }

  hasTemplates() {
    return Object.values(this.templates).some((t) => Array.isArray(t?.templates) && t.templates.length);
  }

  reset() {
    this.buffer = [];
    this.candidate = null;
    this.personalCandidate = null;
    this.personalHits = 0;
    this.holdUntil = 0;
    this.armed = true;
  }

  startEnrollment({ wordId, duration = 2700, onProgress } = {}) {
    if (!wordId) throw new Error("missing word");
    if (this.enrollment) this.cancelEnrollment("restarted");
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    this.enrollment = {
      wordId,
      startedAt: 0,
      duration,
      frames: [],
      onProgress,
      promise,
      resolve,
      reject,
      done: false,
    };
    return promise;
  }

  cancelEnrollment(reason = "cancelled") {
    const job = this.enrollment;
    if (!job) return;
    this.enrollment = null;
    if (!job.done) job.reject(new Error(reason));
  }

  push(hands, now = performance.now()) {
    const hand = pickPrimaryHand(hands);
    const vec = hand ? handVector(hand) : null;

    if (vec) {
      this.lastHandAt = now;
      this.buffer.push({ t: now, vec });
      while (this.buffer.length && now - this.buffer[0].t > 1600) this.buffer.shift();
      if (this.buffer.length > 100) this.buffer.shift();
    } else if (this.mode === "personal" && !this.armed && now - this.lastHandAt > 400) {
      this.armed = true;
    }

    if (this.enrollment) {
      this.pushEnrollment(vec, hands, now);
      return;
    }

    if (this.mode === "personal") this.pushPersonal(hand, vec, now);
    else this.pushQuick(hand, now);

    if (now - this.lastPreview > 80) {
      this.lastPreview = now;
      const preview = this.previewState(now);
      if (preview) this.onPreview?.(preview);
    }
  }

  previewState(now) {
    if (this.mode === "personal") {
      return {
        mode: "personal",
        wordId: this.personalCandidate,
        progress: this.personalCandidate ? clamp(this.personalHits / 2, 0, 1) : 0,
        armed: this.armed,
      };
    }
    return {
      mode: "quick",
      gestureId: this.candidate?.id || null,
      progress: this.candidate ? clamp((now - this.candidateSince) / 420, 0, 1) : 0,
      armed: this.armed,
    };
  }

  pushQuick(hand, now) {
    const gesture = classifyQuick(hand);
    if (now < this.holdUntil) {
      if (!gesture) this.armed = true;
      return;
    }
    if (!this.armed) {
      if (!gesture || gesture.id !== this.lastCommit?.id) this.armed = true;
      else return;
    }
    if (!gesture) {
      this.candidate = null;
      return;
    }
    if (!this.candidate || this.candidate.id !== gesture.id) {
      this.candidate = gesture;
      this.candidateSince = now;
      return;
    }
    if (now - this.candidateSince >= 420) {
      this.commit({
        mode: "quick",
        id: gesture.id,
        sign: gesture,
        confidence: 1,
        at: now,
      }, now);
      this.candidate = null;
      this.armed = false;
      this.holdUntil = now + 900;
    }
  }

  matchCandidates(seq, limit = 2) {
    const scored = [];
    for (const id of Object.keys(this.templates)) {
      const entry = this.templates[id];
      if (!entry?.templates?.length) continue;
      let local = Infinity;
      for (const template of entry.templates) local = Math.min(local, dtw(seq, template));
      scored.push({ id, dist: local, entry });
    }
    scored.sort((a, b) => a.dist - b.dist);
    return scored.slice(0, limit);
  }

  matchSequence(seq) {
    const ranked = this.matchCandidates(seq, 2);
    if (!ranked.length) return null;
    const best = ranked[0];
    const runner = ranked[1] || null;
    return { ...best, second: runner ? runner.dist : Infinity, runnerUp: runner ? { id: runner.id, dist: runner.dist, entry: runner.entry } : null };
  }

  pushPersonal(hand, vec, now) {
    if (!hand || !vec || now < this.holdUntil || now - this.personalAt < 120) return;
    this.personalAt = now;
    const ids = Object.keys(this.templates);
    if (!ids.length) return;
    const window = this.buffer.filter((f) => now - f.t <= 800);
    if (window.length < 5) return;
    const seq = resample(window, 8);

    if (!this.armed) {
      // Wait for the hand to leave the committed pose before firing again.
      const entry = this.templates[this.lastCommit?.id];
      if (!entry) {
        this.armed = true;
      } else {
        const d = Math.min(...entry.templates.map((t) => dtw(seq, t)));
        if (d > (Number(entry.threshold) || 1.8) * 1.25) this.armed = true;
        else {
          this.personalHits = 0;
          this.personalCandidate = null;
          return;
        }
      }
    }

    const best = this.matchSequence(seq);
    if (!best) return;
    const threshold = Number(best.entry?.threshold) || 1.8;
    const distinct = best.second === Infinity || best.second > best.dist * 1.12 + 0.05;
    if (best.dist > threshold || !distinct) {
      this.personalHits = 0;
      this.personalCandidate = null;
      return;
    }
    if (this.personalCandidate === best.id) {
      this.personalHits += 1;
    } else {
      this.personalCandidate = best.id;
      this.personalHits = 1;
    }
    if (this.personalHits >= 2) {
      const word = best.entry?.word || { id: best.id };
      const confidence = clamp(1 - best.dist / threshold, 0.05, 0.99);
      const alternatives = best.runnerUp ? [{
        id: best.runnerUp.id,
        dist: best.runnerUp.dist,
        word: best.runnerUp.entry?.word || { id: best.runnerUp.id },
        confidence: clamp(1 - best.runnerUp.dist / threshold, 0.05, 0.99),
      }] : [];
      this.commit({
        mode: "personal",
        id: best.id,
        sign: word,
        confidence,
        alternatives,
        at: now,
      }, now);
      this.personalHits = 0;
      this.personalCandidate = null;
      this.armed = false;
      this.holdUntil = now + 1300;
    }
  }

  commit(payload, now) {
    this.lastCommit = { id: payload.id, at: now };
    this.onCommit?.(payload);
  }

  pushEnrollment(vec, hands, now) {
    const job = this.enrollment;
    if (!job || job.done) return;
    if (!job.startedAt) job.startedAt = now;
    if (vec) job.frames.push({ t: now, vec });
    const elapsed = now - job.startedAt;
    job.onProgress?.({
      elapsed,
      duration: job.duration,
      progress: clamp(elapsed / job.duration, 0, 1),
      hand: !!vec,
      samples: job.frames.length,
      handCount: hands?.length || 0,
    });
    if (elapsed < job.duration) return;
    job.done = true;
    this.enrollment = null;
    const usable = job.frames.filter((f) => now - f.t <= job.duration + 200);
    if (usable.length < 12) {
      job.reject(new Error("no-hand"));
      return;
    }
    const third = Math.floor(usable.length / 3);
    const chunks = [
      usable.slice(0, third),
      usable.slice(third, third * 2),
      usable.slice(third * 2),
    ];
    const samples = chunks.map((chunk) => resample(chunk, 8));
    const spread = pairwiseMedian(samples);
    const threshold = clamp(spread * 1.6 + 0.45, 0.9, 3.4);
    job.resolve({ wordId: job.wordId, templates: samples, threshold, spread, samples: usable.length });
  }
}
