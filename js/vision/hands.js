/* MediaPipe Hand Landmarker wrapper.
   Loads the local 21-point model and turns each hand into a compact,
   rotation-normalised vector used by the personal sign recogniser.
   Frames never leave the browser. */

import { L } from "../lib/i18n.js";

const MODEL_URL = new URL("../../mediapipe/hand_landmarker.task", import.meta.url).href;
const WASM_ROOT = new URL("../../mediapipe/wasm", import.meta.url).href;

export const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16],
  [13, 17], [17, 18], [18, 19], [19, 20],
  [0, 17],
];

export const FINGER_TIPS = [4, 8, 12, 16, 20];
export const FINGER_PIPS = [3, 6, 10, 14, 18];

let sdkPromise = null;
let sdkModule = null;

async function loadSdk(onStatus) {
  if (sdkModule) return sdkModule;
  if (!sdkPromise) {
    onStatus?.({ stage: "sdk", message: L("正在加载本地手部识别 SDK…", "Loading the local hand-tracking SDK…") });
    sdkPromise = import("../../mediapipe/vision_bundle.mjs").then((mod) => {
      sdkModule = mod;
      return mod;
    }).catch((err) => {
      sdkPromise = null;
      throw new Error(L("手部识别 SDK 加载失败：", "Hand-tracking SDK failed to load: ") + (err?.message || err));
    });
  }
  return sdkPromise;
}

async function preloadModel(onProgress) {
  try {
    const res = await fetch(MODEL_URL, { cache: "force-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get("content-length")) || 7_800_000;
    if (!res.body || !res.body.getReader) {
      await res.arrayBuffer();
      onProgress?.(1, total);
      return;
    }
    const reader = res.body.getReader();
    let received = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      onProgress?.(total ? Math.min(1, received / total) : 0, received);
    }
    onProgress?.(1, received);
  } catch {
    onProgress?.(-1, 0);
  }
}

function mid(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
}

function sub(a, b) {
  return { x: a.x - b.x, y: a.y - b.y, z: (a.z || 0) - (b.z || 0) };
}

function len(v) {
  return Math.hypot(v.x, v.y, v.z || 0);
}

function dist(a, b) {
  return len(sub(a, b));
}

function angleAt(a, b, c) {
  const v1 = sub(a, b);
  const v2 = sub(c, b);
  const n1 = len(v1);
  const n2 = len(v2);
  if (!n1 || !n2) return Math.PI;
  const dot = (v1.x * v2.x + v1.y * v2.y + (v1.z || 0) * (v2.z || 0)) / (n1 * n2);
  return Math.acos(Math.max(-1, Math.min(1, dot)));
}

/* Wrist-centred, palm-scaled, rotation-aligned coordinates. Y points from
   wrist towards the middle finger so the vector is invariant to where the
   hand sits in frame and how the camera is tilted. */
export function normaliseLandmarks(lm) {
  const wrist = lm[0];
  const mcp = lm[9];
  const palm = Math.max(1e-4, dist(wrist, mcp));
  const angle = Math.PI / 2 - Math.atan2(mcp.y - wrist.y, mcp.x - wrist.x);
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const out = new Float32Array(lm.length * 2);
  for (let i = 0; i < lm.length; i += 1) {
    const dx = (lm[i].x - wrist.x) / palm;
    const dy = (lm[i].y - wrist.y) / palm;
    out[i * 2] = dx * cos - dy * sin;
    out[i * 2 + 1] = dx * sin + dy * cos;
  }
  return out;
}

function fingerState(lm) {
  const fingers = [0, 1, 2, 3, 4].map((i) => {
    const tip = lm[FINGER_TIPS[i]];
    const pip = lm[FINGER_PIPS[i]];
    const mcp = i === 0 ? lm[1] : lm[i === 1 ? 5 : i === 2 ? 9 : i === 3 ? 13 : 17];
    const curl = angleAt(mcp, pip, tip);
    const reach = dist(lm[0], tip) / Math.max(1e-4, dist(lm[0], mcp));
    return { curl, reach, extended: curl > 2.35 || (i === 0 && reach > 1.25) };
  });
  return fingers;
}

export function extractHands(result) {
  const list = result?.landmarks;
  if (!Array.isArray(list) || !list.length) return [];
  const handedness = result?.handedness || [];
  return list.map((lm, index) => {
    const rawLabel = handedness[index]?.[0]?.categoryName || "";
    const score = handedness[index]?.[0]?.score ?? 0;
    const xs = lm.map((p) => p.x);
    const ys = lm.map((p) => p.y);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const minY = Math.min(...ys);
    const maxY = Math.max(...ys);
    const palm = Math.max(1e-4, dist(lm[0], lm[9]));
    const fingers = fingerState(lm);
    const extendedCount = fingers.filter((f) => f.extended).length;
    const thumbTip = lm[4];
    const indexTip = lm[8];
    const pinch = dist(thumbTip, indexTip) / palm;
    const wrist = lm[0];
    const middle = lm[9];
    return {
      index,
      label: rawLabel === "Left" ? "Left" : rawLabel === "Right" ? "Right" : "",
      score,
      landmarks: lm,
      box: { x: minX, y: minY, w: maxX - minX, h: maxY - minY },
      palm,
      wrist,
      palmCenter: mid(wrist, middle),
      thumbTip,
      indexTip,
      pinch,
      fingers,
      extendedCount,
      open: extendedCount >= 4 && pinch > 0.9,
      features: normaliseLandmarks(lm),
    };
  });
}

export function handLabel(hand, lang) {
  if (!hand) return "";
  if (hand.label === "Left") return lang === "en" ? "Left hand" : "左手";
  if (hand.label === "Right") return lang === "en" ? "Right hand" : "右手";
  return lang === "en" ? "Hand" : "手部";
}

/**
 * Start camera + hand landmarker. Returns a handle with stop().
 * onFrame receives { hands, fps, now, result } at ~30 fps.
 */
export async function startHandEngine({ video, onStatus, onFrame, deviceId, numHands = 2, signal } = {}) {
  const abortError = () => new DOMException("Hand engine startup aborted", "AbortError");
  const checkAborted = () => {
    if (signal?.aborted) throw abortError();
  };
  checkAborted();
  if (!video) throw new Error("missing video element");
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error(L(
      "当前浏览器不支持摄像头。请使用最新版 Chrome、Edge 或 Safari。",
      "This browser does not support camera access. Use a recent Chrome, Edge or Safari."
    ));
  }

  let landmarker;
  let stream;
  let track;
  let landmarkerClosed = false;
  let streamStopped = false;
  const releaseResources = () => {
    if (stream && !streamStopped) {
      streamStopped = true;
      for (const item of stream.getTracks()) {
        try { item.stop(); } catch { /* ignore */ }
      }
      if (video.srcObject === stream) video.srcObject = null;
    }
    if (landmarker && !landmarkerClosed) {
      landmarkerClosed = true;
      try { landmarker.close(); } catch { /* ignore */ }
    }
  };
  let rejectPlay;
  const onAbort = () => {
    releaseResources();
    rejectPlay?.(abortError());
  };
  const cameraEndedError = () => new Error(L(
    "摄像头连接已断开或权限被撤销。请重新启动。",
    "The camera disconnected or permission was revoked. Start it again."
  ));
  let startupTrackError = null;
  const onStartupTrackEnded = () => {
    if (startupTrackError) return;
    startupTrackError = cameraEndedError();
    releaseResources();
    rejectPlay?.(startupTrackError);
  };
  const checkStartup = () => {
    checkAborted();
    if (startupTrackError) throw startupTrackError;
    if (track?.readyState === "ended") throw cameraEndedError();
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    onStatus?.({ stage: "sdk", message: L("加载本地手部识别 SDK…", "Loading local hand-tracking SDK…") });
    checkAborted();
    const sdk = await loadSdk(onStatus);
    checkAborted();

    onStatus?.({ stage: "model", message: L("加载 21 点手部模型（约 7.5 MB，仅一次）…", "Loading the 21-point hand model (~7.5 MB, once)…") });
    checkAborted();
    await preloadModel((p) => {
      if (signal?.aborted) return;
      if (p >= 0) onStatus?.({ stage: "model-download", message: L("手部模型下载中…", "Downloading hand model…"), progress: p });
    });
    checkAborted();

    if (!sdk.HandLandmarker || !sdk.FilesetResolver) {
      throw new Error(L("手部 SDK 结构异常。请刷新页面。", "Hand SDK is missing expected exports. Refresh the page."));
    }
    const fileset = await sdk.FilesetResolver.forVisionTasks(WASM_ROOT);
    checkAborted();
    onStatus?.({ stage: "init", message: L("初始化手部推理引擎…", "Initializing hand inference…") });
    checkAborted();
    const createLandmarker = (delegate) => sdk.HandLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numHands,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    try {
      try {
        landmarker = await createLandmarker("GPU");
      } catch (gpuErr) {
        checkAborted();
        if (gpuErr?.name === "AbortError") throw gpuErr;
        landmarker = await createLandmarker("CPU");
      }
    } catch (err) {
      checkAborted();
      if (err?.name === "AbortError") throw err;
      throw new Error(L(
        "手部模型初始化失败。请检查 mediapipe/ 资源是否完整，刷新后重试。",
        "The hand model failed to initialise. Check that mediapipe/ assets are intact, then refresh."
      ) + (err?.message ? ` (${err.message})` : ""));
    }
    checkAborted();

    onStatus?.({ stage: "camera", message: L("请求摄像头权限…", "Requesting camera permission…") });
    checkAborted();
    const constraints = {
      audio: false,
      video: {
        width: { ideal: 640 },
        height: { ideal: 480 },
        frameRate: { ideal: 30, max: 30 },
        facingMode: "user",
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    };
    try {
      stream = await navigator.mediaDevices.getUserMedia(constraints);
    } catch (err) {
      checkAborted();
      if (err?.name === "AbortError") throw err;
      throw new Error(cameraMessage(err));
    }
    // Watch for disconnection before playback can leave startup pending.
    track = stream.getVideoTracks()[0];
    track?.addEventListener("ended", onStartupTrackEnded);
    checkStartup();

    video.srcObject = stream;
    video.muted = true;
    video.playsInline = true;
    try {
      await new Promise((resolve, reject) => {
        rejectPlay = reject;
        checkStartup();
        Promise.resolve(video.play()).then(resolve, reject);
      });
    } catch (err) {
      checkStartup();
      if (err?.name === "AbortError") throw err;
      /* Autoplay may still settle; the loop checks readyState. */
    } finally {
      rejectPlay = null;
    }
    checkStartup();
    onStatus?.({ stage: "ready", message: L("手部识别已就绪", "Hand tracking ready") });
    checkStartup();
  } catch (err) {
    releaseResources();
    checkAborted();
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    track?.removeEventListener("ended", onStartupTrackEnded);
  }

  let raf = 0;
  let stopped = false;
  let paused = false;
  let lastVideoTime = -1;
  let lastDetect = 0;
  let frames = 0;
  let fps = 0;
  let fpsAt = performance.now();
  let lastHands = [];
  let lastResult = null;
  let consecutiveErrors = 0;

  const loop = (now) => {
    if (stopped || paused) return;
    raf = requestAnimationFrame(loop);
    if (video.readyState < 2) return;
    if (now - lastDetect < 30) return;
    if (video.currentTime === lastVideoTime) return;
    lastVideoTime = video.currentTime;
    lastDetect = now;
    let result;
    try {
      result = landmarker.detectForVideo(video, now);
      consecutiveErrors = 0;
    } catch (err) {
      consecutiveErrors += 1;
      if (consecutiveErrors === 3) {
        onStatus?.({
          stage: "inference-error",
          message: L("手部推理出现异常，正在重试…", "Hand inference error; retrying…"),
          detail: String(err?.message || err),
        });
      }
      return;
    }
    frames += 1;
    if (now - fpsAt >= 1000) {
      fps = frames;
      frames = 0;
      fpsAt = now;
    }
    const hands = extractHands(result);
    lastHands = hands;
    lastResult = result;
    onFrame?.({ hands, fps, now, result });
  };
  raf = requestAnimationFrame(loop);

  const onVisibility = () => {
    if (stopped) return;
    if (document.hidden) {
      paused = true;
      cancelAnimationFrame(raf);
      raf = 0;
      onStatus?.({ stage: "paused", message: L("页面不可见，手部识别已暂停。", "Page hidden; hand tracking paused.") });
    } else if (paused) {
      paused = false;
      lastVideoTime = -1;
      lastDetect = 0;
      raf = requestAnimationFrame(loop);
      onStatus?.({ stage: "ready", message: L("手部识别已恢复", "Hand tracking resumed") });
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  let handle = null;
  const onTrackEnded = () => {
    if (stopped) return;
    onStatus?.({
      stage: "camera-ended",
      message: L("摄像头连接已断开或权限被撤销。请重新启动。", "The camera disconnected or permission was revoked. Start it again."),
    });
    handle?.stop();
  };
  track?.addEventListener("ended", onTrackEnded);

  handle = {
    stop() {
      if (stopped) return;
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibility);
      track?.removeEventListener("ended", onTrackEnded);
      signal?.removeEventListener("abort", handle.stop);
      cancelAnimationFrame(raf);
      releaseResources();
      onStatus?.({ stage: "stopped", message: L("手部识别已关闭", "Hand tracking stopped") });
    },
    get fps() { return fps; },
    get lastHands() { return lastHands; },
    get lastResult() { return lastResult; },
    get stream() { return stream; },
  };
  signal?.addEventListener("abort", handle.stop, { once: true });
  if (signal?.aborted) {
    handle.stop();
    throw abortError();
  }
  return handle;
}

function cameraMessage(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return L(
      "摄像头权限被拒绝。请点击地址栏的摄像头图标允许访问，然后重试。",
      "Camera permission was denied. Allow camera access from the address bar, then try again."
    );
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return L(
      "没有找到可用摄像头。请连接摄像头后重试。",
      "No usable camera was found. Connect a camera, then retry."
    );
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return L(
      "摄像头被其他程序占用。请关闭会议或相机软件后重试。",
      "The camera is busy in another app. Close meeting or camera apps, then retry."
    );
  }
  if (!window.isSecureContext) {
    return L(
      "当前页面不是安全上下文。请使用 http://127.0.0.1 或 HTTPS 打开。",
      "This page is not a secure context. Open it via http://127.0.0.1 or HTTPS."
    );
  }
  return L("摄像头启动失败：", "Camera failed to start: ") + (err?.message || err);
}
