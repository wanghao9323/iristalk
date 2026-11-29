/* Calibration math. New pupil fits default to a fixed-regularization homography;
   legacy affine pupil fitting remains available with mapping: "affine". Legacy
   version-2 nonlinear pupil models and head/hybrid modes remain readable. */

const MODES = new Set(["pupil", "head", "hybrid"]);
const RIDGE_LAMBDAS = [0.001, 0.01, 0.1, 1];
const CONTEXT_VERSION = 2;
const CAMERA_GEOMETRY_KEYS = ["width", "height", "frameRate"];
const CAPTURE_RECT_KEYS = ["x", "y", "width", "height"];
const SAVED_CONTEXT_KEYS = [
  "version", "space", "inputMode", "viewport", "devicePixelRatio", "screen", "camera", "captureRect",
];

function hasCompleteSavedContext(envelope) {
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) return false;
  if (!SAVED_CONTEXT_KEYS.every((key) => Object.hasOwn(envelope, key))) return false;
  return envelope.space !== "screen" || Object.hasOwn(envelope, "windowOrigin");
}

function normaliseScreen(screen) {
  if (!screen || typeof screen !== "object") return null;
  const out = {};
  for (const key of ["width", "height", "availWidth", "availHeight", "colorDepth", "pixelDepth"]) {
    if (Number.isFinite(screen[key]) && screen[key] > 0) out[key] = screen[key];
  }
  if (!out.width || !out.height) return null;
  for (const key of ["availLeft", "availTop"]) {
    if (Number.isFinite(screen[key])) out[key] = screen[key];
  }
  if (typeof screen.isExtended === "boolean") out.isExtended = screen.isExtended;
  if (screen.orientation && typeof screen.orientation === "object") {
    const orientation = {};
    if (typeof screen.orientation.type === "string") orientation.type = screen.orientation.type;
    if (Number.isFinite(screen.orientation.angle)) orientation.angle = screen.orientation.angle;
    if (Object.keys(orientation).length) out.orientation = orientation;
  }
  return out;
}

function normaliseCamera(camera, sessionId) {
  if (!camera || typeof camera !== "object") return null;
  const stream = camera.stream || (typeof camera.getVideoTracks === "function" ? camera : null);
  const tracks = stream?.getVideoTracks?.() || [];
  const track = camera.track || tracks.find((item) => item?.readyState !== "ended") || tracks[0] || camera;
  const hasSettings = typeof track?.getSettings === "function";
  const settings = hasSettings ? track.getSettings() || {} : {};
  return {
    deviceId: String(settings.deviceId || camera.deviceId || track?.deviceId || ""),
    trackId: String(track?.id || camera.trackId || ""),
    readyState: String(track?.readyState || camera.readyState || ""),
    sessionId: sessionId ?? camera.sessionId,
    width: hasSettings ? settings.width : camera.width,
    height: hasSettings ? settings.height : camera.height,
    frameRate: hasSettings ? settings.frameRate : camera.frameRate,
  };
}

function normaliseCaptureRect(captureRect, size) {
  if (captureRect === undefined) return { x: 0, y: 0, width: size.width, height: size.height };
  if (!captureRect || typeof captureRect !== "object" ||
      !Number.isFinite(captureRect.x) || !Number.isFinite(captureRect.y) ||
      !Number.isFinite(captureRect.width) || captureRect.width <= 0 ||
      !Number.isFinite(captureRect.height) || captureRect.height <= 0) return null;
  return {
    x: captureRect.x,
    y: captureRect.y,
    width: captureRect.width,
    height: captureRect.height,
  };
}

function normaliseWindowOrigin(windowOrigin) {
  if (!windowOrigin || typeof windowOrigin !== "object" ||
      !Number.isFinite(windowOrigin.x) || !Number.isFinite(windowOrigin.y)) return null;
  return { x: windowOrigin.x, y: windowOrigin.y };
}

function cameraHasIdentity(camera) {
  return [camera?.deviceId, camera?.trackId].some((value) => typeof value === "string" && value.trim());
}

function cameraGeometryValid(camera) {
  return !!camera && CAMERA_GEOMETRY_KEYS.every((key) => Number.isFinite(camera[key]) && camera[key] > 0);
}

/** Capture the complete compatibility envelope for a calibration model. */
export function createCalibrationContext({
  space = "viewport",
  inputMode = "hybrid",
  viewport,
  devicePixelRatio,
  screen,
  camera = null,
  sessionId,
  captureRect,
  windowOrigin,
} = {}) {
  if (!["viewport", "screen"].includes(space)) throw new Error("未知校准空间。");
  if (!MODES.has(inputMode)) throw new Error("未知校准输入模式。");
  const browserWindow = typeof window === "undefined" ? null : window;
  const display = screen !== undefined ? screen : browserWindow?.screen;
  const normalisedScreen = normaliseScreen(display);
  if ((screen !== undefined || space === "screen") && !normalisedScreen) throw new Error("校准屏幕尺寸无效。");
  const size = viewport || (browserWindow
    ? { width: browserWindow.innerWidth, height: browserWindow.innerHeight }
    : space === "screen" && normalisedScreen
      ? { width: normalisedScreen.width, height: normalisedScreen.height }
      : null);
  if (!validViewport(size)) throw new Error("校准视口尺寸无效。");
  const rect = normaliseCaptureRect(captureRect, size);
  if (!rect) throw new Error("校准采集区域无效。");
  let origin = null;
  if (space === "screen") {
    origin = normaliseWindowOrigin(windowOrigin !== undefined
      ? windowOrigin
      : browserWindow ? { x: browserWindow.screenX, y: browserWindow.screenY } : null);
    if (!origin) throw new Error("校准窗口原点无效。");
  }
  const dpr = devicePixelRatio ?? browserWindow?.devicePixelRatio ?? 1;
  if (!Number.isFinite(dpr) || dpr <= 0) throw new Error("校准设备像素比无效。");
  return {
    version: CONTEXT_VERSION,
    space,
    inputMode,
    viewport: { width: size.width, height: size.height },
    devicePixelRatio: Math.round(dpr * 10000) / 10000,
    screen: normalisedScreen,
    camera: normaliseCamera(camera, sessionId),
    captureRect: rect,
    ...(origin ? { windowOrigin: origin } : {}),
  };
}

/**
 * Compare a saved model envelope with the current capture environment.
 * Missing legacy envelopes are deliberately incompatible: callers must
 * recalibrate rather than guess that an old normalized model still applies.
 */
export function validateCalibrationContext(model, current) {
  const envelope = model?.context || model?.calibrationContext;
  if (!envelope || typeof envelope !== "object") {
    return { compatible: false, reasons: ["missing-context"], context: null };
  }
  if (!hasCompleteSavedContext(envelope) || envelope.version !== CONTEXT_VERSION) {
    return { compatible: false, reasons: ["invalid-context"], context: envelope };
  }
  let saved;
  let now;
  try {
    saved = createCalibrationContext(envelope);
    now = createCalibrationContext(current);
  } catch {
    return { compatible: false, reasons: ["invalid-context"], context: envelope };
  }
  const reasons = [];
  if (saved.space !== now.space) reasons.push("space");
  if (saved.inputMode !== now.inputMode) reasons.push("input-mode");
  if (saved.viewport.width !== now.viewport.width || saved.viewport.height !== now.viewport.height) {
    reasons.push("viewport");
  }
  if (saved.devicePixelRatio !== now.devicePixelRatio) reasons.push("dpr");
  if (saved.screen || now.screen) {
    if (!saved.screen || !now.screen) {
      reasons.push("screen");
    } else {
      const keys = new Set([...Object.keys(saved.screen), ...Object.keys(now.screen)]);
      for (const key of keys) {
        if (key === "orientation") {
          const before = saved.screen.orientation;
          const after = now.screen.orientation;
          if (!!before !== !!after || before?.type !== after?.type || before?.angle !== after?.angle) {
            reasons.push("screen");
            break;
          }
        } else if (saved.screen[key] !== now.screen[key]) {
          reasons.push("screen");
          break;
        }
      }
    }
  }
  if (!saved.camera || !cameraHasIdentity(saved.camera)) reasons.push("camera-binding");
  if (!now.camera || !cameraHasIdentity(now.camera)) reasons.push("camera-identity");
  if (saved.camera && !cameraGeometryValid(saved.camera)) reasons.push("camera-geometry");
  if (now.camera && !cameraGeometryValid(now.camera)) reasons.push("camera-geometry");
  if (saved.camera && saved.camera.readyState !== "live") reasons.push("camera-lifecycle");
  if (now.camera && now.camera.readyState !== "live") reasons.push("camera-lifecycle");
  if (saved.camera && now.camera) {
    if (saved.camera.deviceId && saved.camera.deviceId !== now.camera.deviceId) reasons.push("camera-device");
    if (saved.camera.trackId && saved.camera.trackId !== now.camera.trackId) reasons.push("camera-track");
    if (saved.camera.sessionId != null && saved.camera.sessionId !== now.camera.sessionId) reasons.push("camera-session");
    if (CAMERA_GEOMETRY_KEYS.some((key) => saved.camera[key] !== now.camera[key])) reasons.push("camera-geometry");
  }
  if (!CAPTURE_RECT_KEYS.every((key) => Math.abs(saved.captureRect[key] - now.captureRect[key]) <= 0.5)) {
    reasons.push("capture-rect");
  }
  if (saved.space === "screen" && now.space === "screen" &&
      (!saved.windowOrigin || !now.windowOrigin ||
       saved.windowOrigin.x !== now.windowOrigin.x || saved.windowOrigin.y !== now.windowOrigin.y)) {
    reasons.push("window-origin");
  }
  return { compatible: reasons.length === 0, reasons: [...new Set(reasons)], context: envelope };
}

export function isCalibrationCompatible(model, current) {
  return validateCalibrationContext(model, current).compatible;
}

/** Stable storage key for one fully bound, live calibration environment. */
export function calibrationContextKey(current) {
  try {
    const context = createCalibrationContext(current);
    return isCalibrationCompatible({ context }, context)
      ? `${context.space}:${JSON.stringify(context)}`
      : null;
  } catch {
    return null;
  }
}

const SAMPLING_KEYS = {
  pupil: ["eyeX", "eyeY"],
  head: ["yaw", "pitch", "faceX", "faceY"],
  hybrid: ["eyeX", "eyeY", "yaw", "pitch"],
};
const SAMPLING_LIMITS = {
  eyeX: { std: 0.05, range: 0.075, slope: 0.02 },
  eyeY: { std: 0.055, range: 0.0825, slope: 0.022 },
  yaw: { std: 0.035, range: 0.0525, slope: 0.014 },
  pitch: { std: 0.04, range: 0.06, slope: 0.016 },
  faceX: { std: 0.025, range: 0.0375, slope: 0.01 },
  faceY: { std: 0.025, range: 0.0375, slope: 0.01 },
};
const MEDIAN_FEATURE_KEYS = [
  "eyeX", "eyeY", "yaw", "pitch", "faceX", "faceY", "openness", "geomOpen",
  "faceW", "eyeMidX", "eyeMidY",
];

function sampleStd(values) {
  if (values.length < 2) return 0;
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1));
}

function timeSlope(points) {
  if (points.length < 2) return 0;
  const meanT = points.reduce((sum, point) => sum + point.at, 0) / points.length;
  const meanV = points.reduce((sum, point) => sum + point.value, 0) / points.length;
  let numerator = 0;
  let denominator = 0;
  for (const point of points) {
    numerator += (point.at - meanT) * (point.value - meanV);
    denominator += (point.at - meanT) ** 2;
  }
  return denominator > 0 ? numerator / denominator : 0;
}

function medianFeatures(frames) {
  const out = { iris: !!frames[0]?.iris, quality: frames[0]?.quality ?? 0.55 };
  for (const key of MEDIAN_FEATURE_KEYS) {
    const values = frames.map((frame) => frame[key]).filter(Number.isFinite).sort((a, b) => a - b);
    if (values.length) out[key] = values[Math.floor(values.length / 2)];
  }
  return out;
}

/**
 * Reusable per-target acquisition. A target needs multiple separated stable
 * bursts; standard deviation alone is insufficient because a linear drift can
 * have low variance. Every call returns a finite UI-ready snapshot.
 */
export function createCalibrationSampler({
  inputMode = "hybrid",
  requiredBursts = 2,
  burstFrames = 6,
  burstDurationMs = 220,
  burstGapMs = 80,
  settleMs = 300,
  timeoutMs = 6000,
  maxFrameGapMs = 600,
  maxDropouts = 4,
  maxConsecutiveDropouts = 2,
  maxAttempts = 2,
  /**
   * Grace period after (re)starting a target during which missing/short
   * features are not charged against the dropout budget. Cameras need a few
   * frames to warm up (and fullscreen repaints starve the detector), and the
   * old rule aborted the very first point within ~100 ms, so every attempt
   * looked like "the signal is gone, calibrate again".
   */
  warmupMs = 0,
  limits = SAMPLING_LIMITS,
  /**
   * 稳定阈值收紧倍率（2026-11-29 真人实测后新增）。默认 1 = 旧阈值。
   * 真人头稳时 1 s 内 yaw 波动只有 0.07–0.12°（≈0.002 rad），而旧阈值 yaw.std = 0.035 rad（2°）
   * 松了 ~20 倍：头在慢漂时也照样采，采到的样本彼此矛盾，校准后误差 280–400 px。
   * desktop.js 传 0.35：yaw 阈值 ≈0.7°、faceX ≈0.9%，和真人"真稳"的量级匹配。
   */
  limitsScale = 1,
  /**
   * 稳定性检查用的特征键（2026-11-29 真人实测后新增）。默认 null = 沿用 keys（旧行为：
   * pupil 模式检查 eyeX/eyeY）。但真人注视时眼球本来就有微颤/扫视，eyeX 帧间波动 0.01–0.03，
   * 用它判"稳"会把正常注视全判成漂移。真正该校准的是"头有没有稳"——所以 desktop.js 传
   * 头部指标 ["yaw","pitch","faceX","faceY"]，眼部只做有效性检查、不做稳定性检查。
   */
  stabilityKeys = null,
  /**
   * 跨 burst 一致性检查的阈值倍率（默认 = limitsScale）。burst 内部防高频抖动可以收紧；
   * 但跨 burst（~1.6 s）真人头部有 0.5–1.5° 的生理性慢漂移，不可消除——这一项若同比收紧，
   * 正常注视也会被 burstsCompatible 打回（真人实测：头稳录制 5 个点全部采不到）。
   * desktop.js 传 1.0：跨 burst 维持旧阈值。
   */
  crossScale = null,
  /**
   * 斜率（慢漂移）检查的阈值倍率（默认 = limitsScale）。
   * 真人"头稳"注视时头部仍有 1–2.6°/s 的生理性慢漂（看上/下靶点时头会自然点一下），
   * 旧 slope 阈值 yaw 0.8°/s、pitch 0.9°/s 下，5 个靶点只有 1 个能通过——这是 v7 校准采不到
   * 干净样本的直接原因。desktop.js 传 2.5：slope 放宽到 ~2–2.3°/s，std/range 仍收紧防高频抖动。
   */
  slopeScale = null,
} = {}) {
  if (!SAMPLING_KEYS[inputMode]) throw new Error("未知校准输入模式。");
  if (![requiredBursts, burstFrames].every((value) => Number.isInteger(value) && value > 0)) {
    throw new Error("校准突发采样数量无效。");
  }
  if (![burstDurationMs, burstGapMs, settleMs, timeoutMs, maxFrameGapMs, warmupMs].every((value) => Number.isFinite(value) && value >= 0) || timeoutMs <= 0) {
    throw new Error("校准采样时间参数无效。");
  }
  if (![maxDropouts, maxConsecutiveDropouts, maxAttempts].every((value) => Number.isInteger(value) && value > 0)) {
    throw new Error("校准采样重试预算无效。");
  }
  if (!Number.isFinite(limitsScale) || limitsScale <= 0) throw new Error("校准采样稳定阈值倍率无效。");
  const slopeMul = Number.isFinite(slopeScale) && slopeScale > 0 ? slopeScale : limitsScale;
  const scaledLimits = (limitsScale === 1 && slopeMul === 1) ? limits : Object.fromEntries(
    Object.entries(limits).map(([key, { std, range, slope }]) => [key, { std: std * limitsScale, range: range * limitsScale, slope: slope * slopeMul }])
  );
  const keys = SAMPLING_KEYS[inputMode];
  const stableKeys = Array.isArray(stabilityKeys) && stabilityKeys.length ? [...new Set(stabilityKeys)] : keys;
  let target = null;
  let status = "idle";
  let reason = null;
  let attempt = 0;
  let startAt = 0;
  let settleUntil = 0;
  let lastAt = null;
  let cooldownUntil = 0;
  let burst = [];
  let bursts = [];
  let acceptedFrames = 0;
  let rejectedFrames = 0;
  let driftRejected = 0;
  let gapResets = 0;
  let dropouts = 0;
  let consecutiveDropouts = 0;

  const snapshot = (now) => ({
    status,
    done: status === "acquired" || status === "failed" || status === "cancelled",
    reason,
    target: target ? { ...target } : null,
    attempt,
    samples: bursts.map((item) => item.features),
    bursts: bursts.map((item) => ({ ...item, features: { ...item.features } })),
    acceptedFrames,
    rejectedFrames,
    driftRejected,
    gapResets,
    dropouts,
    consecutiveDropouts,
    elapsed: target ? Math.max(0, now - startAt) : 0,
    timeoutMs,
    maxAttempts,
    canRetry: status === "failed" && reason !== "retry-budget" && attempt + 1 < maxAttempts,
    progress: status === "acquired" ? 1 : status === "failed" || status === "cancelled" ? 0
      : target && now < settleUntil ? Math.min(0.2, Math.max(0, (now - startAt) / Math.max(1, settleMs) * 0.2))
        : Math.min(0.99, 0.2 + (bursts.length / requiredBursts) * 0.6 + (burst.length / burstFrames) * 0.19),
  });

  const fail = (nextReason, now) => {
    status = "failed";
    reason = nextReason;
    burst = [];
    return snapshot(now);
  };

  const limitFor = (key) => scaledLimits[key] || { std: 0.05 * limitsScale, range: 0.075 * limitsScale, slope: 0.02 * slopeMul };
  const cross = Number.isFinite(crossScale) && crossScale > 0 ? crossScale : limitsScale;
  const baseLimit = (key) => limits[key] || { std: 0.05, range: 0.075, slope: 0.02 };
  const crossLimitFor = (key) => { const b = baseLimit(key); return { range: b.range * cross, slope: b.slope * Math.max(cross, slopeMul) }; };

  const evaluateBurst = () => {
    if (burst.length < burstFrames) return { ready: false, stable: false, drift: false };
    const span = burst[burst.length - 1].at - burst[0].at;
    if (span < burstDurationMs) return { ready: false, stable: false, drift: false };
    let drift = false;
    for (const key of stableKeys) {
      const values = burst.map((frame) => frame[key]);
      const limit = limitFor(key);
      const range = Math.max(...values) - Math.min(...values);
      const slope = timeSlope(burst.map((frame) => ({ at: frame.at, value: frame[key] }))) * 1000;
      if (sampleStd(values) > limit.std || range > limit.range || Math.abs(slope) > limit.slope) {
        drift = true;
        break;
      }
    }
    return { ready: true, stable: !drift, drift };
  };

  const burstsCompatible = () => {
    if (bursts.length < 2) return true;
    for (let i = 1; i < bursts.length; i += 1) {
      const previous = bursts[i - 1];
      const current = bursts[i];
      for (const key of stableKeys) {
        const limit = crossLimitFor(key);
        const slope = timeSlope([
          { at: previous.at, value: previous.features[key] },
          { at: current.at, value: current.features[key] },
        ]) * 1000;
        if (Math.abs(current.features[key] - previous.features[key]) > limit.range || Math.abs(slope) > limit.slope) {
          return false;
        }
      }
    }
    return true;
  };

  const reset = (now, nextAttempt) => {
    status = "acquiring";
    reason = null;
    attempt = nextAttempt;
    startAt = now;
    settleUntil = now + settleMs;
    lastAt = null;
    cooldownUntil = 0;
    burst = [];
    bursts = [];
    acceptedFrames = 0;
    rejectedFrames = 0;
    driftRejected = 0;
    gapResets = 0;
    dropouts = 0;
    consecutiveDropouts = 0;
    return snapshot(now);
  };

  const start = (nextTarget, now) => {
    if (!nextTarget || !Number.isFinite(nextTarget.x) || !Number.isFinite(nextTarget.y) ||
        nextTarget.x < 0 || nextTarget.x > 1 || nextTarget.y < 0 || nextTarget.y > 1) {
      throw new Error("校准采样目标无效。");
    }
    if (!Number.isFinite(now)) throw new Error("校准采样时间无效。");
    target = { x: nextTarget.x, y: nextTarget.y };
    return reset(now, 0);
  };

  return {
    startTarget: start,
    retry(now) {
      if (!Number.isFinite(now)) throw new Error("校准采样时间无效。");
      if (status !== "failed") return snapshot(now);
      if (attempt + 1 >= maxAttempts) {
        status = "failed";
        reason = "retry-budget";
        return snapshot(now);
      }
      return reset(now, attempt + 1);
    },
    push(featureFrame, now) {
      if (!target || status === "idle") return snapshot(now);
      if (status !== "acquiring") return snapshot(now);
      if (!Number.isFinite(now)) return fail("invalid-time", startAt);
      if (lastAt !== null && now <= lastAt) {
        rejectedFrames += 1;
        return snapshot(now);
      }
      if (now - startAt > timeoutMs) return fail("timeout", now);
      if (lastAt !== null && now - lastAt > maxFrameGapMs) {
        burst = [];
        bursts = [];
        cooldownUntil = 0;
        gapResets += 1;
      }
      lastAt = now;
      if (now < settleUntil) return snapshot(now);
      const valid = featureFrame && keys.every((key) => Number.isFinite(featureFrame[key])) &&
        (inputMode === "head" || (featureFrame.iris && Number.isFinite(featureFrame.openness) && featureFrame.openness >= 0.11));
      if (!valid) {
        rejectedFrames += 1;
        if (now - startAt < warmupMs) {
          // 摄像头/全屏热身期内不计入丢帧预算：否则第一点会在 100ms 内被判死
          burst = [];
          return snapshot(now);
        }
        dropouts += 1;
        consecutiveDropouts += 1;
        burst = [];
        if (dropouts > maxDropouts || consecutiveDropouts > maxConsecutiveDropouts) {
          return fail("dropout-budget", now);
        }
        return snapshot(now);
      }
      consecutiveDropouts = 0;
      if (now < cooldownUntil) return snapshot(now);
      burst.push({ ...featureFrame, at: now });
      acceptedFrames += 1;
      const evaluation = evaluateBurst();
      if (!evaluation.ready) return snapshot(now);
      if (!evaluation.stable) {
        driftRejected += 1;
        burst = [];
        return snapshot(now);
      }
      bursts.push({
        features: medianFeatures(burst),
        at: (burst[0].at + burst[burst.length - 1].at) / 2,
        startAt: burst[0].at,
        endAt: burst[burst.length - 1].at,
        frames: burst.length,
      });
      burst = [];
      cooldownUntil = now + burstGapMs;
      if (!burstsCompatible()) {
        driftRejected += 1;
        bursts = bursts.slice(-1);
        return snapshot(now);
      }
      if (bursts.length >= requiredBursts) {
        status = "acquired";
        reason = null;
      }
      return snapshot(now);
    },
  };
}

export function inputModeLabel(mode, en = false) {
  if (mode === "head") return en ? "Head control" : "头部控制";
  if (mode === "pupil") return en ? "Pupil control" : "瞳孔控制";
  return en ? "Pupil + head" : "瞳孔 + 头部";
}

/** Affine feature vector, also retained for reading legacy pupil models. */
export function basis(features, mode = "hybrid", precise = false) {
  if (!features) return null;
  const ex = features.eyeX;
  const ey = features.eyeY;
  const yaw = features.yaw;
  const pitch = features.pitch;
  const fx = features.faceX;
  const fy = features.faceY;
  if (mode === "pupil") {
    return Number.isFinite(ex) && Number.isFinite(ey) ? [ex, ey, 1] : null;
  }
  if (mode === "head") {
    if (![yaw, pitch, fx, fy].every(Number.isFinite)) return null;
    const base = [yaw, pitch, yaw * pitch];
    if (precise) base.push(yaw * yaw, pitch * pitch);
    base.push(fx, fy, 1);
    return base;
  }
  if (![ex, ey, yaw, pitch].every(Number.isFinite)) return null;
  const base = [ex, ey, yaw, pitch, ex * ey, yaw * pitch, ex * yaw, ey * pitch];
  if (precise) base.push(ex * ex, ey * ey);
  base.push(1);
  return base;
}

/** Projective pupil input basis; the eight homography parameters are shared by both axes. */
export function projectiveBasis(features) {
  if (!features || !Number.isFinite(features.eyeX) || !Number.isFinite(features.eyeY)) return null;
  return [features.eyeX, features.eyeY, 1];
}

/** Original pupil basis, retained only for reading saved version-2 models. */
function legacyPupilBasis(features, precise) {
  if (!features || !Number.isFinite(features.eyeX) || !Number.isFinite(features.eyeY)) return null;
  const ex = features.eyeX;
  const ey = features.eyeY;
  const base = [ex, ey, ex * ey];
  if (precise) base.push(ex * ex, ey * ey);
  base.push(1);
  return base;
}

export function basisSize(mode, precise) {
  return basis(
    { eyeX: 0, eyeY: 0, yaw: 0, pitch: 0, faceX: 0, faceY: 0 },
    mode,
    precise
  ).length;
}

function meanStd(rows) {
  const dim = rows[0].length;
  const mean = new Array(dim).fill(0);
  const std = new Array(dim).fill(0);
  for (const row of rows) {
    for (let i = 0; i < dim - 1; i += 1) mean[i] += row[i];
  }
  for (let i = 0; i < dim - 1; i += 1) mean[i] /= rows.length;
  for (const row of rows) {
    for (let i = 0; i < dim - 1; i += 1) {
      const d = row[i] - mean[i];
      std[i] += d * d;
    }
  }
  for (let i = 0; i < dim - 1; i += 1) {
    std[i] = rows.length > 1 ? Math.sqrt(std[i] / (rows.length - 1)) : 1;
    if (!Number.isFinite(std[i]) || std[i] < 1e-8) std[i] = 1;
  }
  mean[dim - 1] = 0;
  std[dim - 1] = 1;
  return { mean, std };
}

function standardize(row, ns) {
  return row.map((v, i) => (v - ns.mean[i]) / ns.std[i]);
}

function solve(matrix, vector) {
  const n = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (!Number.isFinite(a[pivot][col]) || Math.abs(a[pivot][col]) < 1e-12) return null;
    if (pivot !== col) [a[pivot], a[col]] = [a[col], a[pivot]];
    const div = a[col][col];
    for (let j = col; j <= n; j += 1) a[col][j] /= div;
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue;
      const factor = a[row][col];
      if (!factor) continue;
      for (let j = col; j <= n; j += 1) a[row][j] -= factor * a[col][j];
    }
  }
  const result = a.map((row) => row[n]);
  return result.every(Number.isFinite) ? result : null;
}

function ridgeSolve(rows, targets, lambda) {
  const dim = rows[0].length;
  const A = Array.from({ length: dim }, () => new Array(dim).fill(0));
  const bx = new Array(dim).fill(0);
  const by = new Array(dim).fill(0);
  for (let s = 0; s < rows.length; s += 1) {
    const z = rows[s];
    const tx = targets[s][0];
    const ty = targets[s][1];
    for (let i = 0; i < dim; i += 1) {
      bx[i] += z[i] * tx;
      by[i] += z[i] * ty;
      for (let j = 0; j < dim; j += 1) A[i][j] += z[i] * z[j];
    }
  }
  for (let i = 0; i < dim; i += 1) {
    // Never penalise the intercept (last column).
    if (i < dim - 1) A[i][i] += lambda;
  }
  const x = solve(A, bx);
  const y = solve(A, by);
  if (!x || !y) throw new Error("校准模型无法求解（unusable）。");
  return { x, y };
}

function rawRows(samples, mode, precise) {
  return samples.map((sample) => {
    const row = basis(sample?.features, mode, precise);
    if (!row) throw new Error("校准样本与输入模式不匹配（missing features）。");
    if (!row.every(Number.isFinite)) throw new Error("校准样本包含非有限数值（non-finite）。");
    return row;
  });
}

function projectiveDesign(samples, normalization = null, viewport = null) {
  const design = [];
  // Match the algebraic axes to the pixel-space residual used for grading.
  const minDim = viewport ? Math.min(viewport.width, viewport.height) : 1;
  const xWeight = viewport ? viewport.width / minDim : 1;
  const yWeight = viewport ? viewport.height / minDim : 1;
  for (const sample of samples) {
    const raw = projectiveBasis(sample.features);
    if (!raw) throw new Error("校准样本与输入模式不匹配（missing features）。");
    const [x, y, one] = normalization ? standardize(raw, normalization) : raw;
    const u = sample.x;
    const v = sample.y;
    design.push([x * xWeight, y * xWeight, one * xWeight, 0, 0, 0, -u * x * xWeight, -u * y * xWeight]);
    design.push([0, 0, 0, x * yWeight, y * yWeight, one * yWeight, -v * x * yWeight, -v * y * yWeight]);
  }
  return design;
}

function regularizedNormalSolve(rows, targets, lambda, unpenalized = []) {
  const dim = rows[0].length;
  const matrix = Array.from({ length: dim }, () => new Array(dim).fill(0));
  const vector = new Array(dim).fill(0);
  for (let r = 0; r < rows.length; r += 1) {
    for (let i = 0; i < dim; i += 1) {
      vector[i] += rows[r][i] * targets[r];
      for (let j = 0; j < dim; j += 1) matrix[i][j] += rows[r][i] * rows[r][j];
    }
  }
  const free = new Set(unpenalized);
  for (let i = 0; i < dim; i += 1) if (!free.has(i)) matrix[i][i] += lambda;
  const result = solve(matrix, vector);
  if (!result) throw new Error("校准模型无法求解（unusable）。");
  return result;
}

function fitProjective(samples, lambda, viewport) {
  const raw = rawRows(samples, "pupil", false);
  const rank = matrixRank(projectiveDesign(samples));
  if (rank < 8) throw new Error("留一样本射影秩不足（rank-deficient），无法进行完整交叉验证。");
  const ns = meanStd(raw);
  const design = projectiveDesign(samples, ns, viewport);
  const minDim = Math.min(viewport.width, viewport.height);
  const targets = samples.flatMap((sample) => [
    sample.x * viewport.width / minDim,
    sample.y * viewport.height / minDim,
  ]);
  const homography = regularizedNormalSolve(design, targets, lambda, [2, 5]);
  return { ns, homography, rank, featureRange: featureRange(samples) };
}

function predictProjective(core, features) {
  const row = projectiveBasis(features);
  if (!row) return null;
  const range = core.featureRange;
  if (!range || !validFeatureRange(range) || !range.eyeX || !range.eyeY || outsideRange(core, features)) return null;
  const ns = core.normalization || core.ns;
  if (!ns) return null;
  const z = standardize(row, ns);
  const h = core.homography;
  const denominator = 1 + z[0] * h[6] + z[1] * h[7];
  if (!Number.isFinite(denominator) || Math.abs(denominator) < 1e-9) return null;
  const x = (z[0] * h[0] + z[1] * h[1] + h[2]) / denominator;
  const y = (z[0] * h[3] + z[1] * h[4] + h[5]) / denominator;
  // Calibration targets sit inside 8%..92% of the screen, so real gaze near the
  // taskbar or a title-bar button lands slightly outside the fitted domain.
  // Allow the same narrow overshoot the gaze pipeline already tolerates (±0.35)
  // and let it clamp; only a genuinely diverging warp (tiny denominator) is
  // rejected, because feeding that downstream would be unsafe.
  const overshoot = 0.15;
  return Number.isFinite(x) && Number.isFinite(y)
    && x >= -overshoot && x <= 1 + overshoot && y >= -overshoot && y <= 1 + overshoot
    ? { x, y }
    : null;
}

function matrixRank(rows) {
  if (!rows.length) return 0;
  const a = rows.map((row) => [...row]);
  const width = a[0].length;
  let scale = 1;
  for (const row of a) for (const value of row) scale = Math.max(scale, Math.abs(value));
  const tolerance = scale * 1e-8;
  let rank = 0;
  for (let col = 0; col < width && rank < a.length; col += 1) {
    let pivot = rank;
    for (let row = rank + 1; row < a.length; row += 1) {
      if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    }
    if (Math.abs(a[pivot][col]) <= tolerance) continue;
    [a[rank], a[pivot]] = [a[pivot], a[rank]];
    for (let row = rank + 1; row < a.length; row += 1) {
      const factor = a[row][col] / a[rank][col];
      for (let j = col; j < width; j += 1) a[row][j] -= factor * a[rank][j];
    }
    rank += 1;
  }
  return rank;
}

function validateSamples(samples, mode, precise, mapping = "affine", requireRank = true) {
  if (!Array.isArray(samples) || samples.length < 5) {
    throw new Error("校准样本不足（至少需要 5 个点）。");
  }
  for (const sample of samples) {
    if (!sample || !Number.isFinite(sample.x) || !Number.isFinite(sample.y)) {
      throw new Error("校准样本包含非有限数值或缺失目标（non-finite）。");
    }
    if (sample.x < 0 || sample.x > 1 || sample.y < 0 || sample.y > 1) {
      throw new Error("校准目标必须位于归一化坐标范围内。");
    }
  }
  const rows = rawRows(samples, mode, precise);
  if (requireRank) {
    const dim = mapping === "projective" ? 4 : rows[0].length;
    const rank = mapping === "projective" ? matrixRank(projectiveDesign(samples)) : matrixRank(rows);
    if (rank < (mapping === "projective" ? 8 : dim)) {
      throw new Error("校准样本秩不足（rank-deficient），请增加不同位置。");
    }
  }
  for (const axis of ["x", "y"]) {
    const values = samples.map((sample) => sample[axis]);
    if (Math.max(...values) - Math.min(...values) <= 1e-8) {
      throw new Error("校准目标范围不足，无法验证该输出轴。");
    }
  }
  return rows;
}

function fitCore(samples, mode, precise, lambda) {
  const rows = rawRows(samples, mode, precise);
  const dim = rows[0].length;
  const rank = matrixRank(rows);
  if (rank < dim) {
    throw new Error("留一样本秩不足（rank-deficient），无法进行完整交叉验证。");
  }
  const ns = meanStd(rows);
  const z = rows.map((r) => standardize(r, ns));
  const targets = samples.map((s) => [s.x, s.y]);
  const coef = ridgeSolve(z, targets, lambda);
  return { ns, coef, rows, rank };
}

function dot(z, wx, wy) {
  let x = 0;
  let y = 0;
  for (let i = 0; i < z.length; i += 1) {
    x += z[i] * wx[i];
    y += z[i] * wy[i];
  }
  return { x, y };
}

/*
 * RBF 核岭回归（kernel ridge regression）。
 *
 * 依据：arXiv 2608.11566 在同一套 FaceMesh 特征上比较 RBF / linear / poly2 三种核，
 * 平均角误差 8.05° / 11.42° / 18.62°——RBF 比线性好 3.4°，且是唯一强于 4.6° 组间变异带的
 * 结构性信号。RBF 的"局部性"（样本分布外预测回落到训练质心）让全屏误差更均匀，
 * 而线性岭回归在训练凸包之外会外推失控（屏幕下半沿 >17°）。
 *
 * 对偶形式：α = (K + λI)^{-1} Y，预测 = Σ α_i · exp(-γ‖z − z_i‖²)。
 * γ 用 median heuristic：γ = 1 / median(‖z_i − z_j‖²)，每次拟合重算。
 * λ 固定 1e-3（论文常数），不做交叉验证。
 */
const RBF_LAMBDA = 1e-3;

function squaredDist(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return s;
}

/** γ = 1 / median pairwise squared distance（排除对角线 0）。 */
function rbfGamma(z) {
  const n = z.length;
  if (n < 2) return 1;
  const dists = [];
  for (let i = 0; i < n; i += 1) {
    for (let j = i + 1; j < n; j += 1) dists.push(squaredDist(z[i], z[j]));
  }
  dists.sort((a, b) => a - b);
  const median = dists[Math.floor(dists.length / 2)];
  if (!Number.isFinite(median) || median <= 1e-12) return 1;
  return 1 / median;
}

function rbfKernel(a, b, gamma) {
  return Math.exp(-gamma * squaredDist(a, b));
}

function fitRbf(samples, mode, precise, lambda) {
  const rows = rawRows(samples, mode, precise);
  const dim = rows[0].length;
  const rank = matrixRank(rows);
  if (rank < dim) {
    throw new Error("留一样本秩不足（rank-deficient），无法进行完整交叉验证。");
  }
  const ns = meanStd(rows);
  const z = rows.map((r) => standardize(r, ns));
  const n = z.length;
  const gamma = rbfGamma(z);
  // K + λI（n×n），对 x、y 两列目标同时求解
  const matrix = z.map((zi) => z.map((zj) => rbfKernel(zi, zj, gamma)));
  for (let i = 0; i < n; i += 1) matrix[i][i] += lambda;
  const alphaX = solve(matrix, samples.map((s) => s.x));
  const alphaY = solve(matrix, samples.map((s) => s.y));
  if (!alphaX || !alphaY) throw new Error("校准模型无法求解（unusable）。");
  return { ns, z, alpha: { x: alphaX, y: alphaY }, gamma, rows, rank };
}

function predictRbf(core, features, mode, precise) {
  const row = basis(features, mode, precise);
  if (!row) return null;
  const z = standardize(row, core.ns);
  let x = 0;
  let y = 0;
  for (let i = 0; i < core.z.length; i += 1) {
    const k = rbfKernel(z, core.z[i], core.gamma);
    x += core.alpha.x[i] * k;
    y += core.alpha.y[i] * k;
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x, y };
}

function coefficientDim(model) {
  if (!model || !MODES.has(model.inputMode)) return null;
  if (model.mapping === "rbf") {
    const n = model.rbf?.z?.length;
    return Number.isInteger(n) && n >= 2 && model.rbf.alphaX?.length === n && model.rbf.alphaY?.length === n ? n : null;
  }
  if (model.mapping === "projective") {
    return model.inputMode === "pupil" && Array.isArray(model.homography) && model.homography.length === 8
      ? 4
      : null;
  }
  const size = model.coefX?.length;
  if (model.inputMode !== "pupil") {
    const dim = basisSize(model.inputMode, !!model.precise);
    return size === dim ? dim : null;
  }
  if (size === 3 && !model.precise) return 3;
  if (size === 4 && !model.precise) return 4;
  if (size === 6 && model.precise) return 6;
  return null;
}

function predictionShapeValid(model) {
  const dim = coefficientDim(model);
  if (!dim) return false;
  // RBF 的 normalization 长度是特征维度（basisSize），不是系数个数
  const normDim = model.mapping === "projective" ? 3 : model.mapping === "rbf" ? basisSize(model.inputMode, !!model.precise) : dim;
  if (!Array.isArray(model.normalization?.mean) || !Array.isArray(model.normalization?.std) ||
      model.normalization.mean.length !== normDim ||
      model.normalization.std.length !== normDim ||
      !model.normalization.mean.every(Number.isFinite) ||
      !model.normalization.std.every((value) => Number.isFinite(value) && value > 0)) return false;
  if (model.mapping === "rbf") {
    const r = model.rbf;
    return !!(
      r &&
      Number.isFinite(r.gamma) && r.gamma > 0 &&
      Array.isArray(r.alphaX) && Array.isArray(r.alphaY) &&
      r.alphaX.length === dim && r.alphaY.length === dim &&
      r.alphaX.every(Number.isFinite) && r.alphaY.every(Number.isFinite) &&
      Array.isArray(r.z) && r.z.length === dim &&
      r.z.every((row) => Array.isArray(row) && row.length === normDim && row.every(Number.isFinite))
    );
  }
  if (model.mapping === "projective") {
    return model.homography.every(Number.isFinite);
  }
  return !!(
    Array.isArray(model.coefX) &&
    Array.isArray(model.coefY) &&
    model.coefX.length === dim &&
    model.coefY.length === dim &&
    model.coefX.every(Number.isFinite) &&
    model.coefY.every(Number.isFinite)
  );
}

function modelRow(model, features) {
  const dim = coefficientDim(model);
  if (model.inputMode === "pupil" && dim > 3) return legacyPupilBasis(features, model.precise);
  return basis(features, model.inputMode, model.precise);
}

export function predict(model, features) {
  if (!predictionShapeValid(model)) return null;
  if (model.mapping === "projective") return predictProjective(model, features);
  if (model.mapping === "rbf") {
    const core = { ns: model.normalization, z: model.rbf.z, alpha: { x: model.rbf.alphaX, y: model.rbf.alphaY }, gamma: model.rbf.gamma };
    const p = predictRbf(core, features, model.inputMode, !!model.precise);
    return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null;
  }
  const row = modelRow(model, features);
  if (!row) return null;
  const z = standardize(row, model.normalization);
  const p = dot(z, model.coefX, model.coefY);
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
  return p;
}

function pxError(a, b, viewport) {
  const dx = (a.x - b.x) * (viewport?.width || 1280);
  const dy = (a.y - b.y) * (viewport?.height || 800);
  return Math.hypot(dx, dy);
}

/**
 * Cost charged when a fold predicts nothing usable (outside the screen domain).
 * Keeping it finite preserves the mean/P90 metric and its "poor" grade instead
 * of turning a numerically awkward fold into a failed calibration.
 */
function missError(viewport) {
  const w = viewport?.width || 1280;
  const h = viewport?.height || 800;
  return Math.hypot(w, h);
}

function validViewport(viewport) {
  return !!(
    viewport &&
    Number.isFinite(viewport.width) && viewport.width > 0 &&
    Number.isFinite(viewport.height) && viewport.height > 0
  );
}

function percentile(values, p) {
  if (!values.length) return Infinity;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function gradeFor(meanPx, p90Px, viewport) {
  const minDim = Math.min(viewport?.width || 1280, viewport?.height || 800);
  const goodMean = Math.max(16, minDim * 0.024);
  const goodP90 = Math.max(26, minDim * 0.042);
  const usableMean = Math.max(32, minDim * 0.055);
  const usableP90 = Math.max(52, minDim * 0.095);
  if (meanPx <= goodMean && p90Px <= goodP90) {
    return {
      key: "good",
      label: "可用",
      enLabel: "Usable",
      tone: "ok",
      goodMean,
      goodP90,
      usableMean,
      usableP90,
    };
  }
  if (meanPx <= usableMean && p90Px <= usableP90) {
    return {
      key: "fair",
      label: "勉强可用",
      enLabel: "Limited",
      tone: "warn",
      goodMean,
      goodP90,
      usableMean,
      usableP90,
    };
  }
  return {
    key: "poor",
    label: "精度不足",
    enLabel: "Not precise enough",
    tone: "danger",
    goodMean,
    goodP90,
    usableMean,
    usableP90,
  };
}

function groupedSamples(samples) {
  const groups = new Map();
  for (const sample of samples) {
    const key = `${sample.x}:${sample.y}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(sample);
  }
  return [...groups.values()];
}

function looMetrics(samples, mode, precise, lambda, viewport, mapping = "affine") {
  const errors = [];
  const folds = mapping === "projective" || mapping === "rbf" ? groupedSamples(samples) : samples.map((sample) => [sample]);
  for (const heldOut of folds) {
    const train = samples.filter((sample) => !heldOut.includes(sample));
    let core;
    let prediction;
    if (mapping === "rbf") {
      // RBF 必须按目标分组留一：单样本留一时同目标的其他样本会被核"记住"，误差虚低
      core = fitRbf(train, mode, precise, lambda);
      for (const sample of heldOut) {
        const predicted = predictRbf(core, sample.features, mode, precise);
        errors.push(predicted ? pxError(predicted, sample, viewport) : missError(viewport));
      }
      continue;
    }
    if (mapping === "projective") {
      core = fitProjective(train, lambda, viewport);
      for (const sample of heldOut) {
        const predicted = predictProjective(core, sample.features);
        // A fold that lands outside the screen is a *large* error, not a broken
        // run: charging the full diagonal keeps the metric honest instead of
        // aborting the whole calibration.
        errors.push(predicted ? pxError(predicted, sample, viewport) : missError(viewport));
      }
      continue;
    }
    core = fitCore(train, mode, precise, lambda);
    for (const sample of heldOut) {
      const row = basis(sample.features, mode, precise);
      prediction = dot(standardize(row, core.ns), core.coef.x, core.coef.y);
      if (!Number.isFinite(prediction.x) || !Number.isFinite(prediction.y)) {
        errors.push(missError(viewport));
        continue;
      }
      errors.push(pxError(prediction, sample, viewport));
    }
  }
  if (errors.length !== samples.length) throw new Error("留一验证样本不完整。");
  const mean = errors.reduce((sum, value) => sum + value, 0) / errors.length;
  return { mean, p90: percentile(errors, 90), max: Math.max(...errors) };
}

function selectLambda(samples, mode, precise, lambda, viewport) {
  const candidates = lambda == null ? RIDGE_LAMBDAS : [lambda];
  if (candidates.some((value) => !Number.isFinite(value) || value < 0)) {
    throw new Error("正则化参数必须为有限非负数。");
  }
  let best = null;
  for (const candidate of candidates) {
    const metrics = looMetrics(samples, mode, precise, candidate, viewport);
    if (!best || metrics.mean < best.metrics.mean ||
        (metrics.mean === best.metrics.mean && metrics.p90 < best.metrics.p90) ||
        (metrics.mean === best.metrics.mean && metrics.p90 === best.metrics.p90 && candidate < best.lambda)) {
      best = { lambda: candidate, metrics };
    }
  }
  return best;
}

/**
 * Fit and evaluate. `samples` = [{x, y, features}] with normalized targets.
 * Pupil fits default to a fixed-regularization homography. Repeated samples at
 * the same target are validated as a group; `validationSamples` provides a
 * separate held-out set whose metrics, never selection folds, determine grade.
 */
export function fitAndGrade(samples, {
  inputMode = "pupil",
  precise = false,
  viewport = { width: 1280, height: 800 },
  space = "viewport",
  lambda,
  mapping = "projective",
  validationSamples = null,
  context = null,
} = {}) {
  if (!MODES.has(inputMode)) throw new Error("未知校准输入模式。");
  if (!validViewport(viewport)) throw new Error("校准视口尺寸无效。");
  if (!["affine", "projective", "rbf"].includes(mapping)) throw new Error("未知校准映射类型。");
  if (mapping === "projective" && inputMode !== "pupil") {
    throw new Error("射影映射目前仅支持瞳孔输入。");
  }
  const hasHeldOut = validationSamples != null;
  const usePrecise = inputMode !== "pupil" && !!precise && Array.isArray(samples) && samples.length >= 12;
  validateSamples(samples, inputMode, usePrecise, mapping);
  if (hasHeldOut) validateSamples(validationSamples, inputMode, usePrecise, mapping, false);

  const groups = groupedSamples(samples);
  const largestGroup = Math.max(...groups.map((group) => group.length));
  const minTrainSamples = samples.length - largestGroup;
  if (!hasHeldOut && mapping === "projective" && minTrainSamples < 5) {
    throw new Error("射影校准缺少独立验证自由度：请重复采集各目标或提供独立验证样本。");
  }
  const dim = mapping === "projective" ? 4 : basisSize(inputMode, usePrecise);
  if (!hasHeldOut && inputMode !== "pupil" && minTrainSamples < dim + 2) {
    throw new Error("校准样本缺少残差验证自由度：请重复采集各目标或提供独立验证样本。");
  }

  let lam;
  let loo;
  let core;
  let selection;
  if (mapping === "rbf") {
    // RBF 核岭回归：λ 固定 1e-3（论文常数，不交叉验证）；留一误差按目标分组算
    lam = lambda ?? RBF_LAMBDA;
    if (!Number.isFinite(lam) || lam < 0) throw new Error("正则化参数必须为有限非负数。");
    loo = looMetrics(samples, inputMode, usePrecise, lam, viewport, mapping);
    core = fitRbf(samples, inputMode, usePrecise, lam);
    selection = { strategy: lambda == null ? "fixed-rbf" : "explicit", lambda: lam, gamma: core.gamma, meanPx: loo.mean, p90Px: loo.p90, maxPx: loo.max };
  } else if (mapping === "projective") {
    lam = lambda ?? 0;
    if (!Number.isFinite(lam) || lam < 0) throw new Error("正则化参数必须为有限非负数。");
    // An independent set is the acceptance evidence. Avoid manufacturing CV
    // diagnostics from interpolation-only folds of the same five targets.
    loo = hasHeldOut ? { mean: NaN, p90: NaN, max: NaN } : looMetrics(samples, inputMode, usePrecise, lam, viewport, mapping);
    core = fitProjective(samples, lam, viewport);
    selection = {
      strategy: "fixed",
      lambda: lam,
      meanPx: Number.isFinite(loo.mean) ? loo.mean : null,
      p90Px: Number.isFinite(loo.p90) ? loo.p90 : null,
      maxPx: Number.isFinite(loo.max) ? loo.max : null,
    };
  } else {
    const selected = selectLambda(samples, inputMode, usePrecise, lambda, viewport);
    lam = selected.lambda;
    loo = selected.metrics;
    core = fitCore(samples, inputMode, usePrecise, lam);
    selection = { strategy: lambda == null ? "grouped-loo" : "explicit", lambda: lam, meanPx: loo.mean, p90Px: loo.p90, maxPx: loo.max };
  }

  const model = {
    version: 2,
    mapping,
    inputMode,
    precise: usePrecise,
    space: space === "screen" ? "screen" : "viewport",
    normalization: core.ns,
    ...(mapping === "projective"
      ? { homography: core.homography }
      : mapping === "rbf"
        ? { rbf: { gamma: core.gamma, alphaX: core.alpha.x, alphaY: core.alpha.y, z: core.z } }
        : { coefX: core.coef.x, coefY: core.coef.y }),
    n: samples.length,
    lambda: lam,
    rank: core.rank,
    createdAt: Date.now(),
    viewport: { width: viewport.width, height: viewport.height },
    /*
     * 标定中心（样本目标坐标的均值）。实时灵敏度补偿围绕它缩放，
     * 这样放大行程时屏幕中心不会被推歪。
     */
    centreX: samples.reduce((s, v) => s + v.x, 0) / samples.length,
    centreY: samples.reduce((s, v) => s + v.y, 0) / samples.length,
    featureRange: mapping === "projective" ? core.featureRange : null,
    error: null,
    grade: null,
    selection,
    validation: null,
  };
  if (context) {
    const normalised = createCalibrationContext(context);
    const fitContext = { ...normalised, space: model.space, inputMode, viewport: model.viewport };
    if (!isCalibrationCompatible({ context: fitContext }, normalised)) {
      throw new Error("校准环境上下文无效（invalid calibration context）。");
    }
    model.context = normalised;
  }

  const fitErrors = [];
  for (const sample of samples) {
    const prediction = predict(model, sample.features);
    const error = prediction ? pxError(prediction, sample, viewport) : Infinity;
    if (!Number.isFinite(error)) throw new Error("校准模型产生无效拟合结果（unusable）。");
    fitErrors.push(error);
  }
  const meanFit = fitErrors.reduce((sum, value) => sum + value, 0) / fitErrors.length;
  let heldOut = null;
  if (hasHeldOut) {
    const errors = validationSamples.map((sample) => {
      const prediction = predict(model, sample.features);
      const error = prediction ? pxError(prediction, sample, viewport) : Infinity;
      if (!Number.isFinite(error)) throw new Error("独立验证产生无效预测（unusable）。");
      return error;
    });
    heldOut = {
      mean: errors.reduce((sum, value) => sum + value, 0) / errors.length,
      p90: percentile(errors, 90),
      max: Math.max(...errors),
    };
  }
  const acceptance = heldOut || loo;
  const grade = gradeFor(acceptance.mean, acceptance.p90, viewport);
  // A usable-but-imprecise calibration is still worth saving: movement stays
  // available, while clicking is gated separately by the precision test (which
  // fails on "poor"). Refusing to save it left the user with no cursor at all,
  // which contradicted the product copy ("you can still try movement").
  if (!Number.isFinite(acceptance.mean) || !Number.isFinite(acceptance.p90)) {
    throw new Error("校准验证未产生有效误差 / calibration validation produced no usable error");
  }

  const validation = {
    kind: heldOut ? "held-out" : "target-grouped-cv",
    independent: !!heldOut,
    samples: heldOut ? validationSamples.length : samples.length,
    targetGroups: heldOut ? groupedSamples(validationSamples).length : groups.length,
    meanPx: acceptance.mean,
    p90Px: acceptance.p90,
    maxPx: acceptance.max,
    grade: grade.key,
  };
  model.error = {
    fitMeanPx: meanFit,
    looMeanPx: Number.isFinite(loo.mean) ? loo.mean : null,
    looP90Px: Number.isFinite(loo.p90) ? loo.p90 : null,
    looMaxPx: Number.isFinite(loo.max) ? loo.max : null,
    selectionMeanPx: selection.meanPx,
    selectionP90Px: selection.p90Px,
    samples: samples.length,
    mapping,
    ...(heldOut ? {
      heldOutMeanPx: heldOut.mean,
      heldOutP90Px: heldOut.p90,
      heldOutMaxPx: heldOut.max,
      heldOutSamples: validationSamples.length,
    } : {}),
  };
  model.grade = grade;
  model.validation = validation;
  model.featureRange = featureRange(samples);
  const openness = samples.map((sample) => sample.features?.openness).filter((value) => Number.isFinite(value) && value > 0.05);
  model.opennessBaseline = openness.length
    ? [...openness].sort((a, b) => a - b)[Math.floor(openness.length / 2)]
    : null;
  return { model, error: model.error, grade, validation };
}

function featureRange(samples) {
  const keys = ["eyeX", "eyeY", "yaw", "pitch", "faceX", "faceY"];
  const out = {};
  for (const key of keys) {
    const vals = samples.map((s) => s.features?.[key]).filter((v) => Number.isFinite(v));
    if (!vals.length) continue;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const pad = Math.max(1e-4, (max - min) * 0.22);
    out[key] = { min: min - pad, max: max + pad };
  }
  return out;
}

/** True when a feature is far outside the calibrated envelope. */
export function outsideRange(model, features, tolerance = 0) {
  if (!model?.featureRange || !features) return false;
  for (const [key, range] of Object.entries(model.featureRange)) {
    const v = features[key];
    if (!Number.isFinite(v)) continue;
    const span = range.max - range.min;
    const extra = span * tolerance;
    if (v < range.min - extra || v > range.max + extra) return true;
  }
  return false;
}

function validFeatureRange(featureRange) {
  if (featureRange == null) return true;
  if (typeof featureRange !== "object" || Array.isArray(featureRange)) return false;
  return Object.values(featureRange).every((range) => (
    range && Number.isFinite(range.min) && Number.isFinite(range.max) && range.min <= range.max
  ));
}

export function isModelValid(model) {
  if (!model || model.version !== 2 || !MODES.has(model.inputMode) ||
      (model.mapping !== undefined && !["affine", "projective", "rbf"].includes(model.mapping)) ||
      (model.mapping === "projective" && model.inputMode !== "pupil") ||
      typeof model.precise !== "boolean" ||
      (model.space !== undefined && !["screen", "viewport"].includes(model.space)) ||
      !predictionShapeValid(model)) return false;
  const dim = coefficientDim(model);
  // RBF：dim 是样本数，rank 是特征行秩（basisSize），二者不同
  const requiredRank = model.mapping === "projective" ? 8 : model.mapping === "rbf" ? basisSize(model.inputMode, !!model.precise) : dim;
  if (!Number.isInteger(model.n) || model.n < 5 ||
      (model.mapping !== "projective" && model.mapping !== "rbf" && model.n < dim + 1)) return false;
  if (model.rank !== undefined && (!Number.isInteger(model.rank) || model.rank !== requiredRank)) return false;
  if (model.mapping === "projective" && model.rank !== requiredRank) return false;
  if (model.mapping !== "rbf" && dim === 3 && (model.rank !== dim || !Number.isFinite(model.lambda) || model.lambda < 0)) return false;
  if (model.lambda !== undefined && (!Number.isFinite(model.lambda) || model.lambda < 0)) return false;
  if (!validViewport(model.viewport) || !Number.isFinite(model.createdAt)) return false;
  if (!validFeatureRange(model.featureRange)) return false;
  if (model.mapping === "projective" && (!model.featureRange?.eyeX || !model.featureRange?.eyeY)) return false;
  if (model.opennessBaseline != null && (!Number.isFinite(model.opennessBaseline) || model.opennessBaseline <= 0)) return false;

  const error = model.error;
  if (!error || !Number.isFinite(error.fitMeanPx) || error.fitMeanPx < 0) return false;
  const hasHeldOut = error.heldOutMeanPx !== undefined || error.heldOutP90Px !== undefined;
  if (!hasHeldOut && (!Number.isFinite(error.looMeanPx) || error.looMeanPx < 0 ||
      !Number.isFinite(error.looP90Px) || error.looP90Px < 0)) return false;
  if (hasHeldOut && (!Number.isFinite(error.heldOutMeanPx) || error.heldOutMeanPx < 0 ||
      !Number.isFinite(error.heldOutP90Px) || error.heldOutP90Px < 0 ||
      !Number.isInteger(error.heldOutSamples) || error.heldOutSamples < 5)) return false;
  if (error.samples !== undefined && error.samples !== model.n) return false;
  if (error.looMaxPx != null && (!Number.isFinite(error.looMaxPx) || error.looMaxPx < 0)) return false;
  const validation = model.validation;
  if (validation !== undefined && validation !== null) {
    if (!validation || validation.independent !== hasHeldOut ||
        validation.kind !== (hasHeldOut ? "held-out" : "target-grouped-cv") ||
        !Number.isInteger(validation.samples) || validation.samples < 5 ||
        validation.meanPx !== (hasHeldOut ? error.heldOutMeanPx : error.looMeanPx) ||
        validation.p90Px !== (hasHeldOut ? error.heldOutP90Px : error.looP90Px)) return false;
  }
  const acceptanceMean = hasHeldOut ? error.heldOutMeanPx : error.looMeanPx;
  const acceptanceP90 = hasHeldOut ? error.heldOutP90Px : error.looP90Px;
  const expectedGrade = gradeFor(acceptanceMean, acceptanceP90, model.viewport);
  // "poor" is still a valid model: it enables movement only. Clicks stay gated
  // by the precision test, which refuses anything graded poor.
  return model.grade?.key === expectedGrade.key;
}

function failedPrecision(reason, rejected, viewport) {
  return {
    passed: false,
    reason,
    accepted: 0,
    rejected,
    targets: 0,
    mean: Infinity,
    p90: Infinity,
    max: Infinity,
    grade: gradeFor(Infinity, Infinity, viewport),
  };
}

export const DEFAULT_PRECISION_TARGETS = Object.freeze([
  Object.freeze({ x: 0.3, y: 0.5 }),
  Object.freeze({ x: 0.08, y: 0.02 }),
  Object.freeze({ x: 0.92, y: 0.02 }),
  Object.freeze({ x: 0.08, y: 0.98 }),
  Object.freeze({ x: 0.92, y: 0.98 }),
]);

function validPrecisionTargets(targets) {
  return Array.isArray(targets) && targets.length === 5 && targets.every((target) =>
    target && Number.isFinite(target.x) && Number.isFinite(target.y) &&
    target.x >= 0 && target.x <= 1 && target.y >= 0 && target.y <= 1
  ) && new Set(targets.map((target) => `${target.x}:${target.y}`)).size === 5;
}

/**
 * Pure held-out precision grading. Each accepted frame is
 * { x, y, target: { x, y }, frozen?, settling?, reason? }; coordinates are
 * normalized. Only the exact expected targets count, each needs repeated
 * accepted samples, and both frame-level mean and P90 must be fair or better.
 * Raw normalized coordinates (rawX/rawY or raw.x/raw.y) are required by
 * default so filtering cannot hide missing upstream observations.
 */
export function gradePrecisionFrames(model, frames, {
  viewport = { width: 1280, height: 800 },
  targets = DEFAULT_PRECISION_TARGETS,
  minSamplesPerTarget = 5,
  maxRejectionRatio = 0.2,
  requireRaw = true,
  maxTargetBiasPx,
  context = null,
} = {}) {
  const frameCount = Array.isArray(frames) ? frames.length : 0;
  if (!validViewport(viewport)) return failedPrecision("invalid-viewport", frameCount, { width: 1280, height: 800 });
  if (!isModelValid(model)) return failedPrecision("invalid-model", frameCount, viewport);
  if (context && !isCalibrationCompatible(model, context)) {
    return failedPrecision("incompatible-context", frameCount, viewport);
  }
  if (!Array.isArray(frames)) return failedPrecision("invalid-frames", 0, viewport);
  if (!validPrecisionTargets(targets)) return failedPrecision("invalid-targets", frameCount, viewport);
  if (!Number.isInteger(minSamplesPerTarget) || minSamplesPerTarget < 1) {
    return failedPrecision("invalid-options", frameCount, viewport);
  }
  if (!Number.isFinite(maxRejectionRatio) || maxRejectionRatio < 0 || maxRejectionRatio > 1) {
    return failedPrecision("invalid-options", frameCount, viewport);
  }
  if (typeof requireRaw !== "boolean") return failedPrecision("invalid-options", frameCount, viewport);
  const biasLimit = maxTargetBiasPx ?? Math.max(24, Math.min(viewport.width, viewport.height) * 0.04);
  if (typeof biasLimit !== "number" || Number.isNaN(biasLimit) || biasLimit < 0) {
    return failedPrecision("invalid-options", frameCount, viewport);
  }

  const records = [];
  const rawRecords = [];
  const counts = new Array(targets.length).fill(0);
  let rejected = 0;
  let invalidRaw = 0;
  for (const frame of frames) {
    if (!frame || frame.frozen || frame.settling || frame.unsafe || (frame.reason != null && frame.reason !== "tracking")) {
      rejected += 1;
      continue;
    }
    const target = frame.target;
    const coordinates = [frame.x, frame.y, target?.x, target?.y];
    if (!coordinates.every((value) => Number.isFinite(value) && value >= 0 && value <= 1)) {
      rejected += 1;
      continue;
    }
    const targetIndex = targets.findIndex((expected) => expected.x === target.x && expected.y === target.y);
    if (targetIndex < 0) {
      rejected += 1;
      continue;
    }
    counts[targetIndex] += 1;
    const dx = (frame.x - target.x) * viewport.width;
    const dy = (frame.y - target.y) * viewport.height;
    const record = { targetIndex, dx, dy, error: Math.hypot(dx, dy) };
    records.push(record);
    const rawX = Number.isFinite(frame.rawX) ? frame.rawX : frame.raw?.x;
    const rawY = Number.isFinite(frame.rawY) ? frame.rawY : frame.raw?.y;
    const rawSupplied = frame.rawX != null || frame.rawY != null || frame.raw != null;
    if (rawSupplied) {
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY) ||
          rawX < 0 || rawX > 1 || rawY < 0 || rawY > 1) {
        invalidRaw += 1;
      } else {
        const rawDx = (rawX - target.x) * viewport.width;
        const rawDy = (rawY - target.y) * viewport.height;
        if (!Number.isFinite(rawDx) || !Number.isFinite(rawDy)) {
          invalidRaw += 1;
        } else {
          rawRecords.push({ targetIndex, dx: rawDx, dy: rawDy, error: Math.hypot(rawDx, rawDy) });
        }
      }
    }
  }

  const summarise = (items) => {
    const errors = items.map((item) => item.error);
    const mean = errors.length ? errors.reduce((sum, value) => sum + value, 0) / errors.length : Infinity;
    const bias = items.length ? {
      x: items.reduce((sum, item) => sum + item.dx, 0) / items.length,
      y: items.reduce((sum, item) => sum + item.dy, 0) / items.length,
    } : { x: 0, y: 0 };
    return {
      samples: items.length,
      mean,
      p90: percentile(errors, 90),
      max: errors.length ? Math.max(...errors) : Infinity,
      bias,
      biasPx: Math.hypot(bias.x, bias.y),
    };
  };
  const summary = summarise(records);
  const rawSummary = summarise(rawRecords);
  const targetStats = targets.map((target, index) => ({
    target: { ...target },
    ...summarise(records.filter((record) => record.targetIndex === index)),
  }));
  const maxTargetBias = Math.max(0, ...targetStats.map((stats) => stats.biasPx));
  const mean = summary.mean;
  const p90 = summary.p90;
  const max = summary.max;
  const grade = gradeFor(mean, p90, viewport);
  const covered = counts.filter((count) => count > 0).length;
  const result = {
    passed: false,
    reason: null,
    accepted: records.length,
    rejected,
    rejectionRatio: frameCount ? rejected / frameCount : 0,
    targets: covered,
    expectedTargets: targets.length,
    minSamplesPerTarget,
    maxRejectionRatio,
    requireRaw,
    targetBiasLimitPx: biasLimit,
    samplesPerTarget: counts,
    targetStats,
    bias: summary.bias,
    biasPx: summary.biasPx,
    maxTargetBiasPx: maxTargetBias,
    mean,
    p90,
    max,
    rawSamples: rawRecords.length,
    invalidRawSamples: invalidRaw,
    rawCoverage: records.length ? rawRecords.length / records.length : 0,
    rawMean: rawRecords.length ? rawSummary.mean : null,
    rawP90: rawRecords.length ? rawSummary.p90 : null,
    rawMax: rawRecords.length ? rawSummary.max : null,
    filteringDeltaPx: rawRecords.length ? mean - rawSummary.mean : null,
    output: "filtered-page-output",
    bridgeVerified: false,
    grade,
  };
  if (covered < targets.length) return { ...result, reason: "insufficient-targets" };
  if (counts.some((count) => count < minSamplesPerTarget)) return { ...result, reason: "insufficient-samples" };
  if (result.rejectionRatio > maxRejectionRatio) return { ...result, reason: "rejection-budget" };
  if (maxTargetBias > biasLimit) return { ...result, reason: "target-bias" };
  if (grade.key === "poor") return { ...result, reason: "poor-precision" };
  if (invalidRaw > 0) return { ...result, reason: "invalid-raw" };
  if (requireRaw && rawRecords.length !== records.length) return { ...result, reason: "missing-raw" };
  return { ...result, passed: true };
}

export function modelSummary(model) {
  if (!model) return null;
  return {
    mode: model.inputMode,
    mapping: model.mapping || "affine",
    validation: model.validation || null,
    space: model.space,
    points: model.n,
    precise: model.precise,
    createdAt: model.createdAt,
    error: model.error,
    grade: model.grade,
    viewport: model.viewport,
  };
}



