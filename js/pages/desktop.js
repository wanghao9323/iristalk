/* Desktop / in-page gaze control.
   The page owns the safety gates; the local bridge owns a second, independent
   set. Clicks are off until calibrated, precision-tested and explicitly armed. */

import { h, clear, icon, toast, modal, confirmDialog, copyText, clamp, prefersReducedMotion } from "../lib/dom.js";
import { L } from "../lib/i18n.js";
import { registerActions } from "../lib/actions.js";
import { describeState } from "../lib/statusText.js";
import { updateSpine } from "../lib/spine.js";
import {
  store, getSettings, setSetting, getConsent, setConsent,
  getBridgeToken, getCalibrationModel, saveCalibrationModel,
} from "../lib/store.js";
import { createProfile, observe, setEnabled, resetProfile, clampDwell, DWELL_MIN, DWELL_MAX } from "../lib/dwellProfile.js";
import { evaluateCalibrationHealth, SNOOZE_MS } from "../lib/health.js";
import {
  localSiteInfo, bridgeHealth, bridgeState, bridgePair, bridgeStart,
  bridgeArmClicks, bridgeDisarmClicks, bridgeClick, bridgeHeartbeat, bridgePause, bridgePanic, MovePump,
} from "../lib/bridge.js";
import { isBrowserControlSession, isSafeControlSession, keepControlSessionAlive, prepareControlConnection } from "../lib/quick-connect.js";
import { startFaceEngine, listCameras } from "../vision/face.js";
import { fitAndGrade, gradePrecisionFrames, isModelValid, inputModeLabel, createCalibrationContext, createCalibrationSampler, isCalibrationCompatible, validateCalibrationContext, DEFAULT_PRECISION_TARGETS } from "../vision/calib.js";
import { GazePipeline } from "../vision/pipeline.js";
import { OneEuroFilter, clamp01 } from "../vision/filters.js";
import { viewportPointToScreen, viewportMetrics, viewportCoverage, createOnlineGazeModel, snapToTarget } from "../vision/free-gaze.js";
import { collectTargets, decide, sigmaForResidual, createDwellGate } from "../vision/gaze-targets.js";
import { speak } from "../lib/tts.js";

const CLICK_LEASE = 180;
const PRECISION_POINTS = DEFAULT_PRECISION_TARGETS.length;
const PRECISION_SAMPLES = 24;
const PRECISION_TIMEOUT_MS = 30000;
const BRIDGE_POLL_MS = 5000;

const MODE_META = {
  pupil: {
    zh: "瞳孔控制",
    en: "Pupil control",
    zhDesc: "虹膜相对眼框的位置。默认两步校准，快速且便于验证。",
    enDesc: "Iris position inside the eye. Default two-step calibration, quick to verify.",
  },
  head: {
    zh: "头部控制",
    en: "Head control",
    zhDesc: "头部偏转与面部位置。动作更大，通常更稳，也是原版的默认路径。",
    enDesc: "Head yaw/pitch plus face position. Larger motions, usually steadier, and the original default path.",
  },
  hybrid: {
    zh: "瞳孔 + 头部",
    en: "Pupil + head",
    zhDesc: "高级选项。需要更多采样点，适合虹膜检测不稳定时。",
    enDesc: "Advanced option. Needs more samples when iris detection is unreliable.",
  },
};

const state = {
  // Host shell this panel is mounted in: "desktop" (own page) or "browser"
  // (embedded in the browser-control page, which then owns the heartbeat).
  hostVariant: "desktop",
  mode: "desktop",
  // 2026-11-29 真人 FHD 录像：纯眼动(pupil)左右 1.2σ/上下 0.8σ，hybrid 左右 3.4σ/上下 1.1σ，
  // head 3.5σ/3.5σ。屏幕目标只让眼球转 ±4–7°，1080p 下虹膜位移 ≈1–2 px，接近关键点精度极限；
  // 用户自然会以头辅助，hybrid 把头动纳入模型而不是当污染。所以默认改为 hybrid。
  inputMode: "hybrid",
  camera: null,
  cameraSession: 0,
  cameraStage: null,
  cameraMessage: "",
  cameraBusy: false,
  bridge: { online: false, local: false, reason: "", health: null, state: null, paired: false, fetching: false, message: "" },
  quick: { tone: "idle", message: "" },
  calib: null,
  precisionTest: null,
  precision: null,
  control: null,
  practiceCount: 0,
  fps: 0,
  lastFrameAt: 0,
};
let refs = {};
let mounted = false;
let pollTimer = 0;
let devicesRequested = false;
let cameraStart = null;
let controlStart = null;
let captureStart = null;
let bridgeRelease = Promise.resolve();
let quickConnectController = null;
let quickConnectGeneration = 0;
let preparedHeartbeatStop = null;
let preparedHeartbeatState = null;
let sharedAuthorizationTransition = null;
let sharedSessionListener = null;
let sharedEmergencyListener = null;
let lastActiveStep = null;

function canFinishStart(start) {
  return !start.cancelled && mounted && !document.hidden && !sharedAuthorizationTransition
    && state.camera === start.camera && state.mode === start.mode
    && state.inputMode === start.inputMode;
}

function releaseBridge(reason, panic = false, pendingArm = null, sessionId = "", { keepalive = false } = {}) {
  const stop = async () => {
    try {
      const paused = await (panic ? bridgePanic({ keepalive }) : bridgePause(reason, { ...(sessionId ? { sessionId } : {}), keepalive }));
      if (paused?.ok === true && paused.active === false) return "paused";
      if (mounted) toast(L("未能确认控制已停止，请立即使用急停。", "Could not confirm that control stopped. Use emergency stop now."), { type: "danger" });
      return "unconfirmed";
    } catch (err) {
      if (!panic && sessionId && (err.code === "state" || err.status === 409)) return "not-owned";
      if (mounted) toast(err.message, { type: "danger" });
      return "unconfirmed";
    }
  };
  const firstStop = stop();
  bridgeRelease = Promise.all([bridgeRelease, firstStop, pendingArm?.catch(() => {})]).then(async ([, outcome]) => {
    if (pendingArm && outcome === "unconfirmed") await stop();
  });
  return bridgeRelease;
}

function spaceForMode(mode = state.mode) {
  return mode === "desktop" ? "screen" : "viewport";
}

function currentModel() {
  try {
    return getCalibrationModel(spaceForMode(), calibrationContext());
  } catch {
    return null;
  }
}

function calibrationContext(space = spaceForMode(), captureRect = undefined) {
  return createCalibrationContext({
    space,
    inputMode: state.inputMode,
    viewport: space === "screen"
      ? { width: window.screen.width, height: window.screen.height }
      : { width: window.innerWidth, height: window.innerHeight },
    devicePixelRatio: window.devicePixelRatio,
    screen: window.screen,
    camera: state.camera,
    sessionId: state.cameraSession,
    captureRect,
  });
}

function modelMatches(model = currentModel()) {
  return !!(model && isModelValid(model) && model.inputMode === state.inputMode);
}

function gradeTone(grade) {
  return grade?.tone === "ok" ? "ok" : grade?.tone === "warn" ? "warn" : "bad";
}

function formatSigned(n) {
  if (!Number.isFinite(n)) return "—";
  return `±${Math.round(n)} px`;
}

/**
 * Calibration errors are measured in CSS pixels because the page maps the
 * screen in CSS coordinates. The OS cursor moves in physical pixels, so on a
 * 200% display a "32 px" reading is really 64 px under the pointer. Scale
 * screen-space numbers for display so the copy matches what the user sees.
 * In-page (viewport) control genuinely moves in CSS pixels, so it stays 1:1.
 */
function pxScaleFor(space = spaceForMode()) {
  if (space !== "screen") return 1;
  const ratio = window.devicePixelRatio || 1;
  return ratio > 1.05 ? ratio : 1;
}

function pxLabel(value, space = spaceForMode()) {
  if (!Number.isFinite(value)) return NaN;
  return value * pxScaleFor(space);
}

/** Turn calibration engine errors into copy a user can act on. */
function calibrationCopy(err) {
  const raw = err?.message || String(err || "");
  const table = [
    [/仅支持瞳孔|pupil only|projective.*pupil/i,
      L("射影映射只适用于「瞳孔控制」。当前输入方式请切换到瞳孔，或改用头部控制后重试。",
        "Projective mapping only works with pupil control. Switch the input mode to pupil, or use head control and try again.")],
    [/缺少残差验证自由度|residual degrees/i,
      L("校准点重复采集不足，无法验证精度。请保持姿势稍久一点，让每个点重复采集 2 次以上再试。",
        "Not enough repeated samples to validate accuracy. Hold each dot a little longer so every point is captured twice or more.")],
    [/秩不足|rank-deficient/i,
      L("校准点的分布过于集中，模型无法建立映射。请让圆点铺满屏幕四角后重新校准。",
        "The calibration points are too clustered to build a mapping. Cover all four corners and recalibrate.")],
    [/视口尺寸无效|invalid viewport/i,
      L("窗口尺寸异常，请调整窗口大小后重新校准。",
        "The window size looks wrong; resize the window and recalibrate.")],
    [/非有限|not finite|NaN/i,
      L("部分采样数据异常，已丢弃。请重新校准，并保持光线充足。",
        "Some samples were invalid and were dropped. Recalibrate with better lighting.")],
    [/没有有效误差|no usable error|无效拟合|unusable/i,
      L("这次采集的样本无法构成可用模型，请重新校准。",
        "This sample set could not form a usable model; please recalibrate.")],
  ];
  for (const [pattern, copy] of table) if (pattern.test(raw)) return copy;
  return L(`校准失败：${raw}`, `Calibration failed: ${raw}`);
}

function clock(seconds) {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function statLine(label) {
  const strong = h("strong", { text: "—" });
  return { node: h("div", { class: "stat-line" }, h("span", { text: label }), strong), strong };
}

function button(label, { iconName, variant = "btn", onClick, disabled = false, title } = {}) {
  return h("button", {
    type: "button",
    class: variant,
    disabled: !!disabled,
    title,
    onclick: onClick,
  }, iconName ? icon(iconName, 16) : null, label);
}

function note(iconName, text, tone = "") {
  return h("div", { class: `note ${tone}`.trim() }, icon(iconName, 18), h("span", { text }));
}

function stepCard(number, title, hint, key) {
  const stateChip = h("span", { class: "chip chip-quiet step-state", text: L("未开始", "Pending") });
  const body = h("div", { class: "step-body", hidden: true });
  const toggle = h("button", {
    type: "button",
    class: "step-toggle",
    "aria-expanded": "false",
    "aria-label": L(`展开${title}`, `Expand ${title}`),
    onclick: () => {
      body.hidden = !body.hidden;
      step.manualOpen = !body.hidden;
      toggle.setAttribute("aria-expanded", body.hidden ? "false" : "true");
      toggle.setAttribute("aria-label", body.hidden ? L(`展开${title}`, `Expand ${title}`) : L(`收起${title}`, `Collapse ${title}`));
    },
  }, icon("chevronDown", 18));
  const card = h("div", { class: "step-card", "data-step": key },
    h("div", { class: "step-head" },
      h("span", { class: "step-num" }, number === null
        ? icon("settings", 16)
        : String(number).padStart(2, "0")),
      h("div", { class: "step-head-copy" }, h("h3", { text: title }), h("p", { text: hint })),
      stateChip,
      toggle
    ),
    body
  );
  const step = { card, body, chip: stateChip, toggle, manualOpen: null };
  return step;
}

function setStep(card, chip, { label, tone = "quiet", active = false, done = false, toggle }) {
  card.classList.toggle("is-active", !!active);
  card.classList.toggle("is-done", !!done);
  chip.className = `chip chip-${tone} step-state`;
  chip.textContent = label;
  if (toggle) {
    const title = card.querySelector(".step-head-copy h3").textContent;
    toggle.setAttribute("aria-label", card.querySelector(".step-body").hidden
      ? L(`展开${title}`, `Expand ${title}`)
      : L(`收起${title}`, `Collapse ${title}`));
  }
}

/* ------------------------------------------------------------------ */
/* Bridge                                                             */
/* ------------------------------------------------------------------ */

async function refreshBridge({ quiet = true } = {}) {
  if (state.bridge.fetching) return;
  if (document.hidden) return;
  state.bridge.fetching = true;
  try {
    const info = localSiteInfo();
    state.bridge.local = info.ok;
    state.bridge.reason = info.reason;
    if (!info.ok) {
      state.bridge.online = false;
      state.bridge.paired = false;
      state.bridge.message = info.reason;
      return;
    }
    const health = await bridgeHealth();
    state.bridge.online = !!health.ok;
    state.bridge.health = health.ok ? health : null;
    state.bridge.message = health.ok ? "" : health.reason || "";
    if (health.ok) {
      const token = getBridgeToken();
      if (token) {
        try {
          const st = await bridgeState(token);
          state.bridge.paired = true;
          state.bridge.state = st;
        } catch (err) {
          state.bridge.state = null;
          state.bridge.paired = false;
          if (err.status === 401) state.bridge.message = L("配对码无效，请重新输入。", "The pairing code is invalid; enter it again.");
          else if (!quiet) state.bridge.message = err.message;
        }
      } else {
        state.bridge.paired = false;
      }
    }
  } finally {
    state.bridge.fetching = false;
    renderBridge();
    renderStatus();
    renderSteps();
    renderControl();
  }
}

async function pairBridge() {
  if (!refs.tokenInput) return;
  const token = refs.tokenInput.value.trim();
  if (!token) {
    toast(L("请输入配对码。", "Enter the pairing code."), { type: "warn" });
    return;
  }
  refs.pairBtn.disabled = true;
  try {
    const st = await bridgePair(token);
    state.bridge.paired = true;
    state.bridge.state = st;
    state.bridge.message = "";
    toast(L("配对成功，桥接已连接。", "Paired. The bridge is connected."), { type: "ok" });
  } catch (err) {
    toast(err.message, { type: "danger", duration: 6000 });
    state.bridge.message = err.message;
  } finally {
    refs.pairBtn.disabled = false;
    renderBridge();
    renderStatus();
    renderSteps();
    renderControl();
  }
}

function quickIdleMessage() {
  return L("桌面桥接尚未准备。点击下方按钮自动配对；点击和文字输入保持关闭。", "The desktop bridge is not prepared. Connect automatically below; clicks and typing stay off.");
}

function quickConnectIsCurrent(generation, signal) {
  return mounted && !document.hidden
    && quickConnectGeneration === generation
    && quickConnectController?.signal === signal
    && !signal.aborted;
}

function assertQuickConnectCurrent(generation, signal) {
  if (quickConnectIsCurrent(generation, signal)) return;
  const error = new Error(L("桌面准备已取消。", "Desktop preparation was cancelled."));
  error.code = "cancelled";
  throw error;
}

function cancelQuickConnect() {
  quickConnectGeneration += 1;
  quickConnectController?.abort();
  quickConnectController = null;
  state.quick = { tone: "idle", message: "" };
  if (mounted) renderQuickConnect();
}

function stopPreparedHeartbeat() {
  preparedHeartbeatStop?.();
  preparedHeartbeatStop = null;
  preparedHeartbeatState = null;
}

function keepPreparedSessionAlive(prepared) {
  stopPreparedHeartbeat();
  const sessionId = prepared.sessionId;
  preparedHeartbeatState = prepared;
  preparedHeartbeatStop = keepControlSessionAlive(prepared, {
    onLost: (error) => {
      if (!mounted || preparedHeartbeatState?.sessionId !== sessionId) return;
      stopPreparedHeartbeat();
      state.bridge.state = { ...prepared, active: false, allowClicks: false };
      state.quick = { tone: "error", message: error.message };
      toast(error.message, { type: "danger", duration: 7000 });
      renderAll();
    },
  });
}

function releasePreparedSession(reason, { keepalive = false } = {}) {
  const prepared = preparedHeartbeatState;
  stopPreparedHeartbeat();
  if (!prepared?.active) return;
  releaseBridge(reason, false, null, prepared.sessionId, { keepalive });
  if (mounted) {
    state.bridge.state = { ...prepared, active: false, allowClicks: false };
    state.quick = { tone: "idle", message: quickIdleMessage() };
    renderAll();
  }
}

async function quickConnect() {
  if (!mounted || document.hidden || quickConnectController || state.control || controlStart) return;
  if (state.mode !== "desktop") setSurface("desktop", { quiet: true });
  if (!mounted || document.hidden || state.control || controlStart) return;

  const generation = quickConnectGeneration + 1;
  quickConnectGeneration = generation;
  const controller = new AbortController();
  quickConnectController = controller;
  const signal = controller.signal;
  const stepMessages = {
    health: L("正在检查本地桥接…", "Checking the local bridge…"),
    pair: L("正在自动配对…", "Pairing automatically…"),
    session: L("正在准备点击关闭的安全会话…", "Preparing a safe session with clicks off…"),
  };
  state.quick = { tone: "pending", message: stepMessages.health };
  renderQuickConnect();

  try {
    const result = await prepareControlConnection({
      surface: "desktop",
      signal,
      onStep: (step) => {
        assertQuickConnectCurrent(generation, signal);
        state.quick = { tone: "pending", message: stepMessages[step] || stepMessages.health };
        renderQuickConnect();
      },
    });
    assertQuickConnectCurrent(generation, signal);
    state.bridge.local = true;
    state.bridge.online = true;
    state.bridge.paired = true;
    state.bridge.state = result.state;
    keepPreparedSessionAlive(result.state);
    state.bridge.health = {
      ...(state.bridge.health || {}),
      ...(state.bridge.health?.dryRun === undefined && result.state?.dryRun !== undefined
        ? { dryRun: result.state.dryRun }
        : {}),
    };
    state.bridge.reason = "";
    state.bridge.message = "";
    state.quick = { tone: "ok", message: "" };
    renderAll();
  } catch (error) {
    if (!quickConnectIsCurrent(generation, signal) || error?.code === "cancelled") return;
    state.quick = {
      tone: "error",
      message: error?.recovery === "launcher" || error?.code === "bridge-offline"
        ? L("本地桥接离线。请双击“一键启动 IrisTalk”，然后重试。", "The local bridge is offline. Double-click Launch IrisTalk, then retry.")
        : error?.message || L("桌面准备未完成，请重试。", "Desktop preparation did not finish. Retry."),
    };
    renderQuickConnect();
  } finally {
    if (quickConnectController === controller) {
      quickConnectController = null;
      if (mounted && !document.hidden && quickConnectGeneration === generation && !signal.aborted) renderQuickConnect();
    }
  }
}

/* ------------------------------------------------------------------ */
/* Camera                                                             */
/* ------------------------------------------------------------------ */

function onCameraStatus(info) {
  if (!mounted) return;
  if (info.stage === "camera-ended") stopCamera();
  state.cameraStage = info.stage;
  state.cameraMessage = info.message || "";
  if (info.stage === "inference-error" && info.detail) {
    state.cameraMessage += ` · ${info.detail}`;
  }
  renderCamera();
  renderCalibration();
  renderSteps();
  renderControl();
}

function onFrame({ features, fps, now }) {
  state.fps = fps;
  state.lastFrameAt = now;
  if (!mounted) return;
  if (state.freeGaze?.active) updateFreeGaze(features);
  else if (state.calib?.active) updateCalibration(features, now);
  else if (state.precisionTest?.active) updatePrecision(features, now);
  else if (state.control) updateControl(features, now);
}

async function startCamera() {
  if (state.cameraBusy || state.camera || !mounted || document.hidden) return;
  if (!getConsent()) {
    toast(L("请先勾选摄像头使用说明。", "Tick the camera consent first."), { type: "warn" });
    return;
  }
  if (!refs.video) return;
  state.precision = null;
  const controller = new AbortController();
  cameraStart = controller;
  const isCurrent = () => cameraStart === controller && !controller.signal.aborted && mounted;
  state.cameraBusy = true;
  state.cameraMessage = L("正在启动摄像头…", "Starting camera…");
  renderCamera();
  try {
    const handle = await startFaceEngine({
      video: refs.video,
      deviceId: getSettings().deviceId || undefined,
      resolution: getSettings().cameraResolution || "fhd",
      signal: controller.signal,
      onStatus: (info) => { if (isCurrent()) onCameraStatus(info); },
      onFrame: (frame) => { if (isCurrent()) onFrame(frame); },
    });
    if (!isCurrent()) {
      handle.stop();
      return;
    }
    state.camera = handle;
    state.cameraSession += 1;
    state.precision = null;
    state.cameraStage = "ready";
    refs.placeholder.hidden = true;
    await refreshDevices();
    if (isCurrent()) toast(L("摄像头已就绪。下一步：校准。", "Camera ready. Next: calibrate."), { type: "ok" });
  } catch (err) {
    if (!isCurrent()) return;
    state.camera = null;
    state.cameraStage = "error";
    state.cameraMessage = err?.message || String(err);
    refs.placeholder.hidden = false;
    toast(state.cameraMessage, { type: "danger", duration: 7000 });
  } finally {
    if (cameraStart === controller) {
      state.cameraBusy = false;
      renderCamera();
      renderCalibration();
      renderSteps();
      renderControl();
    }
  }
}

export function stopCamera({ keepalive = false, preserveBridge = false } = {}) {
  cameraStart?.abort();
  cameraStart = null;
  state.cameraBusy = false;
  state.cameraSession += 1;
  state.precision = null;
  stopControl({ reason: "camera-stop", quiet: true, keepalive, preserveBridge });
  cancelCalibration("camera-stop", { quiet: true });
  cancelPrecision("camera-stop", { quiet: true });
  try { state.camera?.stop(); } catch { /* ignore */ }
  state.camera = null;
  state.cameraStage = "stopped";
  state.cameraMessage = L("摄像头已关闭", "Camera stopped");
  if (refs.placeholder) refs.placeholder.hidden = false;
  renderCamera();
  renderCalibration();
  renderSteps();
  renderControl();
}

async function refreshDevices({ force = false } = {}) {
  if (devicesRequested && !force) return;
  devicesRequested = true;
  const devices = await listCameras();
  if (!refs.deviceSelect) return;
  const selected = getSettings().deviceId || "";
  clear(refs.deviceSelect);
  refs.deviceSelect.appendChild(h("option", { value: "", text: L("默认摄像头", "Default camera") }));
  devices.forEach((device, index) => {
    const label = device.label || L(`摄像头 ${index + 1}`, `Camera ${index + 1}`);
    refs.deviceSelect.appendChild(h("option", { value: device.deviceId, text: label }));
  });
  refs.deviceSelect.value = selected;
  refs.deviceSelect.disabled = !!state.camera;
}

async function changeDevice(value) {
  setSetting("deviceId", value);
  if (!state.camera) return;
  stopCamera();
  await startCamera();
}

async function changeResolution(value) {
  setSetting("cameraResolution", value);
  if (!state.camera) return;
  stopCamera();
  await startCamera();
}

/* ------------------------------------------------------------------ */
/* Calibration                                                        */
/* ------------------------------------------------------------------ */

const CALIB_POINTS = [
  [0.5, 0.5],
  [0.08, 0.08], [0.5, 0.08], [0.92, 0.08],
  [0.08, 0.5], [0.92, 0.5],
  [0.08, 0.92], [0.5, 0.92], [0.92, 0.92],
];
const CALIB_ADVANCED_POINTS = [
  [0.5, 0.5], [0.08, 0.08], [0.92, 0.08], [0.08, 0.92], [0.92, 0.92],
  [0.5, 0.08], [0.5, 0.92], [0.08, 0.5], [0.92, 0.5], [0.25, 0.35],
];

/**
 * 打开摄像头、尽量切全屏，但**全屏失败不再是致命的**：
 * 校准点可以在窗口里采，再按窗口在屏幕上的位置换算成屏幕坐标。
 * 返回 true 表示已经全屏（或本来就不需要）；false 表示没进全屏，继续按窗口校准。
 * 只有“开始动作本身失效”（相机被换掉/页面已经切走）才抛错。
 */
async function prepareCapture(kind, space) {
  const start = { kind, cancelled: false, camera: state.camera, mode: state.mode, inputMode: state.inputMode };
  captureStart = start;
  const needsFullscreen = space === "screen" && !document.fullscreenElement;
  renderAll();
  let entered = !needsFullscreen;
  try {
    if (needsFullscreen) {
      await document.documentElement.requestFullscreen({ navigationUI: "hide" });
      entered = true;
    }
  } catch {
    entered = false; // 浏览器拒绝全屏（常见于权限策略或不是用户手势），走窗口校准
  } finally {
    if (!canFinishStart(start)) {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
      captureStart = null;
      renderAll();
      throw new Error("capture-start-invalidated");
    }
    captureStart = null;
    renderAll();
  }
  return entered;
}

async function startCalibration() {
  if (!state.camera) {
    toast(L("请先启动摄像头。", "Start the camera first."), { type: "warn" });
    return;
  }
  if (state.control) {
    // 校准本来就必须停止移动控制：这里直接停掉再继续，而不是让用户自己找按钮
    stopControl({ reason: "calibration", quiet: true });
  }
  if (state.calib || state.precisionTest || captureStart || controlStart || !mounted || document.hidden) return;
  const space = spaceForMode();
  let entered = true;
  try {
    entered = await prepareCapture("calibration", space);
  } catch {
    return; // 开始动作本身失效（相机被换掉、页面已切换），不再弹“必须全屏”
  }
  // 没进全屏也照样校准：用窗口在屏幕上的位置把窗口内坐标换算成整屏坐标
  const windowed = space === "screen" && !document.fullscreenElement;
  const box = windowed ? viewportMetrics() : null;
  if (windowed && !box) {
    // 只有连窗口位置/屏幕尺寸都读不到时才真的没法做
    modal({
      title: L("无法确定窗口在屏幕上的位置", "Cannot locate the window on screen"),
      body: h("p", { style: { margin: 0 }, text: L("浏览器没有提供窗口在屏幕上的位置，只能改用全屏采集。按 F11（Mac 用 ⌃⌘F）切到全屏后再点一次“开始两步校准”。", "The browser did not report where the window sits on screen, so fullscreen capture is required. Press F11 (Ctrl+Cmd+F on Mac), then start the two-step calibration again.") }),
      actions: [{ label: L("我知道了", "Got it"), primary: true, onClick: () => {} }],
    });
    return;
  }
  // 全屏切换（或窗口校准前的布局）等布局真正落定，否则首帧就会误判“环境变了”
  await settleCaptureLayout();
  const targets = state.inputMode === "pupil"
    ? CALIB_POINTS
    : state.inputMode === "head" ? CALIB_ADVANCED_POINTS.slice(0, 7) : CALIB_ADVANCED_POINTS;
  // 采样目标的坐标系：全屏时就是屏幕归一化；窗口校准时要把窗口内的点换算过去
  const screenTargets = targets.map(([x, y]) => {
    if (!windowed) return { x, y };
    const p = viewportPointToScreen(x, y);
    return p ? { x: p.x, y: p.y } : { x, y };
  });
  const coverage = windowed ? viewportCoverage() : 1;
  const progressDots = h("div", { class: "calib-dots" });
  targets.forEach(() => progressDots.appendChild(h("i")));
  const hintMsg = h("span", { text: L("请注视圆点，保持自然姿势。", "Look at the dot and keep a natural posture.") });
  const hintCount = h("b", { class: "calib-count", text: `1 / ${targets.length}` });
  const hint = h("div", { class: "calib-tip", hidden: true }, hintCount, hintMsg);
  const stage = h("div", { class: "calib-stage" }, hint);
  const title = h("h2", { text: space !== "screen"
    ? L("窗口校准 · 网页控制", "Viewport calibration · web")
    : windowed
      ? L("窗口内校准 · 桌面控制（无需全屏）", "In-window calibration · desktop (no fullscreen)")
      : L("整屏校准 · 桌面控制", "Full-screen calibration · desktop") });
  const subline = space === "screen" && windowed
    ? L(`不用全屏也能校准：圆点只铺在当前窗口里，系统按窗口在屏幕上的位置换算整屏坐标。窗口越大越准（当前约占屏幕 ${Math.round(coverage * 100)}%），校准时请不要拖动或缩放窗口。`, `No fullscreen needed: the dots fill the current window and get mapped onto the whole screen using the window's position. Bigger window = better accuracy (currently about ${Math.round(coverage * 100)}% of the screen); do not move or resize the window while calibrating.`)
    : L("每个点约 1.3 秒。不要眯眼、不要追着圆点转头；自然看过去即可。空格可检查当前点，Esc 取消。", "Each point takes about 1.3 s. Do not squint or chase the dot with your head; just look naturally. Space checks the current point; Escape cancels.");
  const progressText = h("span", { text: `0 / ${targets.length}` });
  const layer = h("div", {
    class: "calib-layer",
    role: "dialog",
    "aria-modal": "true",
    "aria-label": L("视线校准", "Gaze calibration"),
  },
    h("div", { class: "calib-top" },
      h("div", {}, title, h("p", { text: subline })),
      h("div", { class: "calib-progress" }, progressText, progressDots)
    ),
    stage,
    h("div", { class: "calib-bottom" },
      h("div", { class: "calib-hint", text: L("若圆环反复回退，说明特征在抖动：调亮面部光线，或改用头部控制。", "If the ring keeps falling back, the features are unstable: improve light on your face, or switch to head control.") }),
      h("div", { class: "calib-actions" },
        button(L("取消", "Cancel"), { iconName: "x", onClick: () => cancelCalibration("user") })
      )
    )
  );
  document.body.appendChild(layer);
  state.calib = {
    active: true,
    space,
    // 全屏刚生效时布局还没落定，基线延后到首个稳定帧再锁（见 calibrationTick）
    context: null,
    unstableUntil: 0,
    contextNotified: false,
    precise: false,
    targets,
    // 采样用的目标坐标（屏幕归一化）。窗口校准时由窗口位置换算而来。
    screenTargets,
    windowed,
    windowBox: box,
    coverage,
    index: -1,
    progress: 0,
    sampler: createCalibrationSampler({
      inputMode: state.inputMode,
      requiredBursts: 3,
      // 2026-11-29 真人实测：头在 1 s 尺度慢漂移（yaw ±15°、距离 34→64 cm），220 ms 的窗口根本看不到；
      // 拉到 450 ms。30 fps 下 15 帧才够 467 ms（14 帧只有 433 ms，永远凑不满时长）。
      burstFrames: 15,
      burstDurationMs: 450,
      burstGapMs: 100,
      settleMs: 300,
      timeoutMs: 6000,
      maxFrameGapMs: 600,
      maxDropouts: 4,
      maxConsecutiveDropouts: 2,
      maxAttempts: 2,
      // 摄像头刚开、全屏刚切换的前 1.2 秒常拿不到人脸，不要算作“信号丢了”
      warmupMs: 1200,
      // 高频抖动：收紧到 0.35 倍（真人头稳时 yaw 1 s 波动只有 0.1°，旧阈值 2° 松了 20 倍）
      limitsScale: 0.35,
      // 慢漂移：放宽到 2.5 倍。真人"头稳"注视时头仍有 1–2.6°/s 的生理性漂移（看上/下靶点头会点一下），
      // 旧阈值 0.8°/s 下 5 个靶点只有 1 个能通过——这是 v7 校准采不到干净样本的直接原因。
      slopeScale: 2.5,
      // 跨 burst（~1.6 s）头部有 0.5–1.5° 的生理性慢漂移，不可消除；这一项维持旧阈值
      crossScale: 1,
      // 稳不稳看头部，不看眼球：注视时眼球本来就有微颤/扫视（eyeX 帧间 0.01–0.03），
      // 用它判稳会把正常注视全判成漂移。
      stabilityKeys: ["yaw", "pitch", "faceX", "faceY"],
    }),
    sampling: null,
    retryPending: false,
    lastFrameAt: performance.now(),
    ticker: 0,
    resizeHandler: null,
    orientationHandler: null,
    samples: [],
    layer,
    stage,
    hint,
    hintMsg,
    hintCount,
    progressText,
    progressDots,
    dot: null,
    holdRing: null,
    capturePending: false,
    keyHandler: null,
    fullHandler: null,
  };
  const cal = state.calib;
  const validateResizedContext = () => requestAnimationFrame(() => {
    if (state.calib !== cal || !cal.active || !cal.context) return;
    // 窗口校准时窗口一挪/一缩放，窗口内坐标到屏幕坐标的换算就变了，
    // 已采的点和后面的点不在同一坐标系里 —— 必须重来，而不是接着采。
    if (cal.windowed) {
      const now = viewportMetrics();
      const was = cal.windowBox;
      if (!now || !was || Math.abs(now.left - was.left) > 1 || Math.abs(now.top - was.top) > 1
        || Math.abs(now.width - was.width) > 1 || Math.abs(now.height - was.height) > 1
        || Math.abs(now.screenWidth - was.screenWidth) > 1 || Math.abs(now.screenHeight - was.screenHeight) > 1) {
        cancelCalibration("window-moved", { quiet: true });
        toast(L("校准时窗口位置或大小变了，已中止；请把窗口放到想要的位置后再重新校准。", "The window moved or resized during calibration, so it stopped. Put the window where you want it, then calibrate again."), { type: "danger" });
        return;
      }
    }
    if (!calibrationContextStillValid(cal)) invalidateCalibrationContext(cal);
  });
  cal.resizeHandler = validateResizedContext;
  cal.orientationHandler = validateResizedContext;
  window.addEventListener("resize", cal.resizeHandler);
  window.screen.orientation?.addEventListener("change", cal.orientationHandler);
  cal.ticker = setInterval(calibrationTick, 100);
  cal.keyHandler = (ev) => {
    if (!cal.active) return;
    if (ev.key === "Escape") {
      ev.preventDefault();
      cancelCalibration("escape");
    } else if (ev.key === " " || ev.key === "Enter") {
      if (document.activeElement === cal.dot) return; // the button click handles it
      ev.preventDefault();
      if (cal.index < 0) beginCalibrationCapture();
      else capturePoint(true);
    }
  };
  cal.fullHandler = () => {
    // 只在真的靠全屏采集时才把“退出全屏”当失败；窗口校准本来就不在全屏里
    if (cal.windowed) return;
    if (cal.active && space === "screen" && !document.fullscreenElement) cancelCalibration("fullscreen-exit", { quiet: true });
  };
  document.addEventListener("keydown", cal.keyHandler);
  document.addEventListener("fullscreenchange", cal.fullHandler);
  renderSteps();
  renderCalibration();
  beginCalibrationCapture();
}

/* ------------------------------------------------------------------ */
/* 免校准实时追踪（试用）                                                */
/* ------------------------------------------------------------------ */

const FREE_TARGETS = [
  { key: "tl", x: 0.18, y: 0.24 },
  { key: "tr", x: 0.82, y: 0.24 },
  { key: "c", x: 0.5, y: 0.5 },
  { key: "bl", x: 0.18, y: 0.78 },
  { key: "br", x: 0.82, y: 0.78 },
];
const FREE_SNAP_RADIUS = 0.11;

/**
 * 免校准试用（目标级版本）
 *
 * 上一个版本证明了“锚定 + 点击即标签 + 磁吸”这条链路能跑通，但它只演示了 5 个固定靶点。
 * 真正的交互不是“打到某个坐标”，而是“我是不是在看这个按钮”。纯 RGB 的绝对坐标误差
 * 在桌面距离上是 2–5 cm（GazeCapture/iTracker 零校准 1.71/2.53 cm 已是上限），
 * 这个量级无法靠算法消掉，但**远大于目标间距**才叫不可用 —— 而页面上相邻按钮的间距
 * 通常就是 8–15% 屏宽，正好可判。
 *
 * 所以这一版换了提法：
 *  1) 目标集直接来自页面真实控件（collectTargets：可见、可用、不算太小，视口归一化）；
 *  2) 预测点当高斯均值，算每个目标的后验概率，要求“概率够高 + 领先第二名够多”才算确定，
 *     不确定就明说，不硬选（decide）；
 *  3) 同一目标稳定停留 800 ms 才触发（createDwellGate），杜绝视线扫过就误点；
 *     危险按钮（停止/断开/删除这类）永远只高亮，必须手动按 Enter。
 *
 * 本页试用只在页内点真实控件：不写校准模型、不移动系统光标、不影响点击门禁。
 */
function startFreeGazeTrial() {
  if (state.freeGaze?.active) return;
  if (!state.camera) {
    toast(L("请先启动摄像头。", "Start the camera first."), { type: "warn" });
    return;
  }
  if (state.calib || state.precisionTest) return;
  if (state.control) stopControl({ reason: "free-gaze", quiet: true });
  /*
   * 免校准模型 = 物理几何冷启动 + 向几何先验收缩的在线修正（见 free-gaze.js）。
   * head 模式只用头部朝向；pupil / hybrid 都用"眼球 + 头部 + 位置"的完整视线。
   * 不再有 minSamples 门槛：0 样本时就是物理几何，每一条点击标签都只在它附近做微调。
   */
  const trialMode = state.inputMode === "head" ? "head" : "hybrid";
  const model = createOnlineGazeModel({ inputMode: trialMode });
  const gate = createDwellGate({ dwellMs: 800 });
  // 免校准路径此前把 predict 的原始点 1:1 画出来，逐帧噪声直接变成准心乱晃。
  // 复用 pipeline 同款 OneEuroFilter：慢速时强抑制抖动，快速扫视仍能跟上。
  const smoothing = 0.42;
  const filterMinCutoff = 0.75 + (1 - smoothing) * 3.6;
  const filterBeta = 0.022 - smoothing * 0.012;
  const filterX = new OneEuroFilter({ minCutoff: filterMinCutoff, beta: filterBeta });
  const filterY = new OneEuroFilter({ minCutoff: filterMinCutoff, beta: filterBeta });
  const dot = h("div", {
    class: "free-gaze-dot",
    style: {
      position: "fixed", width: "18px", height: "18px", marginLeft: "-9px", marginTop: "-9px",
      borderRadius: "50%", background: "var(--accent, #2f7cf6)", opacity: "0.9",
      pointerEvents: "none", boxShadow: "0 0 0 6px rgba(47,124,246,0.16)", zIndex: "70", display: "none",
    },
  });
  // 选中框：画在“系统认为你在看的那个控件”外面，绿色代表足够确定
  const ring = h("div", {
    style: {
      position: "fixed", border: "2px solid #7ee0a1", borderRadius: "10px", pointerEvents: "none",
      zIndex: "70", display: "none", boxShadow: "0 0 0 4px rgba(126,224,161,0.18)",
      transition: "left 90ms linear, top 90ms linear, width 90ms linear, height 90ms linear",
    },
  });
  // 停留进度条：贴在选中框下沿，走满即触发
  const dwellBar = h("div", {
    style: {
      position: "fixed", height: "3px", width: "0px", background: "#7ee0a1", borderRadius: "2px",
      pointerEvents: "none", zIndex: "71", display: "none",
    },
  });
  /*
   * 锚定十字：固定在视口正中，锚定完成前一直显示。之前只在底部小字里提了一句
   * "看屏幕正中按空格"，状态栏又只在锚定之后才显示锚定状态——用户根本不知道要先锚定，
   * 实测整段试用都停在"样本 0/5"的冷启动上。现在：醒目的十字 + 倒计时自动锚定，
   * 状态栏明确显示"未锚定"，空格可随时重新锚定。
   */
  const cross = h("div", {
    "data-gaze-ignore": "1",
    style: {
      position: "fixed", left: "50%", top: "50%", width: "56px", height: "56px",
      transform: "translate(-50%, -50%)", pointerEvents: "none", zIndex: "72", display: "none",
    },
  },
    h("div", { style: { position: "absolute", left: "50%", top: "0", width: "2px", height: "100%", marginLeft: "-1px", background: "rgba(47,124,246,0.9)" } }),
    h("div", { style: { position: "absolute", top: "50%", left: "0", height: "2px", width: "100%", marginTop: "-1px", background: "rgba(47,124,246,0.9)" } }),
    h("div", { style: { position: "absolute", left: "50%", top: "50%", width: "14px", height: "14px", margin: "-7px 0 0 -7px", borderRadius: "50%", border: "2px solid #fff", background: "rgba(47,124,246,0.35)" } }),
  );
  const crossLabel = h("div", {
    style: {
      position: "absolute", left: "50%", top: "100%", transform: "translateX(-50%)", marginTop: "10px",
      whiteSpace: "nowrap", padding: "4px 10px", borderRadius: "8px", background: "rgba(17,24,39,0.92)",
      color: "#fff", fontSize: "13px", font: "inherit",
    },
  });
  cross.append(crossLabel);
  const stat = h("span", { style: { fontSize: "12px", opacity: "0.9" } });
  // 状态/警示行：头在动 / 没脸 / 锚定被拒 等即时反馈，只在有内容时占位
  const statusLine = h("div", {
    "data-free-status": "1",
    style: { display: "none", marginTop: "6px", padding: "6px 10px", borderRadius: "8px", fontSize: "13px", fontWeight: "600", textAlign: "center" },
  });
  const hint = h("p", {
    style: { margin: "6px 0 0", fontSize: "12px", opacity: "0.75" },
    text: L("① 先注视屏幕正中的蓝色十字，倒计时结束自动锚定（随时按空格重新锚定）；② 之后眼睛看向哪个按钮，准星就跟到哪里，绿框停 0.8 秒自动选中（危险按钮只框不点，需按 Enter）；③ 看一眼 ◎ 点一下、或你自然点击页面，都会让它越来越准。",
      "1) Look at the blue crosshair in the centre; it anchors automatically after the countdown (press Space any time to re-anchor). 2) Look at a button: the cursor follows, a green box locks on and picks it after 0.8 s (risky buttons only highlight, press Enter). 3) Looking at a ◎ and clicking it, or your own clicks, keep improving it."),
  });
  const auto = { on: true };
  const stopBtn = button(L("结束", "Stop"), { iconName: "x", variant: "btn", onClick: () => stopFreeGazeTrial("user") });
  const anchorBtn = button(L("锚定屏幕中心", "Anchor at centre"), { iconName: "target", variant: "btn", onClick: () => anchorFreeGaze() });
  const diagBtn = button(L("导出诊断", "Export diagnostics"), { iconName: "download", variant: "btn", onClick: () => exportFreeGazeDiagnostics() });
  const autoBtn = button(L("自动选中：开", "Auto-pick: on"), { iconName: "check", variant: "btn", onClick: () => {
    auto.on = !auto.on;
    autoBtn.textContent = auto.on ? L("自动选中：开", "Auto-pick: on") : L("自动选中：关", "Auto-pick: off");
  } });
  const bar = h("div", {
    "data-gaze-ignore": "1",
    style: {
      position: "fixed", left: "50%", transform: "translateX(-50%)", bottom: "16px", zIndex: "71",
      maxWidth: "min(760px, 94vw)", padding: "10px 14px", borderRadius: "12px",
      background: "rgba(17,24,39,0.92)", color: "#fff", font: "inherit", pointerEvents: "none",
    },
  },
    h("div", { style: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" } },
      h("strong", { text: L("免校准试用 · 目标级选择（只在页内生效）", "Calibration-free trial: target picking (this page only)") }),
      h("div", { style: { marginLeft: "auto", display: "flex", gap: "8px" } }, anchorBtn, diagBtn, autoBtn, stopBtn)
    ),
    h("div", { style: { marginTop: "6px" } }, stat),
    statusLine,
    hint
  );
  [anchorBtn, diagBtn, autoBtn, stopBtn].forEach((btn) => { btn.style.pointerEvents = "auto"; });
  // 训练靶仍然保留（快速攒几条标签），但它不参与“控件目标集”
  const targetEls = FREE_TARGETS.map((target) => {
    const el = h("button", {
      type: "button",
      "data-gaze-ignore": "1",
      style: {
        position: "fixed", left: `${target.x * 100}%`, top: `${target.y * 100}%`,
        transform: "translate(-50%, -50%)", width: "40px", height: "40px", borderRadius: "50%",
        border: "1px dashed rgba(255,255,255,0.45)", background: "rgba(17,24,39,0.35)",
        color: "#fff", cursor: "pointer", zIndex: "70", font: "inherit", fontSize: "11px",
        outline: "none", pointerEvents: "auto", opacity: "0.75",
      },
      text: "◎",
    });
    el.dataset.key = target.key;
    el.title = L("训练靶：看向它并点击，会记成一条标签", "Training target: look at it and click to add a label");
    el.addEventListener("click", (ev) => {
      ev.preventDefault();
      trainFreeTarget(target);
    });
    return el;
  });
  const layer = h("div", {
    "data-gaze-ignore": "1",
    style: { position: "fixed", inset: "0", zIndex: "69", pointerEvents: "none" },
  }, bar, ...targetEls);
  const escHandler = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      stopFreeGazeTrial("escape");
    } else if (ev.key === " ") {
      // 文本框里必须保留空格输入，不能劫持去锚定
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || document.activeElement?.isContentEditable) return;
      // 空格固定用来锚定：即使焦点还停在按钮上，也别让它被空格误触发
      ev.preventDefault();
      anchorFreeGaze();
    } else if (ev.key === "Enter") {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || document.activeElement?.isContentEditable) return;
      if (document.activeElement?.tagName === "BUTTON" && !state.freeGaze?.pending) return;
      ev.preventDefault();
      const pending = state.freeGaze?.pending;
      if (pending) activateFreeTarget(pending, "enter");
      else anchorFreeGaze();
    }
  };
  // 你自己用鼠标点的控件也是一条弱标签：点按钮时视线基本就在按钮上（WebGazer 的核心思路）。
  // 权重 0.6 —— 比“系统确认你在看它”的那种样本可信度低，Huber 会继续压离群。
  const clickHandler = (ev) => {
    const el = ev.target?.closest?.("button, a[href], input, select, textarea, [role=button]");
    if (!el || layer.contains(el)) return;
    const fgNow = state.freeGaze;
    if (!fgNow?.lastFeatures) return;
    const rect = el.getBoundingClientRect();
    if (rect.width < 20 || rect.height < 20) return;
    const cx = (rect.left + rect.width / 2) / Math.max(1, window.innerWidth);
    const cy = (rect.top + rect.height / 2) / Math.max(1, window.innerHeight);
    fgNow.model.observe(fgNow.lastFeatures, { x: cx, y: cy }, { weight: 0.6 });
    updateFreeGazeStat(fgNow);
  };
  document.addEventListener("click", clickHandler, true);
  document.addEventListener("keydown", escHandler);
  document.body.append(layer, dot, ring, dwellBar, cross);
  state.freeGaze = {
    active: true, model, layer, dot, ring, dwellBar, cross, crossLabel, stat, statusLine, targetEls, lastFeatures: null, escHandler, clickHandler,
    hintText: "", hintTone: "ok",
    hits: { total: 0, direct: 0, snap: 0 }, anchored: false, signalSeen: "iris",
    gate, auto, targets: [], lastCollect: 0, pending: null, scan: { active: false },
    picks: { total: 0, top1: 0, risky: 0 },
    filterX, filterY,
    // 启动 3 秒倒计时后自动锚定（用户看着十字即可）；失败（没有人脸帧）则每帧重试直到成功
    autoAnchorAt: performance.now() + 3200,
    anchorBuf: [],
    // 诊断环形缓冲：每 2 帧记 1 条，最多 3000 条（约 3 分钟），"导出诊断"用
    diag: [], diagTick: 0, lastPoint: null,
  };
  updateFreeGazeStat(state.freeGaze);
  renderCalibration();
}

/** 导出诊断：最近几分钟的原始特征 + 几何分解 + 预测 + 准星位置（不含任何画面像素） */
function exportFreeGazeDiagnostics() {
  const fg = state.freeGaze;
  if (!fg?.active) return;
  const payload = {
    schema: "iristalk.free-gaze.diag/1",
    exportedAt: new Date().toISOString(),
    env: viewportMetrics(),
    userAgent: navigator.userAgent,
    inputMode: fg.model.inputMode,
    anchored: fg.anchored,
    anchorOffset: fg.model.anchorOffset,
    anchorGain: fg.model.anchorGain,
    anchorPoints: fg.model.anchorPoints,
    weights: fg.model.weights,
    picks: fg.picks,
    hits: fg.hits,
    frames: fg.diag,
  };
  const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: `iristalk-free-gaze-${Date.now()}.json` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  toast(L(`已导出 ${fg.diag.length} 帧诊断数据。`, `Exported ${fg.diag.length} diagnostic frames.`), { type: "ok" });
}

/** 危险动作只高亮、不自动执行：用户得自己按 Enter 才算确认 */
function isRiskyTarget(target) {
  const text = `${target?.label || ""}`;
  return /停止|结束|断开|退出|删除|清空|重置|卸载|注销|stop|exit|disconnect|delete|reset|remove|quit/i.test(text);
}

/** 注视视口正中的十字 → 一次锚定：几何预测与中心的差记为个体偏置，立刻生效。 */
function anchorFreeGaze({ automatic = false } = {}) {
  const fg = state.freeGaze;
  if (!fg?.active) return;
  // 十字固定在视口正中，所以真值就是 (0.5, 0.5)（视口归一化）
  const target = { x: 0.5, y: 0.5 };
  /*
   * 自动锚定不再用"倒计时结束的那一帧"，而是倒计时期间收集到的帧里最居中的那一帧（medoid）：
   * 用户在最后一瞬眨眼/转头/瞄别处，单帧锚定就会把偏置记歪。medoid 对瞬时抖动鲁棒。
   * 手动（空格）锚定仍然用当前帧——用户是刻意在看着十字按键的。
   */
  let frame = fg.lastFeatures;
  let usedBuffer = false;
  if (automatic) {
    const buf = (fg.anchorBuf || []).filter(Boolean);
    if (buf.length) {
      const pts = buf.map((f) => fg.model.predict(f)).filter(Boolean);
      if (pts.length) {
        // 先按"离中心的距离"排序，取最靠近中心的一半，再在其中找 medoid
        const byDist = pts.map((p, i) => ({ p, i })).sort((a, b) => Math.hypot(a.p.x - 0.5, a.p.y - 0.5) - Math.hypot(b.p.x - 0.5, b.p.y - 0.5));
        const half = byDist.slice(0, Math.max(1, Math.ceil(byDist.length / 2)));
        let best = half[0]; let bestSum = Infinity;
        for (const a of half) {
          const sum = half.reduce((acc, b) => acc + Math.hypot(a.p.x - b.p.x, a.p.y - b.p.y), 0);
          if (sum < bestSum) { bestSum = sum; best = a; }
        }
        frame = buf[best.i];
        usedBuffer = true;
      }
    }
    fg.anchorBuf = [];
  }
  if (!frame) {
    if (!automatic) toast(L("还没拿到人脸帧，稍等一下再锚定。", "No face frame yet; wait a moment, then anchor."), { type: "warn" });
    return;
  }
  if (fg.model.anchor(frame, target)) {
    fg.anchored = true;
    fg.autoAnchorAt = 0;
    fg.cross.style.display = "none";
    // 锚定改变了映射，滤波器从新位置起步，避免上一位置拖尾
    fg.filterX.reset(null);
    fg.filterY.reset(null);
    setFreeHint(fg, "", "ok");
    updateFreeGazeStat(fg);
    const autoMsg = usedBuffer
      ? L("已自动锚定（取倒计时期间最稳定的一帧）。现在看向任意按钮，准星会跟着眼睛走；不准就按空格重新锚定。", "Anchored automatically (from the steadiest frame of the countdown). Look at any button and the cursor follows; press Space to re-anchor if it is off.")
      : L("已自动锚定。现在看向任意按钮，准星会跟着眼睛走；不准就按空格重新锚定。", "Anchored automatically. Look at any button and the cursor follows; press Space to re-anchor if it is off.");
    toast(automatic
      ? autoMsg
      : L("已锚定：个体偏置已扣除，现在可以直接看向按钮了。", "Anchored: your individual offset is compensated; look at a button now."), { type: "ok" });
  } else {
    // anchor() 返回 false = 门控判定头不稳。自动锚定：延长 2 s 倒计时让用户稳下来；手动：提示。
    if (automatic) {
      fg.autoAnchorAt = performance.now() + 2000;
      setFreeHint(fg, L("锚定时头在动 · 请保持头不动，继续注视十字", "Head moved while anchoring · keep still, keep looking at the crosshair"), "warn");
    } else {
      setFreeHint(fg, L("头在动，锚定被拒 · 请保持头不动再按空格", "Head moving, anchor refused · keep still then press Space"), "warn");
    }
  }
}

/** 训练靶：先用“点之前”的预测算命中率，再把这一次当标签喂给模型。 */
function trainFreeTarget(target) {
  const fg = state.freeGaze;
  if (!fg?.active) return;
  if (!fg.lastFeatures) {
    toast(L("还没拿到人脸帧，稍等一下再点。", "No face frame yet; wait a moment and click again."), { type: "warn" });
    return;
  }
  const guess = fg.model.predict(fg.lastFeatures);
  if (guess) {
    fg.hits.total += 1;
    if (Math.hypot(guess.x - target.x, guess.y - target.y) <= FREE_SNAP_RADIUS) fg.hits.direct += 1;
    const snap = snapToTarget(guess, FREE_TARGETS, { radius: FREE_SNAP_RADIUS });
    if (snap?.target.key === target.key) fg.hits.snap += 1;
  }
  fg.model.observe(fg.lastFeatures, { x: target.x, y: target.y });
  updateFreeGazeStat(fg);
}

/**
 * 选中断言：点页面上的真实控件。
 * 统计口径：picks.total = 触发次数；picks.top1 = 触发时系统给的 top1 就是这个控件
 * （这一步等价于“目标级准确率”）；picks.risky = 因为危险而必须手动按 Enter 的次数。
 */
function activateFreeTarget(target, how = "dwell") {
  const fg = state.freeGaze;
  if (!fg?.active || !target?.el) return;
  fg.picks.total += 1;
  if (fg.pending && fg.pending.key === target.key) fg.picks.top1 += 1;
  // 这一次选择本身就是一条标签：用户确认了“我当时在看这个控件”。
  // 手动 Enter 的把握更大，权重给高一点，让模型更快收敛（Huber 会压掉手滑的那几条）。
  // 只有“系统确认你在看它”的那一次才算标签。
  // 扫描模式下用户是按 Enter 追认系统的高亮项，他真正看的是哪里并不确定，
  // 把这种确认当标签会把噪声喂进模型 —— 宁可不学，也不学错。
  if (fg.pendingConfident && fg.lastFeatures && Number.isFinite(target.cx) && Number.isFinite(target.cy)) {
    fg.model.observe(fg.lastFeatures, { x: target.cx, y: target.cy }, { weight: how === "enter" ? 1.5 : 1 });
  }
  fg.gate.reset();
  fg.pending = null;
  fg.ring.style.display = "none";
  fg.dwellBar.style.display = "none";
  fg.lastCollect = 0; // 点完之后界面可能变了，下一帧立刻重收集
  try {
    target.el.click();
  } catch (error) {
    toast(L("这个控件没响应点击，换一个试试。", "That control did not respond to the click."), { type: "warn" });
  }
  if (how === "enter") {
    toast(L(`已按 Enter 选中：${target.label || "控件"}`, `Picked with Enter: ${target.label || "control"}`), { type: "ok" });
  }
  updateFreeGazeStat(fg);
}

/**
 * 免校准状态行：text 为空则隐藏。tone = warn（琥珀底）| ok（绿底）。
 * 头在动、没脸、锚定被拒等即时反馈都走这里，避免依赖会堆叠的 toast。
 */
function setFreeHint(fg, text, tone = "ok") {
  if (!fg?.statusLine) return;
  const el = fg.statusLine;
  fg.hintText = text || "";
  fg.hintTone = tone;
  if (!text) { el.style.display = "none"; return; }
  el.style.display = "block";
  el.textContent = text;
  el.style.background = tone === "warn" ? "rgba(255,184,77,0.18)" : "rgba(126,224,161,0.16)";
  el.style.color = tone === "warn" ? "#ffd58a" : "#9fe8bb";
}

function updateFreeGazeStat(fg) {
  if (!fg?.active) return;
  const residual = fg.model.residual();
  const signal = fg.model.eyeSignalSource;
  const signalNote = signal === "look"
    ? L("眼向：预训练兜底", "gaze: blendshape fallback")
    : signal === "none"
      ? L("眼向：仅头部", "gaze: head only")
      : L("眼向：虹膜", "gaze: iris");
  // 锚定状态永远显示：之前只在锚定之后才显示，用户不知道自己还停在冷启动上
  const parts = [fg.anchored ? L("已锚定", "anchored") : L("⚠ 未锚定 — 注视蓝色十字，按空格锚定", "⚠ not anchored — look at the blue crosshair and press Space")];
  parts.push(L(`候选 ${fg.targets.length} 个`, `${fg.targets.length} targets`));
  if (fg.model.ready && residual !== null) parts.push(L(`修正 ${fg.model.samples} 次 · 残差 ${(residual * 100).toFixed(1)}%`, `${fg.model.samples} labels · residual ${(residual * 100).toFixed(1)}%`));
  else parts.push(L("物理几何（未学习）", "geometry only"));
  // 多点锚定解出的每轴增益：≠1 说明系统已学到"这个人头转多远、准星走多远"
  const g = fg.model.anchorGain;
  if (fg.anchored && g && (Math.abs(g.x - 1) > 0.02 || Math.abs(g.y - 1) > 0.02)) {
    parts.push(L(`增益 横 ${g.x.toFixed(2)} / 纵 ${g.y.toFixed(2)}`, `gain x ${g.x.toFixed(2)} / y ${g.y.toFixed(2)}`));
  }
  if (fg.posterior !== undefined && fg.posterior !== null) {
    parts.push(fg.pendingConfident
      ? L(`已锁定（相似度 ${(fg.posterior * 100).toFixed(0)}%）`, `locked (${(fg.posterior * 100).toFixed(0)}%)`)
      : L(`待确认（相似度 ${(fg.posterior * 100).toFixed(0)}%，需 Enter）`, `unconfirmed (${(fg.posterior * 100).toFixed(0)}%, press Enter)`));
  }
  if (fg.scan?.active && fg.scanNote) parts.push(L(`扫描中 ${fg.scanNote}（按 Enter 确认）`, `scanning ${fg.scanNote} (Enter to pick)`));
  if (fg.picks.total) parts.push(L(`选中 ${fg.picks.total} 次（首选命中 ${fg.picks.top1}）`, `picked ${fg.picks.total} (top1 ${fg.picks.top1})`));
  parts.push(signalNote);
  fg.stat.textContent = parts.join(" · ");
  fg.stat.style.color = fg.anchored ? "" : "#ffd27f";
}

/** 把一个目标画成焦点框：绿=够确定、橙=危险动作、蓝虚线=扫描候选中 */
function paintFreeRing(fg, target, { tone = "ok", dashed = false } = {}) {
  if (!target?.rect) {
    fg.ring.style.display = "none";
    return;
  }
  const rect = target.rect;
  fg.ring.style.display = "block";
  fg.ring.style.left = `${rect.left - 5}px`;
  fg.ring.style.top = `${rect.top - 5}px`;
  fg.ring.style.width = `${rect.width + 10}px`;
  fg.ring.style.height = `${rect.height + 10}px`;
  fg.ring.style.borderColor = tone === "risk" ? "#ffb84d" : tone === "scan" ? "#7fb6ff" : "#7ee0a1";
  fg.ring.style.borderStyle = dashed ? "dashed" : "solid";
}

function updateFreeGaze(features) {
  const fg = state.freeGaze;
  if (!fg?.active) return;
  fg.lastFeatures = features;
  const now = performance.now();
  // 锚定十字：未锚定时显示 + 倒计时；到点自动锚定（用户一直看着十字即可）
  if (!fg.anchored) {
    fg.cross.style.display = "block";
    const left = Math.max(0, Math.ceil((fg.autoAnchorAt - now) / 1000));
    fg.crossLabel.textContent = left > 0
      ? L(`请注视这个十字 · ${left}`, `Look at this crosshair · ${left}`)
      : L("请注视这个十字 · 正在锚定…", "Look at this crosshair · anchoring…");
    // 收集倒计时期间的帧（最近 1.2 s，最多 40 帧），自动锚定时取其中最居中稳定的 medoid
    fg.anchorBuf = fg.anchorBuf || [];
    if (features && now >= fg.autoAnchorAt - 1200) {
      fg.anchorBuf.push(features);
      if (fg.anchorBuf.length > 40) fg.anchorBuf.shift();
    }
    if (now >= fg.autoAnchorAt) anchorFreeGaze({ automatic: true });
  }
  const p = fg.model.predict(features);
  // 眼向信号可能在虹膜丢失时切到 blendshape，切换时刷新一次面板
  const source = fg.model.eyeSignalSource;
  if (source !== fg.signalSeen) {
    fg.signalSeen = source;
    // 信号源切换时口径会变，清掉旧滤波器状态避免跳变
    fg.filterX.reset(null);
    fg.filterY.reset(null);
    updateFreeGazeStat(fg);
  }
  if (!p) {
    const open = Number(features?.openness);
    const blink = features?.openness !== null && features?.openness !== undefined && Number.isFinite(open) && open < 0.2;
    // 头不稳：几何模型在这几帧不可信，准星冻结在原处（不隐藏、不清状态），并提示用户。
    // 和"丢脸"区分开：丢脸才隐藏准星并清滤波器。
    if (!blink && fg.model.headStable === false) {
      fg.scan.active = false;
      fg.ring.style.display = "none";
      fg.dwellBar.style.display = "none";
      fg.gate.update(null);
      fg.pending = null;
      if (fg.lastPoint) {
        fg.dot.style.display = "block";
        fg.dot.style.left = `${(fg.lastPoint.x * 100).toFixed(2)}%`;
        fg.dot.style.top = `${(fg.lastPoint.y * 100).toFixed(2)}%`;
        fg.dot.dataset.source = "frozen";
      }
      setFreeHint(fg, L("头部在动 · 请保持头不动，只用眼睛看", "Head moving · keep still, use your eyes only"), "warn");
      return;
    }
    fg.pending = null;
    fg.scan.active = false;
    fg.ring.style.display = "none";
    fg.dwellBar.style.display = "none";
    fg.gate.update(null);
    if (blink) return; // 眨眼：准星停在原处不动，别闪没
    // 真的丢帧（没有脸 / 两路眼向都没有）：隐藏准星，恢复时从新位置起步
    fg.dot.style.display = "none";
    fg.lastPoint = null;
    fg.filterX.reset(null);
    fg.filterY.reset(null);
    setFreeHint(fg, L("没检测到脸 · 请正对摄像头", "No face · face the camera"), "warn");
    return;
  }
  // 预测正常：清掉"头在动 / 没脸"提示
  if (fg.hintTone === "warn") setFreeHint(fg, "", "ok");
  // 先滤波再画点与判定：平滑掉逐帧抖动，稳定停留门控也不会被晃动打断
  const point = {
    x: clamp01(fg.filterX.filter(p.x, now)),
    y: clamp01(fg.filterY.filter(p.y, now)),
    source: p.source,
  };
  fg.lastPoint = point;
  // 诊断缓冲：每 2 帧记 1 条（原始特征 + 几何分解 + 预测），供"导出诊断"离线分析
  fg.diagTick = (fg.diagTick + 1) % 2;
  if (fg.diagTick === 0 && fg.diag.length < 3000) {
    fg.diag.push({ t: Math.round(now), f: features, p, point, d: fg.model.debug(features) });
  }
  fg.dot.style.display = "block";
  fg.dot.style.left = `${(point.x * 100).toFixed(2)}%`;
  fg.dot.style.top = `${(point.y * 100).toFixed(2)}%`;
  fg.dot.dataset.source = point.source || "";
  fg.dot.title = point.source === "geometry" ? L("几何预热", "geometry warm-up") : L("自校准预测", "self-calibrated guess");
  // 目标集每 260 ms 重收集一次：滚动、切页、弹层都会改布局
  if (now - fg.lastCollect > 260) {
    fg.lastCollect = now;
    fg.targets = collectTargets(document, { exclude: [fg.layer] });
  }
  const sigma = sigmaForResidual(fg.model.residual());
  const verdict = decide(point, fg.targets, { sigma });
  fg.posterior = verdict.strength;
  fg.pendingConfident = verdict.confident;

  if (verdict.confident) {
    // 够确定：正常路径，绿/橙框 + 停留进度
    fg.scan.active = false;
    fg.pending = verdict.target;
    paintFreeRing(fg, verdict.target, { tone: isRiskyTarget(verdict.target) ? "risk" : "ok" });
    const step = fg.gate.update(verdict.target, now);
    if (step.state === "dwelling") {
      const rect = step.target.rect;
      fg.dwellBar.style.display = "block";
      fg.dwellBar.style.background = isRiskyTarget(step.target) ? "#ffb84d" : "#7ee0a1";
      fg.dwellBar.style.left = `${rect.left}px`;
      fg.dwellBar.style.top = `${rect.top + rect.height + 4}px`;
      fg.dwellBar.style.width = `${rect.width * step.progress}px`;
    } else {
      fg.dwellBar.style.display = "none";
    }
    if (step.state === "selected") {
      const target = step.target;
      if (isRiskyTarget(target)) {
        // 危险按钮永远不自动点：只提示，等用户自己按 Enter
        fg.picks.risky += 1;
        toast(L(`「${target.label || "控件"}」不会自动点，按 Enter 才生效。`, `"${target.label || "control"}" will not fire automatically; press Enter to confirm.`), { type: "warn" });
        fg.gate.reset();
      } else if (fg.auto.on) {
        activateFreeTarget(target, "dwell");
      }
    }
    return;
  }

  // 不够确定：不硬猜。把“附近真的有可能”的候选轮流高亮（扫描式选择），
  // 用户看到想要的那个按 Enter —— 这正是 switch-access 的老办法，精度不足时最好用。
  const nearby = (verdict.ranked || []).filter((row) => row.distance <= row.target.radius + 0.06);
  const nearbyList = nearby.slice(0, 3).map((row) => row.target);
  fg.gate.update(null);
  fg.dwellBar.style.display = "none";
  if (!nearbyList.length) {
    fg.scan.active = false;
    fg.pending = null;
    fg.ring.style.display = "none";
    return;
  }
  const scanKeys = nearbyList.map((t) => t.key).join("|");
  if (!fg.scan.active || fg.scan.keys !== scanKeys) {
    fg.scan = { active: true, keys: scanKeys, list: nearbyList, index: 0, nextAt: now + 900 };
  } else {
    fg.scan.list = nearbyList;
    if (fg.scan.index >= nearbyList.length) fg.scan.index = 0;
    if (now >= fg.scan.nextAt) {
      fg.scan.index = (fg.scan.index + 1) % nearbyList.length;
      fg.scan.nextAt = now + 1100;
    }
  }
  const current = fg.scan.list[fg.scan.index];
  fg.pending = current;
  paintFreeRing(fg, current, { tone: isRiskyTarget(current) ? "risk" : "scan", dashed: true });
  fg.scanNote = `${fg.scan.index + 1}/${fg.scan.list.length}`;
  updateFreeGazeStat(fg);
}

function stopFreeGazeTrial(reason = "user") {
  const fg = state.freeGaze;
  if (!fg?.active) return;
  fg.active = false;
  document.removeEventListener("keydown", fg.escHandler);
  document.removeEventListener("click", fg.clickHandler, true);
  fg.layer.remove();
  fg.dot.remove();
  fg.ring.remove();
  fg.dwellBar.remove();
  fg.cross.remove();
  state.freeGaze = null;
  renderCalibration();
  if (reason === "user") {
    const { hits, picks } = fg;
    const bits = [];
    if (picks.total) bits.push(L(`页内选中 ${picks.total} 次，首选命中 ${picks.top1} 次`, `${picks.total} picks, ${picks.top1} top-1`));
    if (hits.total) bits.push(L(`训练靶 ${hits.total} 次（直采 ${hits.direct} / 磁吸 ${hits.snap}）`, `${hits.total} training clicks (raw ${hits.direct} / snapped ${hits.snap})`));
    toast(L(
      `试用结束${bits.length ? "：" + bits.join("，") : ""}。没有保存任何校准，也不会影响已保存的模型。`,
      `Trial ended${bits.length ? ": " + bits.join("; ") : ""}. Nothing was saved; your calibration is untouched.`
    ), { type: "info" });
  }
}

function beginCalibrationCapture() {
  const cal = state.calib;
  if (!cal?.active || cal.index >= 0) return;
  cal.layer.classList.add("is-capturing");
  cal.hint.hidden = false;
  goToPoint(0);
}

function goToPoint(index) {
  const cal = state.calib;
  if (!cal?.active) return;
  if (index >= cal.targets.length) {
    finishCalibration();
    return;
  }
  cal.index = index;
  cal.progress = 0;
  cal.capturePending = false;
  cal.retryPending = false;
  cal.lastFrameAt = performance.now();
  const [x, y] = cal.targets[index];
  const screenPt = cal.screenTargets?.[index] || { x, y };
  const target = { x: screenPt.x, y: screenPt.y };
  cal.sampling = cal.sampler.startTarget(target, cal.lastFrameAt);
  cal.target = target;
  cal.progressText.textContent = `${index + 1} / ${cal.targets.length}`;
  cal.hintCount.textContent = `${index + 1} / ${cal.targets.length}`;
  [...cal.progressDots.children].forEach((dot, i) => {
    dot.className = i < index ? "done" : i === index ? "now" : "";
  });
  if (cal.dot) cal.dot.remove();
  const holdRing = h("span", { class: "hold-ring", style: { "--hold": "0" } });
  const dot = h("button", {
    type: "button",
    class: "calib-dot",
    style: { left: `${x * 100}%`, top: `${y * 100}%` },
    "aria-label": L(`第 ${index + 1} 个校准点，按空格采集`, `Calibration point ${index + 1}; press Space to capture`),
    onclick: () => capturePoint(true),
  }, holdRing);
  cal.dot = dot;
  cal.holdRing = holdRing;
  cal.stage.appendChild(dot);
  cal.hintMsg.textContent = L("请自然注视圆点，保持不动…", "Look at the dot and hold still…");
  setTimeout(() => { if (cal.active && cal.dot === dot) dot.focus({ preventScroll: true }); }, 420);
}

/**
 * Entering fullscreen, changing zoom and resizing a window each fire resize
 * several times, and the layout settles a frame or two later. Sampling the
 * calibration envelope in that window captured a stale viewport and aborted
 * every single first attempt ("the display changed, calibrate again"). So the
 * envelope is now latched on the first stable frame instead.
 */
function settleCaptureLayout(ms = 140) {
  return new Promise((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, ms)));
  });
}

const CONTEXT_REASON_ZH = {
  space: "校准空间", "input-mode": "输入方式", viewport: "显示尺寸", dpr: "系统缩放",
  screen: "显示器", "missing-context": "校准记录", "invalid-context": "校准记录",
  "camera-binding": "摄像头绑定", "camera-identity": "摄像头", "camera-lifecycle": "摄像头连接",
  "camera-device": "摄像头设备", "camera-track": "摄像头画面", "camera-session": "摄像头会话",
};
const CONTEXT_REASON_EN = {
  space: "calibration space", "input-mode": "input mode", viewport: "display size", dpr: "display scaling",
  screen: "monitor", "missing-context": "calibration record", "invalid-context": "calibration record",
  "camera-binding": "camera binding", "camera-identity": "camera", "camera-lifecycle": "camera link",
  "camera-device": "camera device", "camera-track": "camera feed", "camera-session": "camera session",
};

function calibrationMismatchLabel(cal, lang) {
  try {
    const { reasons } = validateCalibrationContext(
      { context: cal.context },
      calibrationContext(cal.space, cal.stage.getBoundingClientRect())
    );
    const table = lang === "en" ? CONTEXT_REASON_EN : CONTEXT_REASON_ZH;
    return reasons.map((reason) => table[reason]).filter(Boolean).slice(0, 2).join(lang === "en" ? ", " : "、");
  } catch {
    return "";
  }
}

function calibrationContextStillValid(cal) {
  if (!cal.context) return true; // 尚未锁定基线时不做判定
  try {
    return isCalibrationCompatible({ context: cal.context }, calibrationContext(cal.space, cal.stage.getBoundingClientRect()));
  } catch {
    return false;
  }
}

function invalidateCalibrationContext(cal) {
  if (state.calib !== cal || !cal.active) return;
  const zh = calibrationMismatchLabel(cal, "zh");
  const en = calibrationMismatchLabel(cal, "en");
  cancelCalibration("context-change", { quiet: true });
  state.precision = null;
  toast(L(
    `校准环境发生变化${zh ? `（${zh}）` : ""}，已中止；请重新校准。`,
    `The calibration environment changed${en ? ` (${en})` : ""}, so calibration stopped. Calibrate again.`
  ), { type: "danger" });
}

function calibrationTick() {
  const cal = state.calib;
  if (!cal?.active) return;
  const now = performance.now();
  // 布局还在过渡（全屏/缩放/拖窗口），既不采样也不判定
  if (cal.unstableUntil && now < cal.unstableUntil) return;
  if (!cal.context) {
    cal.context = calibrationContext(cal.space, cal.stage.getBoundingClientRect());
    cal.unstableUntil = now + 320;
    return;
  }
  if (!calibrationContextStillValid(cal)) {
    invalidateCalibrationContext(cal);
    return;
  }
  if (cal.capturePending || cal.index < 0 || cal.retryPending) return;
  if (now - cal.lastFrameAt <= 600) return;
  applyCalibrationSampling(cal, cal.sampler.push(null, now));
}

function applyCalibrationSampling(cal, snapshot) {
  if (state.calib !== cal || !cal.active) return;
  cal.sampling = snapshot;
  cal.progress = snapshot.progress;
  cal.holdRing.style.setProperty("--hold", String(snapshot.progress));
  if (snapshot.status === "acquired") {
    capturePoint();
    return;
  }
  if (snapshot.status === "failed") {
    if (snapshot.canRetry && !cal.retryPending) {
      cal.retryPending = true;
      cal.hintMsg.textContent = L("信号不稳定，正在自动重试当前点…", "The signal is unstable; retrying this point…");
      setTimeout(() => {
        if (state.calib !== cal || !cal.active) return;
        if (!calibrationContextStillValid(cal)) {
          invalidateCalibrationContext(cal);
          return;
        }
        cal.retryPending = false;
        applyCalibrationSampling(cal, cal.sampler.retry(performance.now()));
      }, 350);
    } else {
      cancelCalibration("sampling-failed", { quiet: true });
      toast(L("当前点无法稳定采样。请改善面部光线、保持摄像头可见后重试。", "This point could not be sampled steadily. Improve lighting and camera visibility, then try again."), { type: "danger", duration: 6000 });
    }
    return;
  }
  if (snapshot.dropouts) {
    cal.hintMsg.textContent = L("未检测到稳定人脸，请回到画面中央。", "No stable face detected; return to the center of the frame.");
  } else if (snapshot.driftRejected) {
    cal.hintMsg.textContent = L("检测到漂移，请保持头部和视线稳定。", "Drift detected; keep your head and gaze steady.");
  } else {
    cal.hintMsg.textContent = L(`保持不动 · 稳定采样 ${snapshot.bursts.length} / 3`, `Hold still · stable burst ${snapshot.bursts.length} / 3`);
  }
}

function updateCalibration(features, now) {
  const cal = state.calib;
  if (!cal?.active || cal.index < 0 || cal.capturePending) return;
  cal.lastFrameAt = now;
  applyCalibrationSampling(cal, cal.sampler.push(features, now));
}

function capturePoint() {
  const cal = state.calib;
  if (!cal?.active || cal.capturePending || cal.index < 0) return;
  if (cal.sampling?.status !== "acquired") {
    cal.hintMsg.textContent = L("需要三次分离的稳定采样，请再注视一会儿。", "Three separate stable bursts are required; keep looking a little longer.");
    return;
  }
  if (!calibrationContextStillValid(cal)) {
    invalidateCalibrationContext(cal);
    return;
  }
  cal.capturePending = true;
  const screenPt = cal.screenTargets?.[cal.index] || { x: cal.targets[cal.index][0], y: cal.targets[cal.index][1] };
  const { x, y } = screenPt;
  for (const burst of cal.sampling.bursts) {
    cal.samples.push({ x, y, features: burst.features, at: burst.at });
  }
  cal.holdRing.style.setProperty("--hold", "1");
  cal.hintMsg.textContent = L("已采集。", "Captured.");
  cal.dot?.classList.add("is-done");
  setTimeout(() => {
    if (state.calib !== cal) return;
    goToPoint(cal.index + 1);
  }, prefersReducedMotion() ? 80 : 240);
}

function finishCalibration() {
  const cal = state.calib;
  if (!cal) return;
  const samples = cal.samples.slice();
  const space = cal.space;
  const context = cal.context || calibrationContext(space, cal.stage.getBoundingClientRect());
  if (!cal.context) cal.context = context;
  const precise = cal.precise;
  if (!isCalibrationCompatible({ context }, calibrationContext(space, cal.stage.getBoundingClientRect()))) {
    const zh = calibrationMismatchLabel(cal, "zh");
    const en = calibrationMismatchLabel(cal, "en");
    endCalibrationUI();
    toast(L(
      `校准期间环境发生变化${zh ? `（${zh}）` : ""}，请重新校准。`,
      `The environment changed during calibration${en ? ` (${en})` : ""}; calibrate again.`
    ), { type: "danger" });
    return;
  }
  if (samples.length < 5) {
    endCalibrationUI();
    toast(L("校准样本不足，请重新校准。", "Not enough calibration samples; try again."), { type: "danger" });
    return;
  }
  const viewport = space === "screen"
    ? { width: window.screen.width, height: window.screen.height }
    : { width: window.innerWidth, height: window.innerHeight };
  try {
    const { model, error, grade } = fitAndGrade(samples, {
      inputMode: state.inputMode,
      // Projective (homography) fitting is only defined for pupil features;
      // head/hybrid need the affine basis. Omitting this used to throw
      // "projective mapping only supports pupil input" after every head run.
      // In-window capture covers only part of the display, and a homography
      // extrapolated onto the rest of the screen bends badly, so a small window
      // falls back to the affine basis (linear extrapolation is tamer).
      mapping: state.inputMode === "pupil" && !(cal.windowed && cal.coverage < 0.6)
        ? "projective"
        : "affine",
      precise,
      viewport,
      space,
      context,
    });
    saveCalibrationModel(space, model, { error, grade, context });
    endCalibrationUI({ preserveFullscreen: true });
    state.precision = null;
    toast(L("校准已保存，正在进行独立点位精度测试。", "Calibration saved. Checking precision at separate holdout points."), { type: "ok" });
    startPrecisionTest({ autoStart: true });
  } catch (err) {
    endCalibrationUI();
    toast(calibrationCopy(err), { type: "danger", duration: 6000 });
  }
  renderAll();
}

function endCalibrationUI({ preserveFullscreen = false } = {}) {
  const cal = state.calib;
  if (!cal) return;
  cal.active = false;
  state.calib = null;
  clearInterval(cal.ticker);
  window.removeEventListener("resize", cal.resizeHandler);
  window.screen.orientation?.removeEventListener("change", cal.orientationHandler);
  document.removeEventListener("keydown", cal.keyHandler);
  document.removeEventListener("fullscreenchange", cal.fullHandler);
  cal.layer.remove();
  if (!preserveFullscreen && document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
  renderSteps();
  renderCalibration();
  renderControl();
}

function cancelCalibration(reason, { quiet = false } = {}) {
  if (captureStart?.kind === "calibration") captureStart.cancelled = true;
  const cal = state.calib;
  if (!cal) return;
  endCalibrationUI();
  if (!quiet) {
    toast(reason === "escape" ? L("已取消校准。", "Calibration cancelled.") : L("校准已中止。", "Calibration stopped."), { type: "warn" });
  }
  renderAll();
}

/* ------------------------------------------------------------------ */
/* Precision test                                                     */
/* ------------------------------------------------------------------ */

const PRECISION_TARGETS = DEFAULT_PRECISION_TARGETS;

async function startPrecisionTest({ autoStart = false } = {}) {
  if (state.calib || state.precisionTest || captureStart || controlStart || !mounted || document.hidden) return;
  if (!state.camera) {
    toast(L("请先启动摄像头。", "Start the camera first."), { type: "warn" });
    return;
  }
  if (state.control) {
    stopControl({ reason: "precision-test", quiet: true });
  }
  const model = currentModel();
  if (!modelMatches(model)) {
    toast(L("当前输入方式与校准模型不一致，请重新校准。", "The input mode does not match the calibration model; recalibrate."), { type: "warn" });
    return;
  }
  const space = spaceForMode();
  try {
    await prepareCapture("precision", space);
  } catch {
    toast(L("无法开始精度测试：页面状态或摄像头已经变化，请重试。", "The precision test could not start: the page state or camera changed. Try again."), { type: "danger" });
    return;
  }
  // 同样是“没全屏也能测”：窗口内点亮目标，判定仍然用换算后的整屏坐标
  const windowed = space === "screen" && !document.fullscreenElement;
  const box = windowed ? viewportMetrics() : null;
  if (windowed && !box) {
    toast(L("无法确定窗口在屏幕上的位置，暂时不能做整屏精度测试。", "Cannot locate the window on screen, so full-screen precision cannot be tested."), { type: "danger" });
    return;
  }
  const stage = h("div", { class: "precision-stage" });
  const hintMsg = h("span", { text: L("看住绿色圆环，不要移动头部。", "Hold the green target; keep your head still.") });
  const hintCount = h("b", { class: "calib-count", text: `1 / ${PRECISION_POINTS}` });
  const hint = h("div", { class: "calib-tip", hidden: true }, hintCount, hintMsg);
  stage.appendChild(hint);
  const progressText = h("span", { text: `0 / ${PRECISION_POINTS}` });
  const layer = h("div", {
    class: "precision-layer",
    role: "dialog",
    "aria-modal": "true",
    "aria-label": L("精度测试", "Precision test"),
  },
    h("div", { class: "calib-top" },
      h("div", {},
        h("h2", { text: L("精度测试 · 不点击", "Precision test · no clicks") }),
        h("p", { text: L("依次注视 5 个目标。页面只记录误差，不会移动系统光标，也不会点击。Esc 取消。", "Look at five targets in turn. The page records error only; it does not move the system cursor or click. Escape cancels.") })
      ),
      h("div", { class: "calib-progress" }, progressText)
    ),
    stage,
    h("div", { class: "calib-bottom" },
      h("div", { class: "calib-hint", text: L("测试完成前，点击始终关闭。", "Clicks stay off until the test finishes.") }),
      h("div", { class: "calib-actions" },
        button(L("取消", "Cancel"), { iconName: "x", onClick: () => cancelPrecision("user") }),
        button(L("开始测试", "Start test"), { iconName: "play", variant: "btn btn-primary", onClick: () => beginPrecisionTest() })
      )
    )
  );
  document.body.appendChild(layer);
  const context = calibrationContext(space, stage.getBoundingClientRect());
  if (!isCalibrationCompatible(model, context)) {
    layer.remove();
    toast(L("校准区域与当前显示不一致，请重新校准。", "The calibration area no longer matches the display; recalibrate."), { type: "danger" });
    renderAll();
    return;
  }
  const pipeline = new GazePipeline(model, {
    ...getSettings(),
    clickEnabled: false,
    autoRearm: false,
    safeMargin: 0,
  });
  state.precisionTest = {
    active: true,
    space,
    windowed,
    windowBox: box,
    context,
    model,
    pipeline,
    layer,
    stage,
    hint,
    hintMsg,
    hintCount,
    progressText,
    index: -1,
    target: null,
    screenTarget: null,
    targetEl: null,
    gazeEl: null,
    lineEl: null,
    settleUntil: 0,
    errors: [],
    targetErrors: [],
    frames: [],
    transitionPending: false,
    samples: 0,
    keyHandler: null,
    fullHandler: null,
    lastAt: 0,
    deadline: 0,
    lastFrameAt: performance.now(),
    ticker: 0,
    resizeHandler: null,
    orientationHandler: null,
  };
  const test = state.precisionTest;
  test.keyHandler = (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      cancelPrecision("escape");
    } else if (ev.key === " " || ev.key === "Enter") {
      if (document.activeElement?.tagName === "BUTTON") return; // native activation
      ev.preventDefault();
      if (test.index < 0) beginPrecisionTest();
    }
  };
  test.fullHandler = () => {
    if (test.windowed) return; // 窗口模式本来就不在全屏里
    if (test.active && space === "screen" && !document.fullscreenElement) cancelPrecision("fullscreen-exit", { quiet: true });
  };
  test.resizeHandler = () => invalidatePrecisionContext(test);
  test.orientationHandler = () => invalidatePrecisionContext(test);
  document.addEventListener("keydown", test.keyHandler);
  document.addEventListener("fullscreenchange", test.fullHandler);
  window.addEventListener("resize", test.resizeHandler);
  window.screen.orientation?.addEventListener("change", test.orientationHandler);
  renderSteps();
  renderCalibration();
  renderControl();
  if (autoStart) beginPrecisionTest();
}

function precisionContextStillValid(test) {
  try {
    return isCalibrationCompatible({ context: test.context }, calibrationContext(test.space, test.stage.getBoundingClientRect()));
  } catch {
    return false;
  }
}

function invalidatePrecisionContext(test) {
  if (state.precisionTest !== test || !test.active) return;
  cancelPrecision("context-change", { quiet: true });
  state.precision = null;
  toast(L("精度测试期间显示、输入方式或摄像头环境发生变化，请重新测试。", "The display, input mode, or camera changed during the precision test; test again."), { type: "danger" });
}

function precisionTick() {
  const test = state.precisionTest;
  if (!test?.active) return;
  if (!precisionContextStillValid(test)) {
    invalidatePrecisionContext(test);
    return;
  }
  const now = performance.now();
  if (test.deadline && now >= test.deadline) {
    finishPrecisionTest();
    return;
  }
  if (test.index < 0 || test.transitionPending) return;
  if (now - test.lastFrameAt > 600) updatePrecision(null, now);
}

function beginPrecisionTest() {
  const test = state.precisionTest;
  if (!test?.active || test.index >= 0) return;
  test.layer.classList.add("is-capturing");
  test.hint.hidden = false;
  test.deadline = performance.now() + PRECISION_TIMEOUT_MS;
  test.lastFrameAt = performance.now();
  test.ticker = setInterval(precisionTick, 100);
  goToPrecisionTarget(0);
}

function precisionViewport(test) {
  const rect = test.stage.getBoundingClientRect();
  return { width: rect.width || window.innerWidth, height: rect.height || window.innerHeight, rect };
}

function goToPrecisionTarget(index) {
  const test = state.precisionTest;
  if (!test?.active) return;
  if (index >= PRECISION_POINTS) {
    finishPrecisionTest();
    return;
  }
  test.index = index;
  test.transitionPending = false;
  test.samples = 0;
  test.errors = [];
  test.settleUntil = performance.now() + 750;
  test.lastAt = 0;
  test.lastFrameAt = performance.now();
  test.targetEl?.remove();
  test.gazeEl?.remove();
  test.lineEl?.remove();
  const { x, y } = PRECISION_TARGETS[index];
  test.target = { x, y };
  test.screenTarget = test.windowed
    ? (() => { const p = viewportPointToScreen(x, y); return p ? { x: p.x, y: p.y } : { x, y }; })()
    : { x, y };
  test.targetEl = h("div", { class: "precision-target", style: { left: `${x * 100}%`, top: `${y * 100}%` } });
  test.gazeEl = h("div", { class: "precision-gaze", hidden: true });
  test.lineEl = h("div", { class: "precision-line", hidden: true });
  test.stage.append(test.targetEl, test.lineEl, test.gazeEl);
  test.progressText.textContent = `${index + 1} / ${PRECISION_POINTS} · 0 / ${PRECISION_SAMPLES}`;
  test.hintCount.textContent = `${index + 1} / ${PRECISION_POINTS}`;
  test.hintMsg.textContent = L("看住绿色圆环…", "Hold the green target…");
}

function updatePrecision(features, now) {
  const test = state.precisionTest;
  if (!test?.active || test.index < 0 || test.transitionPending) return;
  if (test.deadline && now >= test.deadline) {
    finishPrecisionTest();
    return;
  }
  test.lastFrameAt = now;
  const viewport = precisionViewport(test);
  test.pipeline.setOptions({ dwellMs: getSettings().dwellMs });
  const out = test.pipeline.process(features, now, {
    fps: state.fps,
    targetKey: "precision",
    dwellRadius: 0.03,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  });
  const rect = viewport.rect;
  if (test.gazeEl && out && Number.isFinite(out.x)) {
    test.gazeEl.hidden = false;
    test.gazeEl.style.left = `${clamp(out.x, 0, 1) * rect.width}px`;
    test.gazeEl.style.top = `${clamp(out.y, 0, 1) * rect.height}px`;
  }
  if (test.lineEl && out && Number.isFinite(out.x)) {
    const tx = test.target.x * rect.width;
    const ty = test.target.y * rect.height;
    const gx = clamp(out.x, 0, 1) * rect.width;
    const gy = clamp(out.y, 0, 1) * rect.height;
    const len = Math.hypot(gx - tx, gy - ty);
    const angle = Math.atan2(gy - ty, gx - tx);
    test.lineEl.hidden = false;
    test.lineEl.style.left = `${tx}px`;
    test.lineEl.style.top = `${ty}px`;
    test.lineEl.style.width = `${len}px`;
    test.lineEl.style.transform = `rotate(${angle}rad)`;
  }
  const dt = test.lastAt ? Math.min(120, now - test.lastAt) : 16;
  test.lastAt = now;
  const judge = test.screenTarget || test.target;
  if (!features || now < test.settleUntil) {
    if (!features && now >= test.settleUntil) {
      test.frames.push({
        x: null,
        y: null,
        target: { x: judge.x, y: judge.y },
        frozen: true,
        settling: false,
        reason: "no-face",
      });
    }
    test.hintMsg.textContent = features ? L("稳定一下视线…", "Let the gaze settle…") : L("未检测到人脸。", "Face not detected.");
    return;
  }
  // `settling` here means the on-screen cursor is still ramping toward the
  // target (the slew limiter), not that the gaze is unstable. Precision
  // measures mapping error, so a stable raw prediction must still be sampled
  // even while the cursor ramps; otherwise every target hold silently loses
  // its first frames and far targets can never collect enough samples.
  const slewLimited = !!out?.settling && Number.isFinite(out?.rawX) && Number.isFinite(out?.rawY);
  if (out?.settling && !slewLimited) {
    test.hintMsg.textContent = L("稳定一下视线…", "Let your gaze settle…");
    return;
  }
  const sx = slewLimited ? out.rawX : out?.x;
  const sy = slewLimited ? out.rawY : out?.y;
  test.frames.push({
    x: sx,
    y: sy,
    rawX: out?.rawX,
    rawY: out?.rawY,
    target: { x: judge.x, y: judge.y },
    frozen: !!out?.frozen,
    settling: !!out?.settling && !slewLimited,
    reason: out?.reason || (features ? "invalid-output" : "no-face"),
  });
  if (!out || out.frozen || out.reason === "outlier" || out.reason === "jump") {
    test.hintMsg.textContent = L("信号被安全闸挡住，请保持注视。", "A safety gate rejected the frame; keep looking at the target.");
    return;
  }
  const dx = (sx - judge.x) * viewport.width;
  const dy = (sy - judge.y) * viewport.height;
  test.errors.push(Math.hypot(dx, dy));
  test.samples += 1;
  test.progressText.textContent = `${test.index + 1} / ${PRECISION_POINTS} · ${test.samples} / ${PRECISION_SAMPLES}`;
  test.hintMsg.textContent = L("正在采样，保持不动…", "Sampling; keep still…");
  if (test.samples >= PRECISION_SAMPLES) {
    const mean = test.errors.reduce((a, b) => a + b, 0) / test.errors.length;
    test.targetErrors.push(mean);
    test.transitionPending = true;
    const nextIndex = test.index + 1;
    setTimeout(() => {
      if (state.precisionTest !== test) return;
      goToPrecisionTarget(nextIndex);
    }, prefersReducedMotion() ? 80 : 320);
  }
}

function finishPrecisionTest() {
  const test = state.precisionTest;
  if (!test) return;
  if (!precisionContextStillValid(test)) {
    invalidatePrecisionContext(test);
    return;
  }
  const frames = test.frames.slice();
  const model = test.model;
  const space = test.space;
  const context = test.context;
  const viewport = precisionViewport(test);
  endPrecisionUI();
  const result = gradePrecisionFrames(model, frames, { viewport, context });
  const { grade, mean, p90, passed, rejected } = result;
  state.precision = {
    at: Date.now(),
    key: `${space}:${model.createdAt}`,
    space,
    context,
    cameraSession: state.cameraSession,
    deviceId: getSettings().deviceId || "",
    ...result,
  };
  modal({
    title: L("精度测试结果", "Precision test result"),
    body: h("div", { class: "stack", style: { "--stack-gap": "12px" } },
      h("div", { class: "grade-box" },
        h("div", { class: `grade-score ${grade.tone === "ok" ? "ok" : grade.tone === "warn" ? "warn" : "bad"}`, text: formatSigned(pxLabel(mean, space)) }),
        h("div", { class: "grade-copy" },
          h("strong", { text: L(`实际测试：${grade.label}`, `Measured: ${grade.enLabel}`) }),
          h("p", { text: L(`平均 ${Math.round(pxLabel(mean, space))} px，P90 ${Math.round(pxLabel(p90, space))} px。测试不代表所有姿势与距离。`, `Mean ${Math.round(pxLabel(mean, space))} px, P90 ${Math.round(pxLabel(p90, space))} px. This does not cover every posture or distance.`) })
        )
      ),
      !passed
        ? note("warn", L(`本次测试未通过：有效 ${result.accepted} 帧，拒绝 ${rejected} 帧，覆盖 ${result.targets} / 5 个目标。点击保持关闭；请保持注视后重新测试。`, `Test not passed: ${result.accepted} valid frames, ${rejected} rejected, ${result.targets}/5 targets covered. Clicks stay off; hold your gaze and test again.`), "note-warn")
        : note("ok", L("点击仍保持关闭。需要时再单独启用，并设置 3 分钟租约。", "Clicks are still off. Arm them separately when needed, with a 3-minute lease."), "note-ok")
    ),
    actions: [
      { label: L("重新测试", "Test again"), onClick: () => { startPrecisionTest({ autoStart: true }); } },
      passed
        ? { label: L("开始移动控制（点击关闭）", "Start movement control (clicks off)"), primary: true, onClick: () => { startControl(); } }
        : { label: L("完成", "Done"), primary: true },
    ],
  });
  renderAll();
}

function endPrecisionUI() {
  const test = state.precisionTest;
  if (!test) return;
  test.active = false;
  state.precisionTest = null;
  clearInterval(test.ticker);
  window.removeEventListener("resize", test.resizeHandler);
  window.screen.orientation?.removeEventListener("change", test.orientationHandler);
  document.removeEventListener("keydown", test.keyHandler);
  document.removeEventListener("fullscreenchange", test.fullHandler);
  test.layer.remove();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  renderSteps();
  renderCalibration();
  renderControl();
}

function cancelPrecision(reason, { quiet = false } = {}) {
  if (captureStart?.kind === "precision") captureStart.cancelled = true;
  if (!state.precisionTest) return;
  endPrecisionUI();
  if (!quiet) toast(L("已取消精度测试。", "Precision test cancelled."), { type: "warn" });
  renderAll();
}

function precisionValidFor(space) {
  let context;
  try {
    context = calibrationContext(space);
  } catch {
    return false;
  }
  const model = getCalibrationModel(space, context);
  const p = state.precision;
  if (!model || !p || !state.camera) return false;
  if (p.key !== `${space}:${model.createdAt}` || p.space !== space) return false;
  if (!isCalibrationCompatible({ context: p.context }, context)) return false;
  if (p.cameraSession !== state.cameraSession) return false;
  if ((p.deviceId || "") !== (getSettings().deviceId || "")) return false;
  if (!Number.isFinite(p.at) || Date.now() - p.at > 45 * 60 * 1000) return false;
  return p.passed === true && !!p.grade && p.grade.key !== "poor";
}

/* ------------------------------------------------------------------ */
/* Control                                                            */
/* ------------------------------------------------------------------ */

function bridgeScreenMatches(screen, previous = null) {
  const width = screen?.width;
  const height = screen?.height;
  const ratio = window.devicePixelRatio;
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0
    || !Number.isFinite(ratio) || ratio <= 0
    || !Number.isFinite(window.screen?.width) || !Number.isFinite(window.screen?.height)) {
    return false;
  }
  if (previous && (width !== previous.width || height !== previous.height)) return false;
  return Math.abs(width - Math.round(window.screen.width * ratio)) <= 1
    && Math.abs(height - Math.round(window.screen.height * ratio)) <= 1;
}

function controlContextStillValid(c) {
  try {
    const context = calibrationContext(c.space);
    const model = getCalibrationModel(c.space, context);
    return model?.createdAt === c.modelCreatedAt
      && isCalibrationCompatible({ context: c.model.context }, context);
  } catch {
    return false;
  }
}

function failControlContext(c) {
  state.precision = null;
  failDesktopHeartbeat(c, "calibration-context-changed", L("摄像头或显示环境发生变化，移动和点击已停止；请重新校准。", "The camera or display changed, so movement and clicks stopped; calibrate again."));
}

function updateControl(features, now) {
  const c = state.control;
  if (!c) return;
  if (!controlContextStillValid(c)) {
    failControlContext(c);
    return;
  }
  c.lastFrameAt = now;
  const authorizationTransitionPending = sharedTransitionFor(c) !== null;
  let targetEl = null;
  if (c.space === "viewport") {
    const prev = c.pipeline.lastOutput;
    if (prev) {
      const el = document.elementFromPoint(prev.x * (window.innerWidth - 1), prev.y * (window.innerHeight - 1));
      if (el && !el.closest(".control-hud, .modal, .overlay, .calib-layer, .precision-layer")) {
        targetEl = el.closest("[data-gaze-target]");
      }
    }
  }
  const radius = c.space === "viewport"
    ? Math.max(0.012, 44 / Math.min(window.innerWidth, window.innerHeight))
    : 0.016;
  const targetKey = targetEl?.dataset.gazeKey || null;
  const prevOut = c.lastOut;
  const out = c.pipeline.process(features, now, {
    fps: state.fps,
    targetKey,
    dwellRadius: radius,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  });
  c.lastOut = out;
  if (out.dwellFired && !prevOut?.dwellFired) recordDwell("complete");
  else if (prevOut && (prevOut.dwellProgress || 0) >= 0.6 && (out.dwellProgress || 0) === 0 && ["blink", "drift", "outlier", "no-face"].includes(out.reason)) recordDwell("near-miss");
  if (!c.health) c.health = { start: now, frames: 0, rejects: 0 };
  c.health.frames += 1;
  if (out.frozen && ["blink", "drift", "outlier", "no-face"].includes(out.reason)) c.health.rejects += 1;
  if (now - c.health.start >= 10000) {
    const r = evaluateCalibrationHealth({ model: currentModel(), frames: c.health.frames, rejects: c.health.rejects, now: Date.now(), snoozedUntil: store.get("hints.calibUntil", 0) });
    c.health = { start: now, frames: 0, rejects: 0 };
    if (r.show && !state.healthHint) { state.healthHint = r; renderCalibration(); }
  }
  paintGhost(out);
  if (c.space === "screen") {
    if (authorizationTransitionPending) {
      if (c.pump?.enabled) c.pump.stop();
    } else if (out.frozen) {
      if (c.pump?.enabled) c.pump.stop();
    } else {
      if (c.pump && !c.pump.enabled) c.pump.start();
      c.pump?.setTarget(out.x, out.y);
    }
  } else {
    if (targetEl !== c.targetEl) {
      c.targetEl?.classList.remove("is-gaze-hover");
      c.targetEl = targetEl;
      c.targetEl?.classList.add("is-gaze-hover");
    }
  }
  if (out.dwellFired) {
    if (c.space === "screen") fireBridgeClick(out);
    else fireDomClick(c.targetEl, out);
  }
  updateHud(out, now);
  if (now - (c.lastHudPaint || 0) > 900) {
    c.lastHudPaint = now;
    renderStatus();
  }
}

function paintGhost(out) {
  const ghost = refs.ghost;
  if (!ghost) return;
  // Browser chrome offsets are not reliably exposed; use the OS cursor in windowed desktop mode.
  ghost.hidden = out.space === "screen" && !document.fullscreenElement;
  if (ghost.hidden) return;
  const x = clamp(out.x, 0, 1) * (window.innerWidth - 1);
  const y = clamp(out.y, 0, 1) * (window.innerHeight - 1);
  ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  ghost.classList.toggle("is-frozen", !!out.frozen);
  ghost.style.setProperty("--p", String(out.dwellProgress || 0));
}

async function startControl() {
  if (state.control || controlStart || captureStart || state.calib || state.precisionTest || !mounted || document.hidden || sharedAuthorizationTransition) return;
  if (!state.camera) {
    toast(L("请先启动摄像头。", "Start the camera first."), { type: "warn" });
    return;
  }
  const space = spaceForMode();
  const model = currentModel();
  if (!modelMatches(model)) {
    toast(L("校准模型缺失或与输入方式不一致，请先校准。", "The calibration model is missing or does not match the input mode. Calibrate first."), { type: "warn" });
    return;
  }
  let bridgeSessionId = "";
  let bridgeSessionVersion = null;
  let bridgeAuthorizationEpoch = null;
  let bridgeScreen = null;
  if (space === "screen") {
    const info = localSiteInfo();
    if (!info.ok) {
      toast(info.reason, { type: "danger", duration: 7000 });
      return;
    }
    if (!state.bridge.online) {
      toast(L("本地桥接未连接，请先启动并配对。", "The local bridge is not connected. Start it and pair first."), { type: "warn" });
      return;
    }
    if (!state.bridge.paired) {
      toast(L("请先填写并验证配对码。", "Enter and verify the pairing code first."), { type: "warn" });
      return;
    }
    const start = { cancelled: false, camera: state.camera, mode: state.mode, inputMode: state.inputMode, sessionId: "" };
    controlStart = start;
    renderAll();
    try {
      // 释放确认不能被一个挂住的请求无限拖住：真实桥接的 pause 是毫秒级，
      // 若 2.5 秒还没确认（旧会话可能已死，或桥接正在重启），就先往下走；
      // 后面的 /state 读取、屏幕几何比对和安全会话检查仍然会把不合格的会话挡回去。
      await Promise.race([bridgeRelease, new Promise((resolve) => { setTimeout(resolve, 2500); })]);
      if (!canFinishStart(start)) return;
      const current = await bridgeState();
      if (!canFinishStart(start)) return;
      stopPreparedHeartbeat();
      state.bridge.state = current;
      if (!bridgeScreenMatches(current.screen)) {
        throw new Error(L("桥接与浏览器报告的显示器尺寸不一致，已停止桌面移动。请将窗口移到主显示器后重试。", "The bridge and browser report different display sizes, so desktop movement stopped. Move the window to the primary display and retry."));
      }
      const st = isSafeControlSession(current) ? current : await bridgeStart({
        allowClicks: false,
        userConfirmed: true,
        dryRun: null,
        expectedSessionVersion: current.sessionVersion,
      });
      start.sessionId = st.sessionId || "";
      bridgeAuthorizationEpoch = st.authorizationEpoch;
      if (!isSafeControlSession(st)) {
        throw new Error(L("桥接未确认点击关闭的安全会话。", "The bridge did not confirm a safe session with clicks off."));
      }
      if (!bridgeScreenMatches(st.screen, current.screen)) {
        throw new Error(L("桥接的显示器几何无效或已改变，桌面移动未启动。", "The bridge display geometry is invalid or changed, so desktop movement did not start."));
      }
      if (!canFinishStart(start)) {
        if (start.sessionId) await releaseBridge("cancelled-start", false, null, start.sessionId);
        return;
      }
      bridgeSessionId = start.sessionId;
      bridgeSessionVersion = st.sessionVersion;
      bridgeScreen = { width: st.screen.width, height: st.screen.height };
      state.bridge.state = st;
    } catch (err) {
      if (canFinishStart(start)) toast(err.message, { type: "danger", duration: 6500 });
      if (start.sessionId) await releaseBridge("failed-start", false, null, start.sessionId);
      return;
    } finally {
      controlStart = null;
      renderAll();
    }
  }
  const settings = getSettings();
  const pipeline = new GazePipeline(model, {
    smoothing: settings.smoothing,
    maxSpeed: settings.maxSpeed,
    dwellMs: settings.dwellMs,
    clickEnabled: false,
    autoRearm: true,
    safeMargin: 0,
  });
  const control = {
    space,
    model,
    modelCreatedAt: model.createdAt,
    sessionId: bridgeSessionId,
    sessionVersion: bridgeSessionVersion,
    authorizationEpoch: bridgeAuthorizationEpoch,
    bridgeScreen,
    pipeline,
    pump: space === "screen" ? new MovePump({
      beforeMove: () => {
        if (!controlContextStillValid(control)) {
          failControlContext(control);
          return false;
        }
        return true;
      },
      getSession: () => ({
        sessionId: control.sessionId,
        authorizationEpoch: control.authorizationEpoch,
      }),
      onError: (err, sessionId, consecutiveErrors) => {
        if (!mounted || state.control !== control || sessionId !== control.sessionId) return;
        const terminal = err?.code === "invalid-move-response"
          || err?.code === "state"
          || [401, 403, 409].includes(err?.status)
          || consecutiveErrors >= 3;
        if (terminal) {
          failDesktopHeartbeat(
            control,
            "bridge-move-failed",
            `${err?.message || L("桥接移动失败。", "Bridge movement failed.")} ${L("移动和点击已停止。", "Movement and clicks stopped.")}`
          );
          return;
        }
        toast(err.message, { type: "danger" });
      },
    }) : null,
    startedAt: Date.now(),
    clickUntil: 0,
    lastOut: null,
    lastFrameAt: performance.now(),
    targetEl: null,
    clickArmedAt: 0,
    heartbeat: 0,
    heartbeatRequest: 0,
    heartbeatApplied: 0,
    ticker: 0,
    lastHudPaint: 0,
  };
  state.control = control;
  publishSharedBrowserSession();
  applyDwell();
  control.pump?.start();
  control.heartbeat = state.hostVariant === "browser" ? 0 : setInterval(bridgeHeartbeatTick, 600);
  control.ticker = setInterval(controlTick, 250);
  ensureGhost();
  ensureHud();
  if (space === "screen" && state.bridge.health?.dryRun) {
    toast(L("桥接处于干跑模式：只会记录目标坐标，不会移动系统光标。", "The bridge is in dry-run mode: it logs target coordinates but does not move the cursor."), { type: "warn", duration: 6000 });
  } else {
    toast(space === "screen"
      ? L("移动控制已开始，点击仍然关闭。Ctrl+Alt+Q 可全局停止。", "Movement started; clicks are still off. Ctrl+Alt+Q stops globally.")
      : L("网页内视线演示已开始，点击仍然关闭。", "In-page gaze demo started; clicks are still off."), { type: "ok" });
  }
  renderAll();
}

function isOwnedSessionResponse(data, { sessionId, sessionVersion, authorizationEpoch }) {
  return data?.ok === true
    && data.active === true
    && data.sessionId === sessionId
    && Number.isInteger(data.sessionVersion) && data.sessionVersion === sessionVersion
    && Number.isInteger(data.authorizationEpoch) && data.authorizationEpoch === authorizationEpoch
    && data.textOnly === false
    && typeof data.allowClicks === "boolean"
    && typeof data.clicksRequested === "boolean"
    && Number.isFinite(data.clickLeaseRemaining) && data.clickLeaseRemaining >= 0
    && Number.isInteger(data.clicksRemaining) && data.clicksRemaining >= 0
    && typeof data.dryRun === "boolean";
}

function sharedTransitionMatches(expected) {
  const transition = sharedAuthorizationTransition;
  return !!transition
    && transition.sessionId === expected?.sessionId
    && transition.sessionVersion === expected?.sessionVersion
    && transition.authorizationEpoch === expected?.authorizationEpoch;
}

function sharedTransitionFor(c) {
  return state.control === c && sharedTransitionMatches(c) ? sharedAuthorizationTransition : null;
}

export function beginSharedBrowserAuthorizationTransition(expected, { targetId = expected?.targetId } = {}) {
  if (sharedAuthorizationTransition
    || typeof expected?.sessionId !== "string" || !expected.sessionId
    || !Number.isInteger(expected.sessionVersion) || expected.sessionVersion < 0
    || !Number.isInteger(expected.authorizationEpoch) || expected.authorizationEpoch < 0
    || !(targetId === null || (Number.isInteger(targetId) && targetId > 0))) {
    return null;
  }
  const control = state.control;
  if (control && (control.space !== "screen"
    || control.sessionId !== expected.sessionId
    || control.sessionVersion !== expected.sessionVersion
    || control.authorizationEpoch !== expected.authorizationEpoch
    || control.clickUntil > Date.now()
    || control.armRequest
    || control.disarmRequest)) {
    return null;
  }
  const transition = {
    sessionId: expected.sessionId,
    sessionVersion: expected.sessionVersion,
    authorizationEpoch: expected.authorizationEpoch,
    targetId,
    control,
    resume: !!control?.pump?.enabled,
  };
  sharedAuthorizationTransition = transition;
  control?.pump?.stop();
  return () => {
    if (sharedAuthorizationTransition === transition) sharedAuthorizationTransition = null;
    if (!transition.control) {
      const attached = state.control;
      if (attached?.space === "screen"
        && attached.sessionId === transition.sessionId
        && attached.sessionVersion === transition.sessionVersion) {
        failDesktopHeartbeat(
          attached,
          "shared-browser-authorization-uncertain",
          L("浏览器授权变更未确认，眼控移动和点击已停止。", "The browser authorization change was not confirmed; gaze movement and clicks stopped.")
        );
      }
      return;
    }
    if (state.control !== transition.control) return;
    if (transition.control.authorizationEpoch !== transition.authorizationEpoch + 1) {
      failDesktopHeartbeat(
        transition.control,
        "shared-browser-authorization-uncertain",
        L("浏览器授权变更未确认，眼控移动和点击已停止。", "The browser authorization change was not confirmed; gaze movement and clicks stopped.")
      );
      return;
    }
    if (!controlContextStillValid(transition.control)) {
      failControlContext(transition.control);
      return;
    }
    if (transition.resume) transition.control.pump?.start();
  };
}

export function isSharedBrowserAuthorizationTransitionPending(next) {
  const transition = sharedAuthorizationTransition;
  if (!transition || next?.ok !== true || next.active !== true
    || next.sessionId !== transition.sessionId
    || next.sessionVersion !== transition.sessionVersion
    || next.authorizationEpoch !== transition.authorizationEpoch + 1
    || next.textOnly !== false || next.allowClicks !== false || next.clicksRequested !== false
    || next.textArmed !== false || next.browserTextArmed !== false
    || next.browserControl?.textArmed !== false || next.browserControl?.textExpiresIn !== 0) {
    return false;
  }
  return transition.targetId === null
    ? next.browserControl?.target === null
    : next.browserControl?.target?.id === transition.targetId;
}

function isSharedBrowserClickLease(next) {
  const c = state.control;
  if (state.hostVariant !== "browser" || !c || c.space !== "screen"
    || c.clickUntil <= Date.now() || c.armRequest || c.disarmRequest
    || next?.ok !== true || next.active !== true
    || next.sessionId !== c.sessionId || next.sessionVersion !== c.sessionVersion
    || next.authorizationEpoch !== c.authorizationEpoch
    || next.textOnly !== false || next.textArmed !== false || next.textSecondsRemaining !== 0
    || next.allowClicks !== true || next.clicksRequested !== true
    || !Number.isFinite(next.clickLeaseRemaining) || next.clickLeaseRemaining <= 0
    || !Number.isInteger(next.clicksRemaining) || next.clicksRemaining < 0
    || typeof next.dryRun !== "boolean") {
    return false;
  }
  const browser = next.browserControl;
  const expiry = browser?.textExpiresIn;
  if (next.browserTextArmed === false) {
    return browser?.textArmed === false && expiry === 0;
  }
  return next.browserTextArmed === true && browser?.textArmed === true
    && Number.isInteger(expiry) && expiry > 0 && expiry <= 60;
}

export function isSharedBrowserControlSession(next) {
  const c = state.control;
  return state.hostVariant === "browser"
    && !!c && c.space === "screen"
    && next?.sessionId === c.sessionId
    && next?.sessionVersion === c.sessionVersion
    && next?.authorizationEpoch === c.authorizationEpoch
    && (isBrowserControlSession(next) || isSharedBrowserClickLease(next));
}

export function isSharedBrowserClickLeaseResponse(next) {
  return isSharedBrowserClickLease(next);
}

function publishSharedBrowserSession() {
  if (state.hostVariant !== "browser" || !sharedSessionListener) return;
  const next = state.bridge.state;
  if (isSharedBrowserControlSession(next)) sharedSessionListener(next);
}

export function syncSharedBrowserControl(next) {
  const c = state.control;
  if (!c || c.space !== "screen") return;
  if (next?.active === false) {
    failDesktopHeartbeat(c, "shared-browser-session-stopped", L("浏览器控制会话已停止，眼控移动随之停止。", "The browser control session stopped, so gaze movement stopped."));
    return;
  }
  if (!bridgeScreenMatches(next.screen, c.bridgeScreen)) {
    failDesktopHeartbeat(c, "shared-browser-screen-changed", L("浏览器控制会话的显示器尺寸缺失或发生变化，眼控移动和点击已停止。", "The browser control session's display size is missing or changed, so gaze movement and clicks stopped."));
    return;
  }
  // No host guard here: in the browser page this is the owner of the session,
  // and on the desktop page a sync for the *same* session/version is a legitimate
  // authorization report (it is what keeps a stale heartbeat from killing it).
  // A foreign session is rejected by the identity checks below.
  if ((!isBrowserControlSession(next) && !isSharedBrowserClickLease(next))
    || next.sessionId !== c.sessionId || next.sessionVersion !== c.sessionVersion
    || c.armRequest
    || c.disarmRequest
    || next.authorizationEpoch < c.authorizationEpoch
    || next.authorizationEpoch > c.authorizationEpoch + 1
    || (next.authorizationEpoch !== c.authorizationEpoch
      && !isSharedBrowserAuthorizationTransitionPending(next))) {
    failDesktopHeartbeat(c, "shared-browser-session-changed", L("浏览器控制会话或授权发生冲突，眼控移动和点击已停止。", "The browser control session or authorization changed unexpectedly; gaze movement and clicks stopped."));
    return;
  }
  if (next.authorizationEpoch === c.authorizationEpoch) return;
  c.heartbeatApplied = c.heartbeatRequest + 1;
  c.authorizationEpoch = next.authorizationEpoch;
  state.bridge.state = next;
}

/**
 * The host page is leaving (route change, pagehide or hidden). The embedded
 * panel must tear down gaze + camera immediately, while the host page itself
 * keeps the exact-session keepalive /pause request alive.
 */
export function stopSharedBrowserGaze(reason = "browser-page-leave") {
  if (state.hostVariant !== "browser") return false;
  if (!state.control && !state.camera) return false;
  stopCamera({ keepalive: true, preserveBridge: true });
  return true;
}

function failDesktopHeartbeat(c, reason, message) {
  if (state.control !== c) return;
  c.clickArmedAt = 0;
  c.clickUntil = 0;
  c.pipeline.setOptions({ clickEnabled: false });
  c.pipeline.progress = 0;
  stopControl({ reason, quiet: true });
  toast(message, { type: "danger", duration: 7000 });
}

function bridgeHeartbeatTick() {
  const c = state.control;
  if (!c || c.space !== "screen" || !mounted) return;
  const requestId = ++c.heartbeatRequest;
  const requestedAt = performance.now();
  const requestedEpoch = c.authorizationEpoch;
  const isCurrent = () => state.control === c && requestId > c.heartbeatApplied;
  bridgeHeartbeat({ sessionId: c.sessionId, sessionVersion: c.sessionVersion }).then((data) => {
    if (!isCurrent()) return;
    if (data?.active === false && data.ok === true && typeof data.textOnly === "boolean"
      && Number.isInteger(data.authorizationEpoch) && data.authorizationEpoch >= 0) {
      c.heartbeatApplied = requestId;
      failDesktopHeartbeat(c, "bridge-stopped", L("桥接已停止（可能由全局急停触发）。", "The bridge stopped (possibly triggered by the global stop hotkey)."));
      return;
    }
    if (data?.ok !== true || data.active !== true
      || !Number.isInteger(data.authorizationEpoch) || data.authorizationEpoch < 0
      || typeof data.textOnly !== "boolean" || typeof data.allowClicks !== "boolean"
      || !Number.isFinite(data.clickLeaseRemaining) || data.clickLeaseRemaining < 0
      || !Number.isInteger(data.clicksRemaining) || data.clicksRemaining < 0
      || typeof data.dryRun !== "boolean") {
      c.heartbeatApplied = requestId;
      failDesktopHeartbeat(c, "invalid-heartbeat", L("桥接心跳无效，移动和点击已停止。", "The bridge heartbeat was invalid; movement and clicks stopped."));
      return;
    }
    c.heartbeatApplied = requestId;
    if (!bridgeScreenMatches(data.screen, c.bridgeScreen)) {
      failDesktopHeartbeat(c, "bridge-screen-changed", L("桥接显示器尺寸缺失或发生变化，移动和点击已停止。请重新校准并连接桌面。", "The bridge display size is missing or changed, so movement and clicks stopped. Recalibrate and reconnect desktop control."));
      return;
    }
    const epoch = data.authorizationEpoch;
  const pendingAuthorizationAdvance = sharedTransitionFor(c) !== null
    && isSharedBrowserAuthorizationTransitionPending(data);
  const localAuthorizationAdvance = !!(c.armRequest || c.disarmRequest)
    && epoch === requestedEpoch + 1;
  const preArmSnapshot = epoch === requestedEpoch
    && c.authorizationEpoch === requestedEpoch + 1
    && c.clickUntil > Date.now();
  // Session identity is optional in the heartbeat body: compare it only when the
  // bridge actually reports it, otherwise an older/partial reply (or a cached
  // one) would look like a foreign session and kill a healthy control session.
  const reportedSessionId = typeof data.sessionId === "string" && data.sessionId !== "" ? data.sessionId : null;
  const reportedSessionVersion = Number.isInteger(data.sessionVersion) ? data.sessionVersion : null;
  const foreignSession = (reportedSessionId !== null && reportedSessionId !== c.sessionId)
    || (reportedSessionVersion !== null && reportedSessionVersion !== c.sessionVersion);
  if (foreignSession
    || (epoch !== c.authorizationEpoch && !pendingAuthorizationAdvance && !localAuthorizationAdvance && !preArmSnapshot)) {
      failDesktopHeartbeat(c, "changed-heartbeat", L("桥接授权发生变化，移动和点击已停止。", "The bridge authorization changed; movement and clicks stopped."));
      return;
    }
    if (data.textOnly) {
      state.bridge.state = data;
      c.clickArmedAt = 0;
      c.clickUntil = 0;
      c.pipeline.setOptions({ clickEnabled: false });
      stopControl({ reason: "watchdog-text-only", preserveBridge: true, quiet: true });
      stopCamera();
      toast(L("页面已失去焦点，眼控与摄像头已停止；已授权的桌面文字输入仍可使用。重新开始移动控制会建立新会话。", "The page lost focus, so gaze control and the camera stopped. Authorized desktop text input remains available. Restarting movement creates a new session."), { type: "warn", duration: 8000 });
      return;
    }
    const localLeasePending = c.clickUntil > Date.now() || c.armRequest != null;
    if (!localLeasePending && (data.allowClicks || data.clickLeaseRemaining > 0)) {
      failDesktopHeartbeat(c, "unexpected-click-lease", L("桥接报告了未授权的点击租约，移动和点击已停止。", "The bridge reported an unauthorized click lease; movement and clicks stopped."));
      return;
    }
    // Ignore pre-arm snapshots and the server's short post-arm safety delay.
    if (!data.allowClicks && c.clickUntil && c.clickArmedAt < requestedAt && !(data.clickLeaseRemaining > 0)) {
      disarmClicks(L("桥接点击租约已结束。", "The bridge click lease ended."), { silent: true });
    }
  }).catch((err) => {
    if (!isCurrent()) return;
    c.heartbeatApplied = requestId;
    const message = err?.status === 409 || err?.code === "state"
      ? L("桥接控制已释放，页面控制随之停止。", "The bridge released control, so page control stopped too.")
      : L("桥接心跳中断，移动和点击已停止。", "The bridge heartbeat was lost; movement and clicks stopped.");
    failDesktopHeartbeat(c, "bridge-heartbeat-lost", message);
  });
}

function controlTick() {
  const c = state.control;
  if (!c) return;
  if (c.clickUntil && Date.now() > c.clickUntil) {
    disarmClicks(L("3 分钟点击租约已到期。", "The 3-minute click lease expired."), { silent: true });
  }
  const now = performance.now();
  if (c.lastFrameAt != null && now - c.lastFrameAt > 250) updateControl(null, now);
  updateHud(c.lastOut, now);
}

async function fireBridgeClick(out) {
  const c = state.control;
  if (!c || c.space !== "screen" || !c.clickUntil || Date.now() > c.clickUntil || sharedTransitionFor(c)) return;
  if (!controlContextStillValid(c)) {
    failControlContext(c);
    return;
  }
  const expected = {
    sessionId: c.sessionId,
    sessionVersion: c.sessionVersion,
    authorizationEpoch: c.authorizationEpoch,
  };
  try {
    const clicked = await bridgeClick(out.x, out.y, {
      sessionId: expected.sessionId,
      expectedAuthorizationEpoch: expected.authorizationEpoch,
    });
    if (state.control !== c) return;
    if (!isOwnedSessionResponse(clicked, expected)
      || clicked.allowClicks !== true || clicked.clicksRequested !== true
      || clicked.clickLeaseRemaining <= 0
      || !Number.isFinite(clicked.x) || !Number.isFinite(clicked.y)) {
      throw new Error(L("桥接未确认当前会话的点击结果，已关闭点击。", "The bridge did not confirm the click for this session; clicks were disabled."));
    }
    toast(L("已点击（桥接）。", "Clicked (bridge)."), { type: "ok", duration: 1500 });
  } catch (err) {
    if (state.control !== c) return;
    if (isTransientClickError(err)) {
      // A dropped packet or a cursor that has not caught up yet must not burn
      // the whole 3-minute click lease: re-arm and let the user try again.
      c.pipeline.armed = true;
      c.pipeline.progress = 0;
      c.pipeline.firePoint = null;
      const spent = c.pipeline.clicks.lastIndexOf(c.pipeline.lastFireAt);
      if (spent >= 0) c.pipeline.clicks.splice(spent, 1);
      toast(L("这次点击没有送达；继续注视同一位置可重试。", "That click did not land; keep looking at the same spot to retry."), { type: "warn", duration: 2600 });
      return;
    }
    toast(err.message, { type: "danger", duration: 5000 });
    await disarmClicks(L("点击被桥接拒绝，已关闭点击。", "The bridge rejected the click; clicks were disabled."), { silent: true });
  }
}

/**
 * Only a *definitive* "no click happened" may keep the lease alive.
 *
 * The bridge answers 409 + code "not-reached" before it touches the mouse when
 * the cursor has not caught up with the gaze target yet. That is a known
 * negative, so burning the whole 3-minute lease would be pure punishment.
 *
 * Everything else — a lost response (timeout/network), a 5xx, a malformed 200
 * body — leaves the click outcome unknown, and an unknown click must still
 * revoke the lease.
 */
function isTransientClickError(err) {
  return err?.code === "not-reached";
}

function fireDomClick(target, out) {
  const c = state.control;
  if (!c || c.space !== "viewport" || !c.clickUntil || Date.now() > c.clickUntil) return;
  if (!controlContextStillValid(c)) {
    failControlContext(c);
    return;
  }
  if (!target) return;
  target.classList.add("is-gaze-fired");
  setTimeout(() => target.classList.remove("is-gaze-fired"), 320);
  try { target.click(); } catch { /* ignore */ }
  if (navigator.vibrate) navigator.vibrate(18);
}

function stopControl({ reason = "page", quiet = false, preserveBridge = false, keepalive = false } = {}) {
  if (controlStart) controlStart.cancelled = true;
  const c = state.control;
  if (!c) {
    renderControl();
    return;
  }
  state.control = null;
  c.pump?.stop();
  clearInterval(c.heartbeat);
  clearInterval(c.ticker);
  c.targetEl?.classList.remove("is-gaze-hover");
  removeGhost();
  removeHud();
  if (c.space === "screen" && !preserveBridge && state.hostVariant !== "browser") {
    releaseBridge(reason, false, c.armRequest, c.sessionId, { keepalive });
  }
  if (!quiet) toast(L("控制已停止，点击关闭。", "Control stopped; clicks are off."), { type: "warn" });
  renderAll();
}

function emergencyStop() {
  cancelQuickConnect();
  stopPreparedHeartbeat();
  stopCamera({ preserveBridge: true });
  if (state.hostVariant === "browser") {
    sharedEmergencyListener?.();
    return;
  }
  releaseBridge("panic", true);
  toast(L("已急停：移动、点击和摄像头均已关闭。", "Stopped: movement, clicks and the camera are all off."), { type: "danger", duration: 5000 });
  renderAll();
}

async function armClicks() {
  const c = state.control;
  if (!c) {
    toast(L("请先开始移动控制。", "Start movement control first."), { type: "warn" });
    return;
  }
  if (!precisionValidFor(c.space)) {
    modal({
      title: L("先通过精度测试", "Pass the precision test first"),
      body: h("p", { style: { margin: 0 }, text: L("启用真实点击前，需要在本会话完成 5 点精度测试，且评级不能是“精度不足”。测试不会点击，也不会移动系统光标。", "Before real clicks can be enabled, this session needs a 5-point precision test; the grade must not be “Not precise enough”. The test does not click or move the cursor.") }),
      actions: [
        { label: L("取消", "Cancel") },
        { label: L("测试精度", "Run test"), primary: true, onClick: () => {
          stopControl({ reason: "precision-test", quiet: true });
          void startPrecisionTest({ autoStart: true });
        } },
      ],
    });
    return;
  }
  const grade = state.precision.grade;
  const ok = await confirmDialog({
    title: L("启用真实点击？", "Enable real clicks?"),
    message: c.space === "screen"
      ? L(`点击会发送到你的真实桌面。租约 3 分钟，最多 8 次/分钟；停留触发，且眨眼会中断。当前测试评级：${grade.label}。`, `Clicks go to your real desktop. The lease is 3 minutes, at most 8/minute, triggered by dwell and interrupted by blinks. Current test grade: ${grade.enLabel}.`)
      : L(`点击只作用于本页标记过的练习目标，不会离开页面。租约 3 分钟。当前测试评级：${grade.label}。`, `Clicks only affect marked practice targets in this page; they cannot leave it. The lease is 3 minutes. Current test grade: ${grade.enLabel}.`),
    confirmLabel: L("启用 3 分钟", "Enable for 3 min"),
    cancelLabel: L("保持关闭", "Keep off"),
    tone: "danger",
  });
  if (!ok || state.control !== c || c.armRequest || sharedTransitionFor(c)) return;
  if (!controlContextStillValid(c) || !precisionValidFor(c.space)) {
    failControlContext(c);
    return;
  }
  if (c.space === "screen") {
    const expected = {
      sessionId: c.sessionId,
      sessionVersion: c.sessionVersion,
      authorizationEpoch: c.authorizationEpoch,
    };
    try {
      c.armRequest = bridgeArmClicks({
        seconds: CLICK_LEASE,
        sessionId: expected.sessionId,
        expectedAuthorizationEpoch: expected.authorizationEpoch,
      });
      const armed = await c.armRequest;
      if (state.control !== c) return;
      if (!isOwnedSessionResponse(armed, expected)
        || armed.clicksRequested !== true || armed.clickLeaseRemaining <= 0) {
        throw new Error(L("桥接未确认当前会话的有效点击租约，移动和点击已停止。", "The bridge did not confirm a valid click lease for this session; movement and clicks stopped."));
      }
      c.authorizationEpoch = armed.authorizationEpoch;
      state.bridge.state = armed;
    } catch (err) {
      if (state.control === c) {
        c.armRequest = null;
        failDesktopHeartbeat(c, "invalid-arm", err.message);
      }
      return;
    } finally {
      c.armRequest = null;
    }
    if (state.control === c && c.clickUntil > Date.now()) publishSharedBrowserSession();
  }
  if (state.control !== c) return;
  c.clickArmedAt = performance.now();
  c.clickUntil = Date.now() + CLICK_LEASE * 1000;
  c.pipeline.setOptions({ clickEnabled: true });
  c.pipeline.anchor = null;
  c.pipeline.progress = 0;
  c.pipeline.lastDwellAt = 0;
  c.pipeline.armed = true;
  toast(L("点击已启用 3 分钟。移动视线离开再停留即可重新点击。", "Clicks enabled for 3 minutes. Move away and dwell again to re-arm."), { type: "ok", duration: 5200 });
  renderControl();
  updateHud(c.lastOut, performance.now());
}

async function disarmClicks(message, { silent = false } = {}) {
  const c = state.control;
  if (!c) return;
  c.clickArmedAt = 0;
  c.clickUntil = 0;
  c.pipeline.setOptions({ clickEnabled: false });
  c.pipeline.progress = 0;
  c.targetEl?.classList.remove("is-gaze-hover");
  if (!silent && message) toast(message, { type: "warn" });
  renderControl();
  updateHud(c.lastOut, performance.now());
  if (c.space !== "screen") return;
  const expected = {
    sessionId: c.sessionId,
    sessionVersion: c.sessionVersion,
    authorizationEpoch: c.authorizationEpoch + 1,
  };
  try {
    c.disarmRequest = bridgeDisarmClicks({ sessionId: expected.sessionId });
    const disarmed = await c.disarmRequest;
    if (state.control !== c) return;
    if (!isOwnedSessionResponse(disarmed, expected)
      || disarmed.allowClicks !== false || disarmed.clicksRequested !== false
      || disarmed.clickLeaseRemaining !== 0) {
      throw new Error(L("桥接未确认当前会话的点击撤销，移动和点击已停止。", "The bridge did not confirm click revocation for this session; movement and clicks stopped."));
    }
    c.heartbeatApplied = c.heartbeatRequest;
    c.authorizationEpoch = disarmed.authorizationEpoch;
    state.bridge.state = disarmed;
  } catch (err) {
    if (state.control !== c) return;
    failDesktopHeartbeat(c, "click-disarm-failed", err.message);
  } finally {
    c.disarmRequest = null;
  }
  if (state.control === c) publishSharedBrowserSession();
}

/* ------------------------------------------------------------------ */
/* Live chrome: ghost + HUD                                           */
/* ------------------------------------------------------------------ */

function ensureGhost() {
  if (refs.ghost) return;
  refs.ghost = h("div", { class: "gaze-ghost", "aria-hidden": "true" },
    h("span", { class: "ghost-ring" }),
    h("span", { class: "ghost-dot" })
  );
  document.body.appendChild(refs.ghost);
}

function removeGhost() {
  refs.ghost?.remove();
  refs.ghost = null;
}

function ensureHud() {
  if (refs.hud) return;
  refs.hudStrong = h("strong", { text: L("控制中", "Active") });
  refs.hudSub = h("span", { text: L("仅移动", "Move only") });
  refs.hudFps = h("span", { class: "hud-chip", text: "FPS —" });
  refs.hudClick = h("span", { class: "hud-chip", text: L("点击关", "Clicks off") });
  refs.hudLease = h("span", { class: "hud-chip", text: "—" });
  refs.hudDwell = h("span", { text: "0%" });
  refs.hudMeter = h("span", { style: { "--w": "0%" } });
  refs.hudClickBtn = button(L("解锁点击", "Arm clicks"), { iconName: "lock", variant: "btn" });
  refs.hudClickBtn.onclick = () => armClicks();
  refs.hudStopBtn = button(L("停止移动", "Stop movement"), { iconName: "stop", variant: "btn", onClick: () => stopControl({ reason: "hud-stop" }) });
  refs.hudPanicBtn = button(L("立即停止", "Stop now"), { iconName: "power", variant: "btn btn-danger", onClick: emergencyStop });
  refs.hud = h("div", { class: "control-hud", role: "status", "aria-live": "polite" },
    h("div", { class: "hud-status" }, icon("crosshair", 18), h("div", {}, refs.hudStrong, refs.hudSub)),
    refs.hudFps,
    refs.hudDwell,
    h("div", { class: "hud-meter" }, refs.hudMeter),
    refs.hudClick,
    refs.hudLease,
    h("div", { class: "hud-actions" }, refs.hudClickBtn, refs.hudStopBtn, refs.hudPanicBtn)
  );
  document.body.appendChild(refs.hud);
}

function removeHud() {
  refs.hud?.remove();
  refs.hud = null;
}

function updateHud(out, now) {
  if (!refs.hud || !state.control || !out) return;
  if (now - (state.control.lastPaint || 0) < 70) return;
  state.control.lastPaint = now;
  refs.hudStrong.textContent = out.reason === "click"
    ? L("已点击", "Clicked")
    : out.frozen
      ? L("已冻结", "Frozen")
      : L("控制中", "Active");
  refs.hudSub.textContent = state.control.space === "screen"
    ? L("整屏映射 · 仅移动", "Screen mapping · move only")
    : L("网页内映射 · 仅移动", "In-page mapping · move only");
  if (state.control.clickUntil) refs.hudSub.textContent = state.control.space === "screen"
    ? L("整屏映射 · 点击已解锁", "Screen mapping · clicks armed")
    : L("网页内映射 · 点击已解锁", "In-page mapping · clicks armed");
  refs.hudFps.textContent = `FPS ${Math.round(state.fps || 0)}`;
  const progress = Math.round((out.dwellProgress || 0) * 100);
  refs.hudDwell.textContent = `${progress}%`;
  refs.hudMeter.style.setProperty("--w", `${progress}%`);
  const armed = !!(state.control.clickUntil && Date.now() < state.control.clickUntil);
  if (armed) {
    const left = (state.control.clickUntil - Date.now()) / 1000;
    const rateLimited = state.control.pipeline.clickRatePerMinute >= state.control.pipeline.options.maxClicksPerMinute;
    refs.hudClick.textContent = rateLimited
      ? L("频率上限 · 稍候", "Rate limit · wait")
      : L("点击已解锁", "Clicks armed");
    refs.hudClick.className = rateLimited ? "hud-chip warn" : "hud-chip ok";
    refs.hudLease.textContent = clock(left);
    refs.hudLease.hidden = false;
    refs.hudClickBtn.replaceChildren(icon("unlock", 16), document.createTextNode(L("关闭点击", "Disarm")));
    refs.hudClickBtn.onclick = () => disarmClicks(L("点击已关闭。", "Clicks disabled."));
  } else {
    refs.hudClick.textContent = L("点击关", "Clicks off");
    refs.hudClick.className = "hud-chip";
    refs.hudLease.hidden = true;
    refs.hudClickBtn.replaceChildren(icon("lock", 16), document.createTextNode(L("解锁点击", "Arm clicks")));
    refs.hudClickBtn.onclick = () => armClicks();
  }
  if (out.frozen) {
    const labels = {
      "no-face": L("未检测到人脸", "No face"),
      blink: L("眨眼冻结", "Blink freeze"),
      drift: L("越界锁定", "Range lock"),
      "no-iris": L("未检测到虹膜", "No iris"),
      stabilizing: L("正在稳定视线", "Stabilizing gaze"),
      outlier: L("异常信号已拦截", "Unreliable signal blocked"),
    };
    refs.hudStrong.textContent = labels[out.reason] || L("已冻结", "Frozen");
  }
  if (out.needsRecalibration) {
    refs.hudClick.textContent = L("需要重新校准", "Recalibrate");
    refs.hudClick.className = "hud-chip warn";
  }
}

/* ------------------------------------------------------------------ */
/* UI                                                                 */
/* ------------------------------------------------------------------ */

function buildSurfaceBar(variant) {
  if (variant === "browser") return null;
  const copy = h("p", { class: "surface-copy" });
  const switchWrap = h("nav", { class: "surface-switch", "aria-label": L("浏览器与 Windows 桌面入口", "Browser and Windows desktop navigation") });
  switchWrap.append(
    h("a", { class: "surface-opt", href: "#/browser" },
      h("span", { class: "surface-opt-icon" }, icon("globe", 20)),
      h("span", { class: "surface-opt-copy" },
        h("strong", { text: L("浏览器与网页", "Browser & web") }),
        h("span", { text: L("浏览器命令、目标窗口与网页内视线控制。", "Browser commands, target windows, and in-page gaze control.") })
      ),
      h("span", { class: "chip chip-quiet", text: L("浏览器页", "Browser page") })
    ),
    h("a", { class: "surface-opt", href: "#/desktop", "aria-current": "page" },
      h("span", { class: "surface-opt-icon" }, icon("desktop", 20)),
      h("span", { class: "surface-opt-copy" },
        h("strong", { text: L("Windows 桌面", "Windows desktop") }),
        h("span", { text: L("通过本地桥接移动 Windows 光标并控制桌面。", "Move the Windows cursor and control the desktop through the local bridge.") })
      ),
      h("span", { class: "chip chip-brand", text: L("当前页", "Current page") })
    )
  );
  refs.surfaceCopy = copy;
  return h("section", { class: "surface-card" },
    h("div", { class: "surface-head" },
      h("div", {},
        h("span", { class: "eyebrow", text: L("选择入口", "Choose a surface") }),
        h("h2", { text: L("你想控制什么？", "What do you want to control?") })
      ),
      h("div", { class: "toolbar-row surface-actions" },
        h("a", { class: "btn btn-sm btn-outline", href: "#/demo" }, icon("play", 15), L("60 秒演示", "60s demo"))
      )
    ),
    switchWrap,
    copy
  );
}

function setSurface(mode, { quiet = false } = {}) {
  cancelQuickConnect();
  if (state.mode === mode) return;
  stopControl({ reason: "mode-change", quiet: true });
  cancelCalibration("mode-change", { quiet: true });
  cancelPrecision("mode-change", { quiet: true });
  state.mode = mode;
  setSetting("screenMode", mode);
  const model = currentModel();
  if (model?.inputMode) state.inputMode = model.inputMode;
  renderAll();
  if (quiet) return;
  toast(
    mode === "desktop"
      ? L("已切到 Windows 桌面：下一步点击“一键连接桌面”。", "Switched to Windows desktop: next, select Connect desktop in one click.")
      : L("已切到本页练习：不需要桥接，也不会触碰系统光标。", "Switched to in-page practice: no bridge, and the system cursor is untouched."),
    { type: "info", duration: 4200 }
  );
}

function buildDesktopQuick() {
  const quickState = h("p", {
    class: "quick-connect-state",
    role: "status",
    "aria-live": "polite",
    "aria-atomic": "true",
    dataset: { desktopQuickState: "", tone: "idle" },
    text: quickIdleMessage(),
  });
  const quickButton = button(L("一键连接桌面", "Connect desktop in one click"), {
    iconName: "link",
    variant: "btn btn-primary quick-connect-button",
    onClick: quickConnect,
  });
  const browserLink = h("a", { class: "quick-browser-link", href: "#/browser" },
    icon("globe", 16),
    L("浏览器与网页", "Browser & web")
  );
  const card = h("section", {
    class: "card quick-connect-card desktop-quick",
    dataset: { desktopQuick: "" },
    "aria-labelledby": "desktop-quick-title",
    "aria-busy": "false",
  },
    h("div", { class: "section-heading" },
      h("div", {},
        h("span", { class: "eyebrow", text: L("一步准备", "One-step setup") }),
        h("h2", { id: "desktop-quick-title", text: L("准备 Windows 桌面", "Prepare Windows desktop") })
      ),
      h("span", { class: "chip chip-ok", text: L("点击关闭", "Clicks off") })
    ),
    quickState,
    quickButton,
    browserLink
  );
  refs.quickCard = card;
  refs.quickState = quickState;
  refs.quickButton = quickButton;
  return card;
}

function buildBridgeDisclosure(step) {
  const disclosure = h("details", {
    class: "fold-card desktop-bridge",
    dataset: { disclosure: "desktop-bridge" },
  },
    h("summary", {},
      L("桥接状态、手动配对与下载", "Bridge status, manual pairing, and download"),
      h("span", { class: "fold-hint" }, icon("settings", 16), L("自动连接失败时展开", "Expand if automatic connection fails"))
    ),
    h("div", { class: "fold-body desktop-bridge-body" }, step.card)
  );
  disclosure.addEventListener("toggle", () => {
    if (!disclosure.open || !step.body.hidden) return;
    step.manualOpen = true;
    setStepVisibility(step, false);
  });
  return disclosure;
}

function buildBridgeStep() {
  const step = stepCard(null, L("桥接与手动配对", "Bridge and manual pairing"), L("高级选项：仅在自动准备失败或需要查看明细时展开。", "Advanced: expand only if automatic preparation fails or you need the details."), "bridge");
  const online = statLine(L("状态", "Status"));
  const screen = statLine(L("屏幕", "Screen"));
  const hotkey = statLine(L("全局急停", "Global stop"));
  const mode = statLine(L("模式", "Mode"));
  const version = statLine(L("会话版本", "Session version"));
  const tokenInput = h("input", {
    class: "input",
    type: "password",
    autocomplete: "off",
    spellcheck: "false",
    placeholder: L("粘贴 .bridge-token 中的配对码", "Paste the code from .bridge-token"),
    "aria-label": L("桥接配对码", "Bridge pairing code"),
  });
  tokenInput.value = getBridgeToken();
  const pairBtn = button(L("验证并配对", "Verify & pair"), { iconName: "link", variant: "btn btn-primary", onClick: pairBridge });
  const refreshBtn = button(L("刷新桥接状态", "Refresh bridge"), { iconName: "refresh", variant: "btn btn-sm", onClick: () => refreshBridge({ quiet: false }) });
  const copyBtn = button(L("复制命令", "Copy command"), { iconName: "copy", variant: "btn btn-sm", onClick: () => copyText("cd bridge\npython bridge.py").then(() => toast(L("命令已复制。", "Command copied."), { type: "ok" })).catch(() => toast(L("复制失败，请手动选择。", "Copy failed; select the text manually."), { type: "warn" })) });
  const bridgeNote = h("div", { class: "note note-danger" });

  step.body.append(
    h("div", { class: "bridge-status-grid" }, online.node, screen.node, hotkey.node, mode.node, version.node),
    bridgeNote,
    h("div", { class: "bridge-command" },
      h("pre", { text: "cd bridge\npython bridge.py" }),
      h("div", { class: "cmd-row" }, copyBtn, h("a", { class: "btn btn-sm btn-outline", href: "./download/iristalk-bridge.zip", download: "iristalk-bridge.zip" }, icon("download", 16), L("下载桥接包", "Download bridge")), refreshBtn)
    ),
    h("div", { class: "token-row" }, tokenInput, pairBtn),
    h("p", { class: "hint", text: L("配对码在解压目录的 .bridge-token 文件里，桥接启动时也会打印。它相当于控制权限，不要截图分享。", "The code lives in .bridge-token inside the extracted folder and is printed at startup. It is control permission; do not share a screenshot.") })
  );
  refs.tokenInput = tokenInput;
  refs.pairBtn = pairBtn;
  refs.bridgeNote = bridgeNote;
  refs.bridgeOnline = online.strong;
  refs.bridgeScreen = screen.strong;
  refs.bridgeHotkey = hotkey.strong;
  refs.bridgeMode = mode.strong;
  refs.bridgeVersion = version.strong;
  step.card.classList.add("step-bridge");
  return step;
}

function buildCameraStep() {
  const step = stepCard(1, L("摄像头与授权", "Camera and consent"), L("画面只在浏览器内推理，不上传。", "Frames are inferred in the browser and never uploaded."), "camera");
  const video = h("video", { autoplay: true, playsinline: true });
  const placeholder = h("div", { class: "camera-placeholder" },
    icon("camera", 34),
    h("span", { text: L("摄像头未启动", "Camera is off") })
  );
  const badgeText = h("span", { text: L("待启动", "Off") });
  const badge = h("div", { class: "camera-badge" }, h("span", { class: "dot" }), badgeText);
  const frame = h("div", { class: "camera-frame" }, video, placeholder, badge);
  const consent = h("input", {
    type: "checkbox",
    checked: getConsent() ? true : null,
    onchange: () => {
      setConsent(consent.checked);
      if (!consent.checked && (state.camera || state.cameraBusy)) stopCamera();
      else renderCamera();
    },
  });
  const consentLabel = h("label", { class: "consent-row" },
    consent,
    h("span", {}, L("我理解：摄像头画面仅在本机由浏览器处理；本页不录音、不上传画面，也不做身份识别。我可以随时关闭摄像头。", "I understand: camera frames are processed locally by the browser; this page does not record audio, upload frames or identify people. I can stop the camera at any time."))
  );
  const deviceSelect = h("select", {
    class: "input",
    "aria-label": L("选择摄像头", "Choose camera"),
    onchange: () => changeDevice(deviceSelect.value),
  });
  const deviceBtn = button("", { iconName: "refresh", variant: "btn btn-sm", title: L("刷新摄像头列表", "Refresh camera list"), onClick: () => refreshDevices({ force: true }) });
  /*
   * 采集分辨率。640×480 下眼宽只有 ~20 px、上下眼睑关键点重合，垂直眼动没有信息；
   * FHD 摄像头 1080p 下实测仍是 30 fps，所以默认 fhd，机器吃力再降。
   */
  const RES_OPTIONS = [
    ["fhd", L("1080p（推荐，眼部细节最多）", "1080p (recommended, most eye detail)")],
    ["hd", L("720p", "720p")],
    ["sd", L("480p（最省电，上下不灵敏）", "480p (lightest, poor up/down)")],
  ];
  const resSelect = h("select", {
    class: "input",
    "aria-label": L("摄像头分辨率", "Camera resolution"),
    onchange: () => changeResolution(resSelect.value),
  }, ...RES_OPTIONS.map(([value, text]) => h("option", { value, text })));
  resSelect.value = getSettings().cameraResolution || "fhd";
  resSelect.disabled = !!state.camera;
  const startBtn = button(L("启动摄像头", "Start camera"), { iconName: "camera", variant: "btn btn-primary", onClick: startCamera });
  const stopBtn = button(L("关闭摄像头", "Stop camera"), { iconName: "stop", variant: "btn", onClick: stopCamera });
  const statusText = h("p", { class: "hint" });

  step.body.append(
    frame,
    h("div", { class: "toolbar-row" }, deviceSelect, deviceBtn, resSelect, h("span", { class: "spacer" }), startBtn, stopBtn),
    consentLabel,
    statusText
  );
  refs.resolutionSelect = resSelect;
  refs.video = video;
  refs.placeholder = placeholder;
  refs.cameraBadge = badge;
  refs.cameraBadgeText = badgeText;
  refs.deviceSelect = deviceSelect;
  refs.cameraStart = startBtn;
  refs.cameraStop = stopBtn;
  refs.cameraStatus = statusText;
  refs.consent = consent;
  return step;
}

function buildCalibrationStep() {
  const step = stepCard(2, L("输入方式与校准", "Input mode and calibration"), L("先校准，再测试，最后才考虑点击。", "Calibrate, test, then consider clicks."), "calibration");
  const modeWrap = h("div", { class: "calib-options three" });
  refs.modeButtons = {};
  for (const mode of ["pupil", "head", "hybrid"]) {
    const meta = MODE_META[mode];
    const btn = h("button", {
      type: "button",
      class: "calib-option",
      "aria-pressed": "false",
      onclick: () => {
        if (state.inputMode === mode) return;
        stopControl({ reason: "input-mode-change", quiet: true });
        cancelCalibration("input-mode-change", { quiet: true });
        cancelPrecision("input-mode-change", { quiet: true });
        state.inputMode = mode;
        setSetting("gazeMode", mode);
        state.precision = null;
        renderCalibration();
        renderSteps();
        renderControl();
        toast(L("输入方式已切换；如果与已保存模型不一致，请重新校准。", "Input mode changed. If it differs from the saved model, recalibrate."), { type: "info" });
      },
    },
      h("strong", {}, icon(mode === "head" ? "activity" : mode === "pupil" ? "eye" : "target", 17), L(meta.zh, meta.en)),
      h("span", { text: L(meta.zhDesc, meta.enDesc) })
    );
    refs.modeButtons[mode] = btn;
    modeWrap.appendChild(btn);
  }
  const calibBtn = button(L("开始两步校准", "Start 2-step calibration"), { iconName: "target", variant: "btn btn-primary", onClick: startCalibration });
  const precisionBtn = button(L("第 2 步：精度测试", "Step 2: precision test"), { iconName: "crosshair", variant: "btn", onClick: () => startPrecisionTest({ autoStart: true }) });
  const freeBtn = button(L("免校准试用", "Calibration-free trial"), { iconName: "eye", variant: "btn", onClick: startFreeGazeTrial });
  const gradeBox = h("div", { class: "grade-box", hidden: true });
  const savedText = h("p", { class: "hint" });
  const screenNote = h("div", { class: "note note-warn" });

  step.body.append(
    modeWrap,
    h("div", { class: "row", style: { flexWrap: "wrap" } }, calibBtn, precisionBtn, freeBtn),
    gradeBox,
    savedText,
    screenNote
  );
  refs.calibBtn = calibBtn;
  refs.precisionBtn = precisionBtn;
  refs.gradeBox = gradeBox;
  refs.savedText = savedText;
  refs.screenNote = screenNote;
  return step;
}

function buildPractice() {
  const countText = h("strong", { text: "0" });
  const targets = [
    {
      key: "hello",
      zh: "朗读：你好",
      en: "Speak: hello",
      run: () => speak(L("你好。", "Hello.")),
    },
    {
      key: "help",
      zh: "朗读：我需要帮助",
      en: "Speak: I need help",
      run: () => speak(L("我需要帮助。", "I need help.")),
    },
    {
      key: "thanks",
      zh: "朗读：谢谢",
      en: "Speak: thank you",
      run: () => speak(L("谢谢。", "Thank you.")),
    },
    {
      key: "count",
      zh: "计数器 +1",
      en: "Counter +1",
      run: () => {
        state.practiceCount += 1;
        countText.textContent = String(state.practiceCount);
      },
    },
  ];
  const grid = h("div", { class: "practice-grid" });
  targets.forEach((target) => {
    const btn = h("button", {
      type: "button",
      class: "practice-target",
      "data-gaze-target": "true",
      "data-gaze-key": target.key,
      onclick: () => {
        target.run();
        if (target.key !== "count") {
          state.practiceCount += 1;
          countText.textContent = String(state.practiceCount);
          toast(L("练习目标已触发。", "Practice target fired."), { type: "ok", duration: 1600 });
        }
      },
    }, h("strong", { text: L(target.zh, target.en) }), h("span", { text: L("可用视线停留激活", "Dwell to activate") }));
    grid.appendChild(btn);
  });
  return h("div", {},
    h("div", { class: "board-meta" }, h("span", {}, L("练习场只在本页生效，不会触碰系统桌面。", "The arena only affects this page; it never touches the system desktop.")), h("span", {}, L("触发次数 ", "Fired "), countText)),
    grid
  );
}

function buildControlStep() {
  const step = stepCard(3, L("安全地开始控制", "Start control safely"), L("先移动；点击必须单独解锁，并有租约。", "Move first; clicks need separate arming and a lease."), "control");
  const startBtn = button(L("开始移动控制", "Start movement"), { iconName: "play", variant: "btn btn-primary", onClick: startControl });
  const stopBtn = button(L("停止移动", "Stop movement"), { iconName: "stop", variant: "btn", onClick: () => stopControl({ reason: "user" }) });
  const armBtn = button(L("启用点击（3 分钟）", "Arm clicks (3 min)"), { iconName: "unlock", variant: "btn btn-danger", onClick: armClicks });
  const mapping = h("p", { class: "hint" });
  const gate = h("div", { class: "note note-warn" });
  const practice = buildPractice();

  step.body.append(
    gate,
    mapping,
    h("div", { class: "row", style: { flexWrap: "wrap" } }, startBtn, stopBtn, armBtn),
    h("div", { class: "divider" }),
    h("h4", { style: { margin: "0 0 4px" }, text: L("网页内练习场", "In-page practice arena") }),
    practice
  );
  refs.startBtn = startBtn;
  refs.stopBtn = stopBtn;
  refs.armBtn = armBtn;
  refs.mappingText = mapping;
  refs.controlGate = gate;
  return step;
}

function buildAside() {
  const cameraState = h("strong", { text: "—" });
  const bridgeStateText = h("strong", { text: "—" });
  const controlState = h("strong", { text: "—" });
  const clickState = h("strong", { text: "—" });
  const summary = h("div", { class: "card" },
    h("h3", { text: L("当前会话", "This session") }),
    h("ul", { class: "aside-status" },
      h("li", {}, h("span", { text: L("摄像头", "Camera") }), cameraState),
      h("li", {}, h("span", { text: L("桥接", "Bridge") }), bridgeStateText),
      h("li", {}, h("span", { text: L("控制", "Control") }), controlState),
      h("li", {}, h("span", { text: L("点击", "Clicks") }), clickState)
    ),
    button(L("立即停止一切", "Stop everything now"), { iconName: "power", variant: "btn btn-danger big-stop emergency-copy", onClick: emergencyStop }),
    h("p", { class: "hint", style: { marginTop: "10px" }, text: L("急停会关闭控制、点击和摄像头，并通知桥接释放光标。", "Stop closes control, clicks and the camera, and tells the bridge to release the cursor.") })
  );
  const safetyStates = {
    blink: h("span", { class: "s-state ok", text: "ON" }),
    drift: h("span", { class: "s-state ok", text: "ON" }),
    speed: h("span", { class: "s-state ok", text: "ON" }),
    watchdog: h("span", { class: "s-state ok", text: "ON" }),
    hotkey: h("span", { class: "s-state warn", text: "—" }),
  };
  const safety = h("div", { class: "card" },
    h("h3", { text: L("独立安全闸", "Independent safety gates") }),
    h("ul", { class: "safety-list" },
      h("li", { class: "safety-item" }, h("span", { class: "s-icon" }, icon("eye", 16)), h("div", {}, h("strong", { text: L("眨眼冻结", "Blink freeze") }), h("span", { text: L("停留进度清零", "Dwell resets") })), safetyStates.blink),
      h("li", { class: "safety-item" }, h("span", { class: "s-icon" }, icon("target", 16)), h("div", {}, h("strong", { text: L("越界锁定", "Range lock") }), h("span", { text: L("特征越界即冻结", "Freeze outside envelope") })), safetyStates.drift),
      h("li", { class: "safety-item" }, h("span", { class: "s-icon" }, icon("speed", 16)), h("div", {}, h("strong", { text: L("双重限速", "Double speed cap") }), h("span", { text: L("页面 + 桥接各自限速", "Page + bridge caps") })), safetyStates.speed),
      h("li", { class: "safety-item" }, h("span", { class: "s-icon" }, icon("heart", 16)), h("div", {}, h("strong", { text: L("心跳看门狗", "Heartbeat watchdog") }), h("span", { text: L("1.9 秒无心跳释放", "Release after 1.9 s") })), safetyStates.watchdog),
      h("li", { class: "safety-item" }, h("span", { class: "s-icon" }, icon("keyboard", 16)), h("div", {}, h("strong", { text: L("全局急停", "Global stop") }), h("span", { text: "Ctrl+Alt+Q / Ctrl+Alt+F9" })), safetyStates.hotkey)
    )
  );
  const boundary = h("div", { class: "card tip-card" },
    h("h4", {}, icon("info", 16), L("浏览器边界", "Browser boundary")),
    h("p", { text: L("真实桌面控制要求本页保持可见。切到其他标签、最小化或被完全遮挡时，浏览器会暂停画面，页面会主动停止控制。请把本窗口留在屏幕一侧。", "Real desktop control requires this page to stay visible. When you switch tabs, minimise or fully cover it, the browser pauses the frames and the page stops control. Keep this window at the side of the screen.") })
  );
  const links = h("div", { class: "aside-links" },
    h("a", { class: "aside-link", href: "#/help" }, h("span", { class: "aside-icon" }, icon("shield", 18)), h("span", {}, L("安全与校准说明", "Safety & calibration"), h("span", { class: "sub", text: L("逐项解释每个闸", "Every gate explained") }))),
    h("a", { class: "aside-link", href: "#/workspace" }, h("span", { class: "aside-icon" }, icon("mic", 18)), h("span", {}, L("切换短语沟通", "Go to phrase board"), h("span", { class: "sub", text: L("不启动摄像头也可用", "Works without a camera") })))
  );
  refs.asideCamera = cameraState;
  refs.asideBridge = bridgeStateText;
  refs.asideControl = controlState;
  refs.asideClick = clickState;
  refs.asideHotkey = safetyStates.hotkey;
  const advanced = h("details", { class: "fold-card desktop-advanced", "data-disclosure": "desktop-advanced" },
    h("summary", {}, L("高级设置与状态", "Advanced settings and state"), h("span", { class: "fold-hint" }, icon("settings", 16), L("按需展开", "Expand when needed"))),
    h("div", { class: "fold-body desktop-advanced-body" }, summary, buildDwellPanel(), safety, boundary, links)
  );
  return [advanced];
}

let dwell = loadDwell();

function loadDwell() {
  const p = store.get("dwell", null);
  if (p && Number.isFinite(p.targetMs)) return { ...createProfile(p.targetMs), ...p, window: Array.isArray(p.window) ? p.window : [] };
  return createProfile(getSettings().dwellMs);
}
function saveDwell() { store.set("dwell", dwell); }
function effectiveDwellMs() { return dwell.enabled ? dwell.targetMs : getSettings().dwellMs; }
function applyDwell() {
  state.control?.pipeline.setOptions({ dwellMs: effectiveDwellMs() });
  syncDesktopShell();
}
function recordDwell(kind) {
  const r = observe(dwell, kind);
  dwell = r.profile;
  if (r.changed) { saveDwell(); applyDwell(); }
}
function buildDwellPanel() {
  const auto = h("input", { type: "checkbox", id: "dwell-auto", checked: dwell.enabled ? true : null });
  const range = h("input", { type: "range", id: "dwell-range", min: DWELL_MIN, max: DWELL_MAX, step: 10, value: effectiveDwellMs(), disabled: dwell.enabled ? true : null });
  const readout = h("strong", { class: "mono", text: `${(effectiveDwellMs() / 1000).toFixed(2)}s` });
  const paint = () => { range.value = effectiveDwellMs(); range.disabled = dwell.enabled; readout.textContent = `${(effectiveDwellMs() / 1000).toFixed(2)}s`; };
  auto.addEventListener("change", () => {
    dwell = setEnabled(dwell, auto.checked);
    if (!dwell.enabled) setSetting("dwellMs", dwell.targetMs);
    saveDwell(); paint(); applyDwell();
  });
  range.addEventListener("input", () => {
    const v = clampDwell(range.value);
    dwell = { ...dwell, targetMs: v };
    if (!dwell.enabled) setSetting("dwellMs", v);
    saveDwell(); paint(); applyDwell();
  });
  const reset = h("button", { type: "button", id: "dwell-reset", class: "btn btn-sm btn-ghost", onclick: () => { dwell = resetProfile(); setSetting("dwellMs", dwell.targetMs); saveDwell(); paint(); applyDwell(); } }, L("恢复默认", "Reset"));
  return h("div", { class: "card", id: "dwell-settings" },
    h("h3", { text: L("停留与智能", "Dwell & intelligence") }),
    h("label", { class: "dwell-auto-row" }, auto, h("span", { text: L("自动停留（按近期表现微调）", "Adaptive dwell (tuned by recent performance)") })),
    h("div", { class: "dwell-range-row" }, range, readout),
    reset,
    h("p", { class: "hint", text: L("范围 0.55–1.4 秒。眨眼冻结、越界锁定与点击默认关闭始终优先。", "Range 0.55–1.4 s. Blink freeze, range lock and clicks-off always take priority.") })
  );
}

let desktopStateLine = null;

function syncDesktopShell() {
  if (desktopStateLine) {
    const d = describeState({
      route: "desktop",
      camera: state.camera ? "ready" : state.cameraBusy ? "starting" : state.cameraStage === "error" ? "error" : state.cameraStage === "camera-ended" ? "ended" : "idle",
      calibration: currentModel() ? "current" : "none",
      bridge: state.bridge.online ? "online" : "offline",
      safety: state.control?.clickUntil > Date.now() ? "armed" : "off",
      hidden: document.hidden,
    });
    desktopStateLine.dataset.tone = d.tone;
    desktopStateLine.querySelector("span").textContent = L(d.zh, d.en);
  }
  const model = currentModel();
  updateSpine({
    camera: state.camera ? { tone: "ok", label: L("就绪", "Ready"), value: `${state.fps || 0} fps` } : state.cameraBusy ? { tone: "brand", label: L("启动中", "Starting"), value: L("摄像头", "Camera") } : { tone: "quiet", label: L("未启动", "Off"), value: L("摄像头", "Camera") },
    calibration: model ? { tone: "ok", label: L("已校准", "Calibrated"), value: `${model.n || 9} pt` } : { tone: "warn", label: L("未校准", "Not calibrated"), value: L("9 点", "9-pt") },
    dwell: { tone: "brand", label: dwell.enabled ? L("自动", "Auto") : L("手动", "Manual"), value: `${(effectiveDwellMs() / 1000).toFixed(2)}s` },
    bridge: state.bridge.online ? { tone: "ok", label: L("在线", "Online"), value: state.bridge.health?.dryRun ? L("干跑", "Dry run") : L("控制", "Control") } : { tone: "quiet", label: L("离线", "Offline"), value: "127.0.0.1" },
    safety: state.control?.clickUntil > Date.now() ? { tone: "warn", label: L("点击已解锁", "Clicks armed"), value: L("限时", "Leased") } : { tone: "ok", label: L("点击关闭", "Clicks off"), value: L("急停可用", "Stop ready") },
  });
}

function renderStatus() {
  if (!refs.statusChips) return;
  const cam = refs.statusChips.camera;
  const cameraOn = !!state.camera;
  cam.className = `chip status-chip ${cameraOn ? "chip-ok" : "chip-quiet"}`;
  cam.replaceChildren(h("span", { class: `dot ${cameraOn ? "ok" : ""}`.trim() }), document.createTextNode(cameraOn ? L("摄像头就绪", "Camera ready") : L("摄像头关闭", "Camera off")));

  const br = refs.statusChips.bridge;
  const bridgeOk = state.bridge.online && state.bridge.paired;
  br.className = `chip status-chip ${bridgeOk ? "chip-ok" : state.bridge.online ? "chip-warn" : "chip-quiet"}`;
  br.replaceChildren(h("span", { class: `dot ${bridgeOk ? "ok" : state.bridge.online ? "warn" : ""}`.trim() }), document.createTextNode(bridgeOk ? L("桥接已配对", "Bridge paired") : state.bridge.online ? L("桥接待配对", "Bridge unpaired") : L("桥接离线", "Bridge offline")));

  const ct = refs.statusChips.control;
  const active = !!state.control;
  ct.className = `chip status-chip ${active ? "chip-brand" : "chip-quiet"}`;
  ct.replaceChildren(h("span", { class: `dot ${active ? "brand" : ""}`.trim() }), document.createTextNode(active ? L("控制中", "Control active") : L("未控制", "Idle")));

  const cl = refs.statusChips.click;
  const left = state.control?.clickUntil ? Math.max(0, (state.control.clickUntil - Date.now()) / 1000) : 0;
  cl.className = `chip status-chip ${left > 0 ? "chip-warn" : "chip-quiet"}`;
  cl.replaceChildren(h("span", { class: `dot ${left > 0 ? "warn" : ""}`.trim() }), document.createTextNode(left > 0 ? L(`点击 ${clock(left)}`, `Clicks ${clock(left)}`) : L("点击关闭", "Clicks off")));
  syncDesktopShell();
}

function renderQuickConnect() {
  if (!refs.quickState || !refs.quickButton || !refs.quickCard) return;
  const tone = state.quick.tone;
  let message = state.quick.message || quickIdleMessage();
  if (tone === "ok") {
    if (state.control) message = L("桌面移动控制正在运行；点击仍保持关闭。", "Desktop movement control is running; clicks remain off.");
    else if (!state.camera) message = L("桌面已就绪，点击和文字输入仍关闭。下一步：启动摄像头。", "Desktop is ready; clicks and typing remain off. Next: start the camera.");
    else if (!modelMatches()) message = L("桌面与摄像头已就绪。下一步：完成匹配的校准。", "Desktop and camera are ready. Next: complete matching calibration.");
    else message = L("桌面、摄像头与校准已就绪。下一步：开始移动。", "Desktop, camera, and calibration are ready. Next: start movement.");
  }
  refs.quickState.dataset.tone = tone;
  refs.quickState.textContent = message;
  const busy = tone === "pending";
  refs.quickCard.setAttribute("aria-busy", busy ? "true" : "false");
  refs.quickButton.disabled = busy || !!state.control || !!controlStart;
  refs.quickButton.replaceChildren(
    icon(busy ? "refresh" : "link", 16),
    busy
      ? L("正在准备桌面…", "Preparing desktop…")
      : tone === "ok"
        ? L("重新连接桌面", "Reconnect desktop")
        : tone === "error"
          ? L("重试一键连接", "Retry one-click connection")
          : L("一键连接桌面", "Connect desktop in one click")
  );
}

function renderBridge() {
  if (!refs.bridgeOnline) return;
  refs.bridgeOnline.textContent = !state.bridge.local
    ? L("需要本机 HTTP", "Local HTTP required")
    : state.bridge.online
      ? L("在线", "Online")
      : L("离线", "Offline");
  refs.bridgeScreen.textContent = state.bridge.state?.screen
    ? `${state.bridge.state.screen.width} × ${state.bridge.state.screen.height}`
    : state.bridge.health?.screen
      ? `${state.bridge.health.screen.width} × ${state.bridge.health.screen.height}`
      : "—";
  const hot = state.bridge.health?.hotkeyReady ?? state.bridge.state?.hotkeyReady;
  refs.bridgeHotkey.textContent = hot === true ? "Ctrl+Alt+Q" : hot === false ? L("不可用", "Unavailable") : "—";
  const dry = state.bridge.health?.dryRun ?? state.bridge.state?.dryRun;
  refs.bridgeMode.textContent = dry === true ? L("干跑（不移动）", "Dry run (no move)") : dry === false ? L("真实输出", "Live output") : "—";
  refs.bridgeVersion.textContent = Number.isFinite(state.bridge.state?.sessionVersion) ? String(state.bridge.state.sessionVersion) : "—";
  if (!state.bridge.local) {
    refs.bridgeNote.hidden = false;
    refs.bridgeNote.replaceChildren(icon("warn", 18), h("span", { text: state.bridge.reason }));
  } else if (!state.bridge.online) {
    refs.bridgeNote.hidden = false;
    refs.bridgeNote.replaceChildren(icon("cloudOff", 18), h("span", { text: state.bridge.message || L("无法连接桥接（8898）。网站服务会自动启动它，请稍等 2 秒后刷新重试；仍失败就双击 start_all.bat。", "Cannot reach the bridge on 8898. The site server starts it automatically; wait 2 seconds and reload. If it still fails, double-click start_all.bat.") }));
  } else if (state.bridge.message) {
    refs.bridgeNote.hidden = false;
    refs.bridgeNote.replaceChildren(icon("info", 18), h("span", { text: state.bridge.message }));
  } else {
    refs.bridgeNote.hidden = true;
  }
  refs.pairBtn.disabled = !state.bridge.online;
  if (refs.asideBridge) {
    refs.asideBridge.textContent = state.bridge.paired ? L("已配对", "Paired") : state.bridge.online ? L("待配对", "Unpaired") : L("离线", "Offline");
  }
  if (refs.asideHotkey) {
    refs.asideHotkey.textContent = hot === false ? L("不可用", "Off") : "HOTKEY";
    refs.asideHotkey.className = `s-state ${hot === false ? "warn" : "ok"}`;
  }
  if (state.control && state.bridge.health?.hotkeyReady === false) {
    // Clicks will be refused by the bridge; leave the page arm button visible
    // so the bridge can explain rather than silently hiding the control.
  }
}

function renderCamera() {
  if (!refs.cameraStart) return;
  refs.cameraStart.disabled = state.cameraBusy || !!state.camera || !refs.consent?.checked;
  refs.cameraStop.disabled = !state.camera && !state.cameraBusy;
  refs.deviceSelect.disabled = !!state.camera || state.cameraBusy;
  if (refs.resolutionSelect) refs.resolutionSelect.disabled = !!state.camera || state.cameraBusy;
  refs.placeholder.hidden = !!state.camera;
  const live = !!state.camera;
  refs.cameraBadgeText.textContent = live ? `LIVE · ${Math.round(state.fps || 0)} FPS` : (state.cameraStage === "error" ? L("错误", "Error") : L("待启动", "Off"));
  const dot = refs.cameraBadge.querySelector(".dot");
  if (dot) dot.className = `dot ${live ? "ok" : state.cameraStage === "error" ? "danger" : ""}`.trim();
  refs.cameraStatus.textContent = state.cameraMessage || (live ? L("摄像头已就绪。", "Camera ready.") : L("启动后才会请求权限。", "Permission is requested only on start."));
  if (refs.asideCamera) {
    refs.asideCamera.textContent = live ? L("就绪", "Ready") : state.cameraStage === "error" ? L("错误", "Error") : L("关闭", "Off");
  }
}

function renderHealthNote() {
  const card = refs.step3?.card;
  if (!card) return;
  let note = card.querySelector(".calib-health");
  if (!state.healthHint) { note?.remove(); return; }
  if (!note) { note = h("div", { class: "calib-health note note-warn" }); card.appendChild(note); }
  const pct = Math.round((state.healthHint.ratio || 0) * 100);
  note.replaceChildren(
    icon("warn", 18),
    h("span", { text: L(`近期 ${pct}% 的帧被拒绝，校准可能已漂移。建议重新校准。`, `${pct}% of recent frames were rejected; calibration may have drifted. Recalibrate.`) }),
    h("button", { type: "button", class: "btn btn-sm", onclick: () => startCalibration() }, L("重新校准", "Recalibrate")),
    h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: () => { store.set("hints.calibUntil", Date.now() + SNOOZE_MS); state.healthHint = null; renderHealthNote(); } }, L("稍后", "Later"))
  );
}

function renderCalibration() {
  if (!refs.calibBtn) return;
  for (const [mode, btn] of Object.entries(refs.modeButtons || {})) {
    btn.setAttribute("aria-pressed", state.inputMode === mode ? "true" : "false");
  }
  const model = currentModel();
  const ok = modelMatches(model);
  refs.calibBtn.disabled = !state.camera;
  refs.precisionBtn.disabled = !state.camera || !ok;
  const space = spaceForMode();
  if (model) {
    const grade = model.grade;
    refs.gradeBox.hidden = false;
    const score = formatSigned(pxLabel(model.error?.looMeanPx, space));
    const tone = gradeTone(grade);
    refs.gradeBox.replaceChildren(
      h("div", { class: `grade-score ${tone === "ok" ? "ok" : tone === "warn" ? "warn" : "bad"}`, text: score }),
      h("div", { class: "grade-copy" },
        h("strong", { text: `${L("已保存模型", "Saved model")} · ${inputModeLabel(model.inputMode, document.documentElement.lang === "en")}` }),
        h("p", { text: L(`留一平均 ${Math.round(pxLabel(model.error?.looMeanPx, space) || 0)} px · P90 ${Math.round(pxLabel(model.error?.looP90Px, space) || 0)} px · ${model.n} 点 · ${grade.label}`, `LOO mean ${Math.round(pxLabel(model.error?.looMeanPx, space) || 0)} px · P90 ${Math.round(pxLabel(model.error?.looP90Px, space) || 0)} px · ${model.n} points · ${grade.enLabel}`) })
      )
    );
    if (!ok) {
      refs.savedText.textContent = L(`已保存的是${inputModeLabel(model.inputMode)}模型，与当前输入方式不一致，请重新校准。`, `The saved model is ${inputModeLabel(model.inputMode, true)}, which does not match the current input mode. Recalibrate.`);
      refs.savedText.style.color = "var(--amber)";
    } else {
      refs.savedText.textContent = state.precision
        ? L(`精度测试：${formatSigned(pxLabel(state.precision.mean, space))} · ${state.precision.grade.label}`, `Precision test: ${formatSigned(pxLabel(state.precision.mean, space))} · ${state.precision.grade.enLabel}`)
        : L("已校准，但本会话尚未做精度测试；点击将保持关闭。", "Calibrated, but no precision test yet this session; clicks stay off.");
      refs.savedText.style.color = "";
    }
  } else {
    refs.gradeBox.hidden = true;
    refs.savedText.textContent = L("尚未保存此映射空间的校准。", "No calibration saved for this mapping space yet.");
    refs.savedText.style.color = "";
  }
  const multi = window.screen?.isExtended;
  const screenText = space === "screen"
    ? L(`目标屏幕：${window.screen.width} × ${window.screen.height}。桌面控制映射主显示器；校准会优先全屏，进不去也会在窗口里采（窗口越大越准）。${multi ? " 检测到多显示器：请先把本窗口移到主显示器。" : ""}`, `Target screen: ${window.screen.width} × ${window.screen.height}. Desktop control maps the primary display; calibration prefers fullscreen but also works inside the window (bigger window = better accuracy).${multi ? " Multiple displays detected: move this window to the primary display first." : ""}`)
    : L(`目标区域：当前浏览器窗口 ${window.innerWidth} × ${window.innerHeight}。网页模式只在本页移动与点击。`, `Target area: current browser viewport ${window.innerWidth} × ${window.innerHeight}. Web mode moves and clicks only inside this page.`);
  refs.screenNote.replaceChildren(icon("info", 18), h("span", { text: screenText }));
  renderHealthNote();
}

function renderControl() {
  if (!refs.startBtn) return;
  if (refs.page) refs.page.dataset.surface = state.mode;
  if (refs.surfaceCopy) {
    refs.surfaceCopy.textContent = state.mode === "desktop"
      ? L("当前选择：Windows 桌面。点击“一键连接桌面”准备桥接，下一步启动摄像头。", "Current surface: Windows desktop. Select Connect desktop in one click to prepare the bridge, then start the camera.")
      : L("当前选择：本页练习。只控制浏览器内目标，也可以随时切换到 Windows 桌面。", "Current surface: in-page practice. Control only targets inside this page, or switch to Windows desktop at any time.");
  }
  const space = spaceForMode();
  const model = currentModel();
  const ok = modelMatches(model);
  const running = !!state.control;
  refs.startBtn.disabled = running || !!controlStart || !!captureStart || !!state.calib || !!state.precisionTest || !state.camera || !ok;
  refs.stopBtn.disabled = !running && (!controlStart || controlStart.cancelled);
  const armed = !!state.control?.clickUntil;
  refs.armBtn.disabled = !running || armed;
  refs.armBtn.textContent = "";
  refs.armBtn.append(icon("unlock", 16), L("启用点击（3 分钟）", "Arm clicks (3 min)"));
  refs.mappingText.textContent = space === "screen"
    ? L("映射：整块主显示器 → Windows 光标。本页必须保持可见；页面隐藏时控制会自动停止。", "Mapping: primary display → Windows cursor. This page must stay visible; control stops automatically when hidden.")
    : L("映射：当前页面视口 → 页内视线光标。点击只作用于标记过的练习目标。", "Mapping: current page viewport → in-page gaze cursor. Clicks only affect marked practice targets.");
  let gateText = "";
  if (!state.camera) gateText = L("先启动摄像头。", "Start the camera first.");
  else if (!ok) gateText = L("先完成与当前输入方式一致的校准。", "Complete calibration that matches the current input mode.");
  else if (space === "screen" && !(state.bridge.online && state.bridge.paired)) gateText = L("桌面模式需要桥接在线并配对；也可以先用本页练习。", "Desktop mode needs an online, paired bridge; you can use in-page practice first.");
  else if (model?.grade?.key === "poor") gateText = L("校准评级为“精度不足”：可以试移动，但点击会被拒绝。", "Calibration is “Not precise enough”: you may try movement, but clicks will be refused.");
  else if (!precisionValidFor(space)) gateText = L("移动可以开始；启用点击前还需要 5 点精度测试。", "Movement can start; a 5-point precision test is required before clicks.");
  else gateText = L("校准与精度测试均已就绪。点击仍需单独确认。", "Calibration and precision test are ready. Clicks still need separate confirmation.");
  refs.controlGate.hidden = !gateText;
  refs.controlGate.replaceChildren(icon(model?.grade?.key === "poor" ? "warn" : "info", 18), h("span", { text: gateText }));
  if (refs.asideControl) refs.asideControl.textContent = running ? L("运行中", "Active") : L("空闲", "Idle");
  if (refs.asideClick) {
    const left = state.control?.clickUntil ? Math.max(0, (state.control.clickUntil - Date.now()) / 1000) : 0;
    refs.asideClick.textContent = left > 0 ? L(`已解锁 ${clock(left)}`, `Armed ${clock(left)}`) : L("关闭", "Off");
  }
}

function setStepVisibility(step, active) {
  const shouldOpen = step.manualOpen ?? !!active;
  step.body.hidden = !shouldOpen;
  step.toggle.setAttribute("aria-expanded", shouldOpen ? "true" : "false");
  const title = step.card.querySelector(".step-head-copy h3").textContent;
  step.toggle.setAttribute("aria-label", shouldOpen ? L(`收起${title}`, `Collapse ${title}`) : L(`展开${title}`, `Expand ${title}`));
}

function renderSteps() {
  if (!refs.step1) return;
  const model = currentModel();
  const ok = modelMatches(model);
  const bridgeReady = state.bridge.online && state.bridge.paired;
  const cameraReady = !!state.camera;
  const controlReady = cameraReady && ok && (state.mode === "web" || bridgeReady);
  const precisionReady = precisionValidFor(spaceForMode());
  let activeKey = "camera";
  if (state.calib || state.precisionTest) activeKey = "calibration";
  else if (cameraReady && !ok) activeKey = "calibration";
  else if (controlReady) activeKey = "control";

  if (activeKey !== lastActiveStep) {
    for (const step of [refs.step2, refs.step3, refs.step4]) step.manualOpen = null;
    lastActiveStep = activeKey;
  }
  setStepVisibility(refs.step1, false);
  for (const step of [refs.step2, refs.step3, refs.step4]) setStepVisibility(step, step.card.dataset.step === activeKey);
  if (state.mode === "desktop") {
    setStep(refs.step1.card, refs.step1.chip, bridgeReady
      ? { label: L("已连接", "Connected"), tone: "ok", done: true, toggle: refs.step1.toggle }
      : { label: L("按需展开", "Expand if needed"), tone: "quiet", toggle: refs.step1.toggle });
  } else {
    setStep(refs.step1.card, refs.step1.chip, { label: L("可选", "Optional"), tone: "quiet", done: bridgeReady, toggle: refs.step1.toggle });
  }
  setStep(refs.step2.card, refs.step2.chip, cameraReady
    ? { label: L("就绪", "Ready"), tone: "ok", done: true, toggle: refs.step2.toggle }
    : { label: L("待启动", "Pending"), tone: "warn", active: activeKey === "camera", toggle: refs.step2.toggle });
  setStep(refs.step3.card, refs.step3.chip, ok
    ? precisionReady
      ? { label: L("已测试", "Tested"), tone: "ok", done: true, toggle: refs.step3.toggle }
      : state.precision
        ? { label: L("需重测", "Retest"), tone: "warn", toggle: refs.step3.toggle }
        : { label: L("已校准", "Calibrated"), tone: "ok", done: true, toggle: refs.step3.toggle }
    : cameraReady
      ? { label: L("需校准", "Calibrate"), tone: "warn", active: activeKey === "calibration", toggle: refs.step3.toggle }
      : { label: L("待校准", "Pending"), tone: "quiet", toggle: refs.step3.toggle });
  setStep(refs.step4.card, refs.step4.chip, state.control
    ? { label: L("控制中", "Active"), tone: "ok", active: true, toggle: refs.step4.toggle }
    : controlReady
      ? { label: L("可开始", "Ready"), tone: "ok", active: activeKey === "control", toggle: refs.step4.toggle }
      : { label: L("未开始", "Pending"), tone: "quiet", toggle: refs.step4.toggle });
}

function renderAll() {
  renderQuickConnect();
  renderStatus();
  renderBridge();
  renderCamera();
  renderCalibration();
  renderControl();
  renderSteps();
}

export function mount(root, { variant = "desktop", showHeading = true, onSharedSession = null, onEmergencyStop = null } = {}) {
  cancelQuickConnect();
  releasePreparedSession("page-mount");
  mounted = true;
  const settings = getSettings();
  state.hostVariant = variant === "browser" ? "browser" : "desktop";
  sharedSessionListener = state.hostVariant === "browser" && typeof onSharedSession === "function" ? onSharedSession : null;
  sharedEmergencyListener = state.hostVariant === "browser" && typeof onEmergencyStop === "function" ? onEmergencyStop : null;
  state.mode = variant === "browser" ? "desktop" : settings.screenMode === "desktop" ? "desktop" : "web";
  const existing = currentModel();
  // Honour the input mode the user last picked. It was written to
  // settings.gazeMode but never read back, so a reload silently reverted.
  state.inputMode = existing?.inputMode || (MODE_META[settings.gazeMode] ? settings.gazeMode : "pupil");
  state.camera = null;
  state.cameraSession += 1;
  state.cameraStage = null;
  state.cameraMessage = "";
  state.control = null;
  state.calib = null;
  state.precisionTest = null;
  state.precision = null;
  state.practiceCount = 0;
  state.fps = 0;
  state.lastFrameAt = 0;
  state.healthHint = null;
  state.bridge = { online: false, local: false, reason: "", health: null, state: null, paired: false, fetching: false, message: "" };
  state.quick = { tone: "idle", message: "" };
  refs = {};
  devicesRequested = false;
  lastActiveStep = null;

  const disposeActions = registerActions([
    { id: "desktop.start-camera", zh: "启动摄像头", en: "Start camera", aliases: ["camera", "摄像头"], isEnabled: () => !state.camera && !state.cameraBusy, reason: () => state.camera ? L("摄像头已启动", "Camera already on") : L("正在启动", "Starting"), run: () => startCamera() },
    { id: "desktop.stop-camera", zh: "关闭摄像头", en: "Stop camera", isEnabled: () => !!state.camera || state.cameraBusy, reason: () => L("摄像头未启动", "Camera is off"), run: () => stopCamera() },
    { id: "desktop.calibrate", zh: "两步校准", en: "2-step calibration", aliases: ["calibrate", "校准"], isEnabled: () => !!state.camera, reason: () => L("需要先启动摄像头", "Start the camera first"), run: () => startCalibration() },
    { id: "desktop.precision", zh: "精度测试", en: "Precision test", isEnabled: () => !!state.camera && modelMatches(), reason: () => L("需要先完成有效校准", "Complete a valid calibration first"), run: () => startPrecisionTest({ autoStart: true }) },
    { id: "desktop.start-control", zh: "开始移动", en: "Start movement", isEnabled: () => !!state.camera && !state.control, reason: () => state.control ? L("已在控制中", "Already controlling") : L("需要先启动摄像头", "Start the camera first"), run: () => startControl() },
    { id: "desktop.stop-control", zh: "停止移动", en: "Stop movement", isEnabled: () => !!state.control, reason: () => L("控制未开始", "Control not started"), run: () => stopControl({ quiet: false }) },
    { id: "desktop.panic", zh: "立即停止一切", en: "Stop everything now", aliases: ["panic", "急停"], run: () => emergencyStop() },
  ]);

  const page = h("div", { class: `wrap desktop-page${variant === "browser" ? " desktop-page-browser" : ""}` });
  page.dataset.surface = state.mode;
  refs.page = page;
  if (showHeading) {
    const emergency = h("button", { type: "button", class: "emergency-btn", onclick: emergencyStop }, icon("power", 20), L("立即停止", "Stop now"));
    page.appendChild(h("div", { class: "page-head" },
      h("div", { class: "page-head-main" },
        h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }, h("a", { href: "#/", text: L("首页", "Home") }), h("span", { text: "/" }), h("span", { text: L("桌面控制", "Desktop control") })),
        h("h1", { text: L("把一次注视变成一次操作", "Turn one look into one action") }),
        h("p", { class: "lede", text: L("先在本页跑通：摄像头、校准、停留点击，全程不碰系统。需要时再接上本地桥接，把光标交给整个 Windows 桌面。", "Get it working inside this page first: camera, calibration, dwell clicking, with no system permissions. Add the local bridge later when you want the cursor to reach the whole Windows desktop.") })
      ),
      h("div", { class: "page-actions" },
        h("a", { class: "btn", href: "#/demo" }, icon("play", 16), L("60 秒演示", "60s demo")),
        h("a", { class: "btn", href: "#/workspace" }, icon("mic", 16), L("短语沟通", "Phrases")),
        emergency
      )
    ));
  }

  desktopStateLine = h("p", { class: "state-line", dataset: { tone: "idle" } }, icon("info", 16), h("span"));
  page.appendChild(desktopStateLine);

  const chips = {
    camera: h("span", { class: "chip status-chip chip-quiet" }),
    bridge: h("span", { class: "chip status-chip chip-quiet" }),
    control: h("span", { class: "chip status-chip chip-quiet" }),
    click: h("span", { class: "chip status-chip chip-quiet" }),
  };
  refs.statusChips = chips;
  page.appendChild(h("div", { class: "status-bar" },
    h("span", { class: "status-label" }, icon("activity", 15), L("本机状态", "Local status")),
    chips.camera, chips.bridge, chips.control, chips.click,
    h("span", { class: "status-spacer" }),
    h("span", { class: "hint", text: L("没有云端连接", "No cloud link") })
  ));

  refs.step1 = buildBridgeStep();
  refs.step2 = buildCameraStep();
  refs.step3 = buildCalibrationStep();
  refs.step4 = buildControlStep();
  const surfaceBar = buildSurfaceBar(variant);
  const desktopQuick = variant === "browser" ? null : buildDesktopQuick();
  const bridgeDisclosure = buildBridgeDisclosure(refs.step1);
  const asideNodes = buildAside();

  page.appendChild(h("div", { class: "desktop-layout" },
    h("div", { class: "desktop-main" },
      surfaceBar,
      desktopQuick,
      refs.step2.card,
      refs.step3.card,
      refs.step4.card
    ),
    h("aside", { class: "desktop-aside" }, bridgeDisclosure, ...asideNodes)
  ));
  root.appendChild(page);

  const onVisibility = () => {
    if (!document.hidden) {
      refreshBridge();
      renderAll();
      return;
    }
    cancelQuickConnect();
    if (state.hostVariant !== "browser") releasePreparedSession("page-hidden", { keepalive: true });
    stopCamera({ keepalive: true, preserveBridge: state.hostVariant === "browser" });
  };
  const onPageHide = () => {
    cancelQuickConnect();
    if (state.hostVariant !== "browser") releasePreparedSession("page-hide", { keepalive: true });
    stopCamera({ keepalive: true, preserveBridge: state.hostVariant === "browser" });
  };
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onPageHide);

  refreshBridge();
  pollTimer = setInterval(() => refreshBridge(), BRIDGE_POLL_MS);
  refreshDevices();
  renderAll();

  return () => {
    mounted = false;
    cancelQuickConnect();
    if (state.hostVariant !== "browser") releasePreparedSession("page-unmount", { keepalive: true });
    sharedSessionListener = null;
    sharedEmergencyListener = null;
    disposeActions();
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", onPageHide);
    clearInterval(pollTimer);
    pollTimer = 0;
    stopCamera({ keepalive: true, preserveBridge: state.hostVariant === "browser" });
    stopFreeGazeTrial("unmount");
    removeGhost();
    removeHud();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    desktopStateLine = null;
    refs = {};
  };
}





