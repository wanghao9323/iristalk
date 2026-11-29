/* Gaze → pointer pipeline with the safety gates that stop the cursor from
   "going wild": blink/face freeze, out-of-range drift lock, jump rejection,
   speed limiting, still-radius dwell, and a one-shot click latch.

   Output is normalized in the calibration space:
   - "screen"   → 0..1 across the physical desktop (for the local bridge)
   - "viewport" → 0..1 across the page viewport (for in-page web control)
*/

import { predict, outsideRange } from "./calib.js";
import { OneEuroFilter, clamp01, distance } from "./filters.js";

const DEFAULTS = {
  dwellMs: 1150,
  smoothing: 0.42,
  maxSpeed: 0.62,
  clickEnabled: false,
  allowHeadOnly: false,
  autoRearm: true,
  safeMargin: 0,
  maxClicksPerMinute: 8,
  /*
   * I-VT 速度阈值（像素/秒）。arXiv 2608.11566 的在线分类器用 1200 px/s（≈18°/s @60cm）
   * 判扫视：连续 2 帧超阈值 = 扫视，扫视帧不计入注视、不累积停留。注视中的生理性微颤
   * （<0.5°/s）远低于阈值，不受影响。扫视途中经过的按钮不会被误触。
   * 真人数据：头稳录制里注视期速度 p99 ≈ 300 px/s，远低于阈值。
   */
  saccadePxPerSec: 1200,
  saccadeFrames: 2,
  fixationMinSamples: 3,
  /*
   * 扫视期间允许多快的位移。原来只有 0.849/s（1280px 下 ≈1090 px/s），
   * 一次半个屏幕的扫视要 0.6 s 才走完，用户感知就是"卡住不动"。
   * 扫视期放宽到 3.2 倍（≈2.7/s，半屏 ≈185 ms），注视期仍用 1 倍压抖动。
   */
  saccadeSlew: 3.2,
  /* 跳变确认：原来是 6 帧 + 250 ms，一次正常扫视要冻结 250 ms。真扫视会连续几帧
     落在同一处，所以 2 帧/60 ms 就够把"扫视"和"野值"分开。 */
  jumpConfirmFrames: 2,
  jumpConfirmMs: 60,
  /* 眨眼/丢脸之后重新捕获：原来同样要 6 帧/250 ms，眨眼一次就卡 250 ms。 */
  acquireFrames: 3,
  acquireMs: 100,
  /* One-Euro 的 beta 乘子：beta 只在高速度时抬升截止频率，抬它不会加大静息抖动，
     但能显著减少"快速眼动被平滑掉"的拖尾。 */
  betaBoost: 3.5,
  /*
   * 灵敏度补偿。真人录像实测：5 点标定拟合出的映射只能还原真实间距的约 60%，
   * 用户要求"眼睛转很多准星才挪一点"。围绕标定中心放大 1.45 倍后行程更接近屏幕尺寸。
   * 只影响实时输出，不参与校准评分。
   */
  gain: 1.45,
};

const MODE_KEYS = {
  pupil: ["eyeX", "eyeY"],
  head: ["yaw", "pitch", "faceX", "faceY"],
  hybrid: ["eyeX", "eyeY", "yaw", "pitch"],
};

export class GazePipeline {
  constructor(model, options = {}) {
    this.model = model;
    this.options = { ...DEFAULTS, ...options };
    this.gain = Number.isFinite(this.options.gain) ? this.options.gain : DEFAULTS.gain;
    this.filters = null;
    this.reset();
    this.setModel(model);
  }

  setOptions(patch) {
    this.options = { ...this.options, ...patch };
    if (Number.isFinite(this.options.gain)) this.gain = this.options.gain;
  }

  setModel(model) {
    this.model = model;
    const s = this.options.smoothing;
    const minCutoff = 0.75 + (1 - s) * 3.6;
    const beta = (0.022 - s * 0.012) * (this.options.betaBoost ?? 3.5);
    this.filters = {
      x: new OneEuroFilter({ minCutoff, beta }),
      y: new OneEuroFilter({ minCutoff, beta }),
    };
    this.reset();
  }

  reset({ keepOutput = false } = {}) {
    this.lastOutput = keepOutput ? this.lastOutput : null;
    this.lastOutputAt = null;
    this.lastFrameAt = null;
    this.lastGoodAt = 0;
    this.lastPrediction = null;
    this.stabilizing = true;
    this.stableCandidate = null;
    this.outOfRangeSince = 0;
    this.driftLocked = false;
    this.anchor = null;
    this.progress = 0;
    this.armed = true;
    this.lastFireAt = 0;
    this.firePoint = null;
    this.lastDwellAt = 0;
    this.inRangeSince = 0;
    this.blockedNotified = false;
    this.clicks = [];
    this.fps = 0;
    this.targetKey = null;
    this.reason = "idle";
    this.frozen = true;
    this.needsRecalibration = false;
    this.offset = { x: 0, y: 0 };
    // I-VT：最近一次速度超阈值的帧数 / 当前注视期的连续样本数
    this.saccadeRun = 0;
    this.fixationSamples = 0;
    this.gazeVelocity = 0;
    this.prevFixPt = null;
    this.jumpCandidate = null;
    this.jumpPending = null;
    this.frozenReason = null;
    this.jumpAccepted = false;
    this.warmResume = false;
    if (this.filters) {
      this.filters.x.reset(keepOutput ? this.lastOutput?.x ?? null : null);
      this.filters.y.reset(keepOutput ? this.lastOutput?.y ?? null : null);
    }
  }

  get clickRatePerMinute() {
    const now = performance.now();
    this.clicks = this.clicks.filter((t) => now - t < 60000);
    return this.clicks.length;
  }

  canClick(now) {
    if (!this.options.clickEnabled) return false;
    if (this.clickRatePerMinute >= this.options.maxClicksPerMinute) return false;
    if (now - this.lastFireAt < 850) return false;
    return true;
  }

  freeze(out, reason, now, restart = true) {
    this.frozen = true;
    this.reason = reason;
    this.frozenReason = reason;
    // 眨眼/丢脸之后是"重新捕获"，不该按冷启动也等 250 ms
    if (reason === "blink" || reason === "no-face") this.warmResume = true;
    this.anchor = null;
    this.progress = 0;
    this.lastDwellAt = now;
    this.lastOutputAt = now;
    this.stabilizing = true;
    if (restart) this.stableCandidate = null;
    return { ...out, frozen: true, reason, needsRecalibration: this.needsRecalibration };
  }

  /**
   * @param features extracted face features or null
   * @param now performance.now()
   * @param meta { targetKey, dwellRadius, fps }
   */
  process(features, now, meta = {}) {
    const out = {
      x: this.lastOutput?.x ?? 0.5,
      y: this.lastOutput?.y ?? 0.5,
      rawX: this.lastPrediction?.x ?? null,
      rawY: this.lastPrediction?.y ?? null,
      frozen: true,
      reason: "no-face",
      blink: false,
      dwellProgress: 0,
      dwellFired: false,
      clickBlocked: false,
      armed: this.armed,
      targetKey: meta.targetKey ?? this.targetKey,
      fps: meta.fps ?? this.fps,
      needsRecalibration: this.needsRecalibration,
      clickRatePerMinute: this.clickRatePerMinute,
      space: this.model?.space || "viewport",
      velocity: 0,
      fixating: false,
    };
    if (meta.fps) this.fps = meta.fps;
    // 跳变落地标记只在确认它的那一帧有效
    this.jumpAccepted = false;
    if (!this.model) {
      out.reason = "no-model";
      return out;
    }
    if (meta.targetKey !== undefined && meta.targetKey !== this.targetKey) {
      // Moving onto a different target restarts dwell; it must never inherit
      // the progress earned on the previous target.
      this.anchor = null;
      this.progress = 0;
      this.blockedNotified = false;
      this.targetKey = meta.targetKey;
    }

    if (this.lastFrameAt !== null && (now - this.lastFrameAt > 250 || now <= this.lastFrameAt)) {
      this.stabilizing = true;
      this.stableCandidate = null;
    }
    this.lastFrameAt = now;
    if (!features) return this.freeze(out, "no-face", now);

    const mode = this.model.inputMode || "hybrid";
    if (mode !== "head" && !features.iris) return this.freeze(out, "no-iris", now);

    const baseline = this.model.opennessBaseline;
    const blinkThreshold = baseline
      ? Math.min(0.45, Math.max(0.07, baseline * 0.5))
      : 0.1;
    const blink = features.openness < blinkThreshold;
    out.blink = blink;
    if (mode !== "head" && (!Number.isFinite(features.openness) || blink)) {
      return this.freeze(out, "blink", now);
    }

    const keys = MODE_KEYS[mode] || MODE_KEYS.hybrid;
    const rangeKeys = this.filterRange(keys);
    if (outsideRange({ featureRange: rangeKeys }, features, 0.75)) {
      this.inRangeSince = 0;
      if (!this.outOfRangeSince) this.outOfRangeSince = now;
      if (now - this.outOfRangeSince > 500) {
        this.driftLocked = true;
        this.needsRecalibration = true;
      }
    } else {
      this.outOfRangeSince = 0;
      if (this.driftLocked) {
        if (!this.inRangeSince) this.inRangeSince = now;
        if (now - this.inRangeSince > 450) {
          this.driftLocked = false;
          this.needsRecalibration = false;
          this.inRangeSince = 0;
        }
      }
    }
    if (this.driftLocked || this.outOfRangeSince) return this.freeze(out, "drift", now);

    const predicted = predict(this.model, features);
    /*
     * 灵敏度补偿：真实录像上按 5 点标定拟合出来的映射，只能还原真实间距的约 60%
     * （水平 target 间距 559px 只predict出 344px）。用户的主观感受就是"眼睛转很多，
     * 准星才挪一点"，于是下意识改用晃头去够屏幕边缘——这正是"必须晃头才移动"的一部分。
     * 这里围绕标定中心按 gain 放大，让眼动幅度更接近屏幕行程。
     * 只作用在实时输出上，不进入校准评分（LOO/精度验收仍按原始映射算）。
     */
    // 只有带标定中心的新模型才放大；旧模型（无 centreX/Y）保持原口径，重新校准后生效
    const cx = this.model?.centreX;
    const cy = this.model?.centreY;
    const gain = this.gain;
    const raw = predicted && Number.isFinite(cx) && Number.isFinite(cy) && gain !== 1
      ? {
        x: cx + (predicted.x - cx) * gain,
        y: cy + (predicted.y - cy) * gain,
      }
      : predicted;
    if (!raw || raw.x < -0.35 || raw.x > 1.35 || raw.y < -0.35 || raw.y > 1.35) {
      return this.freeze(out, "outlier", now);
    }
    // ---- 跳变确认 --------------------------------------------------------
    // 单帧大跳变有两种可能：真扫视（眼睛跳到新位置）或野值。真扫视会连续几帧
    // 落在同一处，野值不会。原来一律按野值处理，冻结 6 帧 / 250 ms——一次正常
    // 扫视就要白卡 250 ms，这正是"眼动跟不上"的直接来源。
    //
    // 关键：确认过程必须在"已经冻结"的状态下继续推进，否则一冻结就再也走不到
    // 确认分支，等于白改。所以用 jumpPending 独立于 stabilizing 记状态。
    if (this.lastPrediction &&
        distance(raw.x, raw.y, this.lastPrediction.x, this.lastPrediction.y) > 0.34 &&
        !this.jumpPending) {
      this.jumpPending = { x: raw.x, y: raw.y, frames: 1, since: now };
    }
    if (this.jumpPending) {
      const jc = this.jumpPending;
      if (distance(raw.x, raw.y, jc.x, jc.y) <= 0.06) {
        jc.frames += 1;
      } else {
        // 前后两帧不一致 → 是野值不是扫视，重新开一个候选
        this.jumpPending = { x: raw.x, y: raw.y, frames: 1, since: now };
      }
      const c = this.jumpPending;
      const confirmed = c.frames >= this.options.jumpConfirmFrames &&
        now - c.since >= this.options.jumpConfirmMs;
      if (confirmed) {
        this.jumpPending = null;
        this.jumpAccepted = true;
        this.stabilizing = false;
        this.stableCandidate = null;
        this.filters.x.reset();
        this.filters.y.reset();
      } else {
        this.stabilizing = true;
        this.stableCandidate = null;
        return this.freeze(out, "stabilizing", now, false);
      }
    }

    if (this.stabilizing) {
      const candidate = this.stableCandidate;
      if (!candidate || distance(raw.x, raw.y, candidate.x, candidate.y) > 0.05) {
        this.stableCandidate = { ...raw, since: now, frames: 1 };
      } else {
        candidate.frames += 1;
      }
      const stable = this.stableCandidate;
      // 眨眼/丢脸后重新捕获用更短的等待（3 帧 / 100 ms）；冷启动仍用 6 帧 / 250 ms。
      const warm = this.warmResume;
      const needFrames = warm ? this.options.acquireFrames : 6;
      const needMs = warm ? this.options.acquireMs : 250;
      if (stable.frames < needFrames || now - stable.since < needMs) {
        return this.freeze(out, "stabilizing", now, false);
      }
      this.stabilizing = false;
      this.stableCandidate = null;
      this.warmResume = false;
      this.filters.x.reset();
      this.filters.y.reset();
    }
    this.lastPrediction = raw;

    const sx = clamp01(this.filters.x.filter(raw.x + this.offset.x, now));
    const sy = clamp01(this.filters.y.filter(raw.y + this.offset.y, now));

    const previous = this.lastOutput || { x: 0.5, y: 0.5 };
    const dt = Math.min(0.05, Math.max(0.001, (now - (this.lastOutputAt ?? now - 33)) / 1000));

    /* I-VT 注视/扫视分类：按瞬时速度（像素/秒）而不是位置半径判定。
       必须用限速前的滤波点：限速器把输出步长压住，用限速后的点算速度会永远
       到不了阈值。分类结果同时决定本帧的限速倍率。 */
    const vp = meta.viewport || this.model?.viewport || { width: 1280, height: 800 };
    if (this.prevFixPt && dt > 0) {
      this.gazeVelocity = Math.hypot((sx - this.prevFixPt.x) * vp.width, (sy - this.prevFixPt.y) * vp.height) / dt;
    } else {
      this.gazeVelocity = 0;
    }
    this.prevFixPt = { x: sx, y: sy };
    const threshold = this.options.saccadePxPerSec;
    if (this.gazeVelocity > threshold) {
      this.saccadeRun += 1;
      if (this.saccadeRun >= this.options.saccadeFrames) this.fixationSamples = 0;
    } else {
      this.saccadeRun = 0;
      this.fixationSamples += 1;
    }
    // 第一帧超阈值时 saccadeRun=1、fixationSamples 还是旧值：这一帧也必须算"非注视"，
    // 否则扫视的第一帧会多累积 16ms 停留进度。
    const fixating = this.saccadeRun === 0 && this.fixationSamples >= this.options.fixationMinSamples;
    out.velocity = this.gazeVelocity;
    out.fixating = fixating;

    let targetX = sx;
    let targetY = sy;
    // 扫视期放宽限速；注视期仍用 1 倍压抖动。刚确认落地的扫视直接到位。
    const slew = this.jumpAccepted
      ? Infinity
      : (this.saccadeRun > 0 ? this.options.saccadeSlew : 1);
    const maxStep = (0.26 + this.options.maxSpeed * 0.95) * dt * slew;
    const dx = targetX - previous.x;
    const dy = targetY - previous.y;
    const d = Math.hypot(dx, dy);
    out.settling = d > maxStep;
    if (out.settling && d > 0) {
      targetX = previous.x + (dx / d) * maxStep;
      targetY = previous.y + (dy / d) * maxStep;
    }
    const margin = this.options.safeMargin;
    targetX = Math.min(1 - margin, Math.max(margin, targetX));
    targetY = Math.min(1 - margin, Math.max(margin, targetY));

    const moved = this.lastOutput ? distance(targetX, targetY, this.lastOutput.x, this.lastOutput.y) : 1;
    const approachingEdge = sx <= margin + 0.002 || sx >= 1 - margin - 0.002 ||
      sy <= margin + 0.002 || sy >= 1 - margin - 0.002;
    if (this.lastOutput && moved < 0.0013 && !approachingEdge) {
      targetX = this.lastOutput.x;
      targetY = this.lastOutput.y;
    }
    this.lastOutput = { x: targetX, y: targetY };
    this.lastOutputAt = now;
    this.lastGoodAt = now;
    this.frozen = false;
    this.reason = "tracking";
    this.frozenReason = null;

    // A stable point starts the dwell timer. Blink/face-loss/drift clear it.
    const radius = Math.max(0.006, meta.dwellRadius ?? 0.016);
    if (!fixating || !this.anchor || distance(targetX, targetY, this.anchor.x, this.anchor.y) > radius) {
      this.anchor = { x: targetX, y: targetY };
      this.progress = 0;
      this.blockedNotified = false;
    }

    if (this.options.autoRearm && !this.armed) {
      const movedFromFire = this.firePoint
        ? distance(targetX, targetY, this.firePoint.x, this.firePoint.y)
        : 1;
      if (movedFromFire > 0.045 && now - this.lastFireAt > 700) {
        this.armed = true;
      }
    }

    const dtDwell = this.lastDwellAt ? Math.min(80, Math.max(0, now - this.lastDwellAt)) : 16;
    this.lastDwellAt = now;
    if (!this.options.clickEnabled) {
      this.progress = 0;
      out.clickBlocked = true;
    } else if (this.armed && fixating) {
      // 只有被判为注视的帧才累积停留；扫视/未确定帧不加也不清（清零在上面 anchor 分支）
      this.progress = Math.min(1, this.progress + dtDwell / Math.max(400, this.options.dwellMs));
      if (this.progress >= 1) {
        if (this.canClick(now)) {
          this.armed = false;
          this.lastFireAt = now;
          this.firePoint = { x: targetX, y: targetY };
          this.clicks.push(now);
          this.progress = 1;
          out.dwellFired = true;
          out.reason = "click";
        } else {
          this.progress = 0;
          this.anchor = { x: targetX, y: targetY };
        }
      }
    }

    out.x = targetX;
    out.y = targetY;
    out.rawX = raw.x;
    out.rawY = raw.y;
    out.frozen = false;
    out.armed = this.armed;
    out.dwellProgress = this.progress;
    out.reason = out.dwellFired ? "click" : "tracking";
    out.needsRecalibration = this.needsRecalibration;
    out.clickRatePerMinute = this.clickRatePerMinute;
    return out;
  }

  filterRange(keys) {
    if (!this.model?.featureRange) return null;
    const out = {};
    for (const key of keys) {
      if (this.model.featureRange[key]) out[key] = this.model.featureRange[key];
    }
    return out;
  }

  /** Shift the mapping by a small persistent offset, without full recalibration. */
  nudge(dx, dy) {
    this.offset.x += dx;
    this.offset.y += dy;
    const x = this.lastOutput?.x ?? 0.5;
    const y = this.lastOutput?.y ?? 0.5;
    this.filters.x.reset(clamp01(x));
    this.filters.y.reset(clamp01(y));
    this.anchor = { x, y };
    this.progress = 0;
    this.lastDwellAt = 0;
  }
}