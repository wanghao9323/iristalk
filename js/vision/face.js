/* MediaPipe Face Landmarker wrapper.
   Loads the local 478-point model (iris included) and extracts a compact,
   calibration-friendly feature vector. No frame ever leaves the browser. */

import { L } from "../lib/i18n.js";
import { headPoseFromMatrix } from "./free-gaze.js";

const MODEL_URL = new URL("../../mediapipe/face_landmarker.task", import.meta.url).href;
const WASM_ROOT = new URL("../../mediapipe/wasm", import.meta.url).href;

let sdkPromise = null;
let sdkModule = null;

async function loadSdk(onStatus) {
  if (sdkModule) return sdkModule;
  if (!sdkPromise) {
    onStatus?.({ stage: "sdk", message: L("正在加载本地视觉 SDK…", "Loading the local vision SDK…") });
    sdkPromise = import("../../mediapipe/vision_bundle.mjs").then((mod) => {
      sdkModule = mod;
      return mod;
    }).catch((err) => {
      sdkPromise = null;
      throw new Error(L("视觉 SDK 加载失败：", "Vision SDK failed to load: ") + (err?.message || err));
    });
  }
  return sdkPromise;
}

async function preloadModel(onProgress) {
  try {
    const res = await fetch(MODEL_URL, { cache: "force-cache" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = Number(res.headers.get("content-length")) || 3758596;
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
  } catch (err) {
    // Model can still be fetched by MediaPipe itself; surface only as a hint.
    onProgress?.(-1, 0);
  }
}

export function cameraErrorMessage(err) {
  const name = err?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return L(
      "摄像头权限被拒绝。请点击地址栏的摄像头图标允许访问，然后重试。",
      "Camera permission was denied. Allow camera access from the address bar, then try again."
    );
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return L(
      "没有找到可用摄像头。请连接摄像头，或关闭占用摄像头的程序后重试。",
      "No usable camera was found. Connect a camera or close apps that may be using it, then retry."
    );
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return L(
      "摄像头被其他程序占用，无法读取。请关闭会议软件、相机等程序后重试。",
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

export async function listCameras() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    return all.filter((d) => d.kind === "videoinput");
  } catch {
    return [];
  }
}

function dist(a, b, aspect = 1) {
  const dx = (a.x - b.x) * aspect;
  const dy = a.y - b.y;
  return Math.hypot(dx, dy);
}

function mid(a, b) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

const finitePoint = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y);

// 录进 lmEye 的关键点：右眼(33,133,159,145,468..472)、左眼(362,263,386,374,473..477)、
// 头部基准（鼻尖 1、左右脸颊 234/454）、眉心 9（做眶部稳定参照）
const EYE_LANDMARK_IDS = [
  33, 133, 159, 145, 468, 469, 470, 471, 472,
  362, 263, 386, 374, 473, 474, 475, 476, 477,
  1, 234, 454, 9, 168, 6, 197,
];

// MediaPipe 偶尔会给出 NaN/Infinity 坐标；一旦进入特征就会污染整条视线链。
// 把超范围/非有限的 blendshape 系数夹回合法区间，避免异常幅度带偏 gain。
const clampUnit = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

function eyeFeature(lm, cornerIds, topId, bottomId, irisId, aspect) {
  const a = lm[cornerIds[0]];
  const b = lm[cornerIds[1]];
  const top = lm[topId];
  const bottom = lm[bottomId];
  // 任一关键点非有限 → 这一眼不可用，交给调用方降级，而不是产出 NaN 特征
  if (!finitePoint(a) || !finitePoint(b) || !finitePoint(top) || !finitePoint(bottom)) return null;
  if (irisId !== undefined && !finitePoint(lm[irisId])) return null;
  const lidCenter = mid(top, bottom);
  /*
   * 虹膜垂直位置的参照物。
   * 原来以"上下眼睑中点"为原点。但眼睑跟着眼球走：向下看时上睑下落、下睑上抬，
   * 中点随虹膜一起下移，相减后垂直信号被抵消——真人录像里 up/down 两个靶点的 eyeY
   * 只差 0.0035（按眼宽归一化），只有生理预期值的 1/10 左右，这是"上下跟不上"的直接原因。
   * 眼角(内外眦)由眦腱附着在眶骨上，不随眼球转动而动，是稳定的参照；
   * 3D 眼球模型类方法（Han 2016、Baek 2013）都用眼球中心/眶部固定点做基准。
   * 所以这里：x/y 以眼角中点为原点；xl/yl 保留原来的眼睑中点口径给旧数据对照。
   */
  const cornerCenter = mid(a, b);
  const width = Math.max(1e-4, dist(a, b, aspect));
  const iris = irisId !== undefined ? lm[irisId] : null;
  const irisPoint = iris || lidCenter;
  return {
    x: ((irisPoint.x - cornerCenter.x) * aspect) / width,
    y: (irisPoint.y - cornerCenter.y) / width,
    xl: ((irisPoint.x - lidCenter.x) * aspect) / width,
    yl: (irisPoint.y - lidCenter.y) / width,
    open: dist(top, bottom, aspect) / width,
    hasIris: !!iris,
    width,
  };
}

function blendshapeOpenness(result) {
  const list = result?.faceBlendshapes?.[0]?.categories;
  if (!Array.isArray(list) || !list.length) return null;
  let left = 0;
  let right = 0;
  for (const c of list) {
    if (c.categoryName === "eyeBlinkLeft") left = c.score;
    if (c.categoryName === "eyeBlinkRight") right = c.score;
  }
  return Math.max(0, 1 - Math.max(left, right));
}

/*
 * MediaPipe 的 52 个 blendshape 里，eyeLookIn/Out/Up/Down（左右眼各四个）是模型
 * 直接回归出来的"眼球朝向"系数 —— 它是在大规模 ARKit 标注的 3D 人脸数据上训练
 * 出来的任务头，本身就是预训练过的视线信号，**不需要任何用户校准**。
 *
 * 命名沿用 ARKit：*Left / *Right 指**被摄者**的左右眼（被摄者左眼出现在画面右侧）。
 * 2026-11-29 用合成人脸实测（真实模型）：人看向**画面左**时，
 * eyeLookInLeft(被摄者左眼向鼻侧) 与 eyeLookOutRight(被摄者右眼向颞侧) 升高，
 * 本函数返回 x = +0.57；向画面右看时 x 为负；向下看时 y = +0.49。
 * 所以这里：x 正 = 画面左 = 被摄者右手边；y 正 = 画面下 / 被摄者下方。
 * 两眼取平均；两眼分歧大说明一眼被遮挡，用 agree 通知调用方降权。
 */
function eyeLookFeature(result) {
  const list = result?.faceBlendshapes?.[0]?.categories;
  if (!Array.isArray(list) || !list.length) return null;
  const map = new Map();
  for (const c of list) {
    if (!c || typeof c.categoryName !== "string") continue;
    const score = Number(c.score);
    // blendshape 系数合法区间是 0..1；异常值(如 5)会放大 gain 与准心，先夹住
    if (Number.isFinite(score)) map.set(c.categoryName, clampUnit(score));
  }
  const need = [
    "eyeLookInLeft", "eyeLookOutLeft", "eyeLookUpLeft", "eyeLookDownLeft",
    "eyeLookInRight", "eyeLookOutRight", "eyeLookUpRight", "eyeLookDownRight",
  ];
  if (!need.every((key) => map.has(key))) return null;
  const x = ((map.get("eyeLookInLeft") - map.get("eyeLookOutLeft"))
    + (map.get("eyeLookOutRight") - map.get("eyeLookInRight"))) / 2;
  const y = ((map.get("eyeLookDownLeft") - map.get("eyeLookUpLeft"))
    + (map.get("eyeLookDownRight") - map.get("eyeLookUpRight"))) / 2;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return {
    x, y,
    // 两眼一致性：一眼被遮挡/眯眼时两者会差很多，调用方据此降权
    agree: Math.abs(
      (map.get("eyeLookInLeft") - map.get("eyeLookOutLeft"))
      - (map.get("eyeLookOutRight") - map.get("eyeLookInRight"))
    ),
  };
}

export function extractFeatures(result, { width, height } = {}) {
  const lm = result?.faceLandmarks?.[0];
  if (!Array.isArray(lm) || lm.length < 468) return null;
  // Landmarks are normalized independently per axis. Convert x to the same
  // scale as y before measuring distances; omitted dimensions retain the
  // historical square-coordinate behavior for existing callers.
  const aspect = Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    ? width / height
    : 1;
  const hasIris = lm.length >= 478;
  // 2026-11-29：eyeFeature 的参照系由"眼睑中点"改为"眼角中点"（见函数内注释）。
  // 旧的 eyeFeature 口径（eyeXl/eyeYl）仍同步输出，便于对照。
  const eyeA = eyeFeature(lm, [33, 133], 159, 145, hasIris ? 468 : undefined, aspect);
  const eyeB = eyeFeature(lm, [362, 263], 386, 374, hasIris ? 473 : undefined, aspect);
  // 眼部关键点非有限时整帧不可用；宁可丢帧，也别把 NaN 喂给下游预测/回归。
  if (!eyeA || !eyeB) return null;
  // 鼻尖/脸颊是头部姿态补偿的基准，同样必须有效
  if (!finitePoint(lm[1]) || !finitePoint(lm[234]) || !finitePoint(lm[454])) return null;
  const eyeX = (eyeA.x + eyeB.x) / 2;
  const eyeY = (eyeA.y + eyeB.y) / 2;
  // 旧口径（眼睑中点为原点），保留给录像对照与回退
  const eyeXl = (eyeA.xl + eyeB.xl) / 2;
  const eyeYl = (eyeA.yl + eyeB.yl) / 2;
  const eyeMid = mid(lm[33], lm[263]);
  const nose = lm[1];
  const cheekL = lm[234];
  const cheekR = lm[454];
  const faceW = Math.max(1e-4, dist(cheekL, cheekR, aspect));
  const yaw = ((nose.x - eyeMid.x) * aspect) / faceW;
  const pitch = (nose.y - eyeMid.y) / faceW;
  // geomOpen 在眯眼(眼角极近)时会因分母过小爆到远大于1，必须夹到 0..1，
  // 否则 blendshape 缺失时 openness 异常，眨眼冻结保护会失效。
  const geomOpen = Math.max(0, Math.min(1, (eyeA.open + eyeB.open) / 2));
  const blend = blendshapeOpenness(result);
  const openness = blend === null ? geomOpen : blend;
  const look = eyeLookFeature(result);
  const faceX = eyeMid.x - 0.5;
  const faceY = eyeMid.y - 0.5;
  /*
   * 头部 3D 位姿：模型已经算出的厘米制 4x4 变换矩阵（outputFacialTransformationMatrixes）。
   * 此前一直在算却从未使用，只靠"鼻尖偏移/脸宽"这种二维近似——它在正视和低头之间几乎
   * 没有差别(实测 0.350 vs 0.343)，而矩阵能分清(+7° vs +22°)。yaw/pitch/roll 单位是弧度，
   * 使用者视角右转/低头为正；x/y/distance 是眼球所在头部的位置（厘米）。
   * 矩阵缺失或异常时 headHas=false，免校准模型会回退到二维近似。
   */
  const matrix = result?.facialTransformationMatrixes?.[0]?.data;
  const head = headPoseFromMatrix(matrix);
  /*
   * 眼部原始关键点（归一化 x,y,z），供录像回放离线验证任何几何方案：
   * 两眼眼角/上下睑/虹膜中心 与 头部姿态基准点。25 个点 × 3 分量，约 75 个数/帧。
   */
  const lmEye = [];
  for (const i of EYE_LANDMARK_IDS) {
    const p = lm[i];
    if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) { lmEye.push(NaN, NaN, NaN); continue; }
    lmEye.push(p.x, p.y, Number.isFinite(p.z) ? p.z : 0);
  }
  return {
    iris: hasIris,
    eyeX,
    eyeY,
    eyeXl,
    eyeYl,
    lmEye,
    yaw,
    pitch,
    faceX,
    faceY,
    openness,
    geomOpen,
    faceW,
    eyeMidX: eyeMid.x,
    eyeMidY: eyeMid.y,
    // 预训练的视线信号（blendshape），正方向 = 画面右 / 画面下。缺失时为 null，
    // 旧调用方沿用 eyeX/eyeY 的行为不变。
    lookX: look ? look.x : null,
    lookY: look ? look.y : null,
    lookAgree: look ? look.agree : null,
    lookHas: !!look,
    quality: hasIris ? 1 : 0.55,
    headHas: !!head,
    headMatrix: head ? Array.from(matrix, Number) : null,
    headYaw: head ? head.yaw : null,
    headPitch: head ? head.pitch : null,
    headRoll: head ? head.roll : null,
    headX: head ? head.x : null,
    headY: head ? head.y : null,
    headDistance: head ? head.distance : null,
  };
}

/**
 * Start the camera + landmarker. Returns a handle with stop().
 * onFrame receives { features, fps, now, result } at ~30 fps.
 */
/*
 * 采集分辨率。2026-11-29 用真人录像的原始关键点实测：640×480 下眼宽只有 19–21 px、
 * 上下眼睑关键点几乎重合(眼裂 0.3–1.2 px)，虹膜相对脸部的垂直位移 ≈ 0——不是算法问题，
 * 是输入里根本没有垂直信息。默认改为请求 1280×720；摄像头不支持时自动回退 640×480。
 */
export const CAMERA_PRESETS = { sd: [640, 480], hd: [1280, 720], fhd: [1920, 1080] };
const CAMERA_DEFAULT = "hd";

export async function startFaceEngine({ video, onStatus, onFrame, deviceId, signal, resolution } = {}) {
  const abortError = () => new DOMException("Face engine startup aborted", "AbortError");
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
  let progress = 0;
  const releaseResources = () => {
    if (stream && !streamStopped) {
      streamStopped = true;
      for (const item of stream.getTracks()) {
        try { item.stop(); } catch {}
      }
      if (video.srcObject === stream) video.srcObject = null;
    }
    if (landmarker && !landmarkerClosed) {
      landmarkerClosed = true;
      try { landmarker.close(); } catch {}
    }
  };
  let rejectPlay;
  const onAbort = () => {
    releaseResources();
    rejectPlay?.(abortError());
  };
  const cameraEndedError = () => new Error(L(
    "摄像头连接已断开或权限被撤销。请重新启动摄像头。",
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
    onStatus?.({ stage: "sdk", message: L("加载本地视觉 SDK…", "Loading local vision SDK…") });
    checkAborted();
    const sdk = await loadSdk(onStatus);
    checkAborted();

    onStatus?.({ stage: "model", message: L("加载 478 点面部模型（约 3.7 MB，仅一次）…", "Loading the 478-point face model (~3.7 MB, once)…") });
    checkAborted();
    await preloadModel((p) => {
      if (signal?.aborted) return;
      progress = p;
      if (p >= 0) onStatus?.({ stage: "model-download", message: L("模型下载中…", "Downloading model…"), progress: p });
    });
    checkAborted();

    if (!sdk.FaceLandmarker || !sdk.FilesetResolver) {
      throw new Error(L("视觉 SDK 结构异常。请刷新页面。", "Vision SDK is missing expected exports. Refresh the page."));
    }
    const fileset = await sdk.FilesetResolver.forVisionTasks(WASM_ROOT);
    checkAborted();
    onStatus?.({ stage: "init", message: L("初始化推理引擎…", "Initializing inference…") });
    checkAborted();
    const createLandmarker = (delegate) => sdk.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: MODEL_URL,
        delegate,
      },
      runningMode: "VIDEO",
      numFaces: 1,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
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
        "面部模型初始化失败。请检查本页的 mediapipe/ 资源是否完整，刷新后重试。",
        "The face model failed to initialize. Check that mediapipe/ assets are intact, then refresh."
      ) + (err?.message ? ` (${err.message})` : ""));
    }
    checkAborted();

    onStatus?.({ stage: "camera", message: L("请求摄像头权限…", "Requesting camera permission…") });
    checkAborted();
    const constraintsFor = ([w, h]) => ({
      audio: false,
      video: {
        width: { ideal: w },
        height: { ideal: h },
        frameRate: { ideal: 30, max: 30 },
        facingMode: "user",
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
      },
    });
    const preset = CAMERA_PRESETS[resolution] || CAMERA_PRESETS[CAMERA_DEFAULT];
    // 从请求的分辨率开始，摄像头不支持(Overconstrained)就降一级，最后退到 640×480
    const ladder = [preset, CAMERA_PRESETS.hd, CAMERA_PRESETS.sd]
      .filter(([w, h], i, a) => a.findIndex(([pw, ph]) => pw === w && ph === h) === i);
    stream = null;
    let lastErr = null;
    for (const size of ladder) {
      try {
        // eslint-disable-next-line no-await-in-loop
        stream = await navigator.mediaDevices.getUserMedia(constraintsFor(size));
        break;
      } catch (err) {
        checkAborted();
        if (err?.name === "AbortError") throw err;
        lastErr = err;
        stream = null;
      }
    }
    if (!stream) throw new Error(cameraErrorMessage(lastErr));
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
    onStatus?.({ stage: "ready", message: L("摄像头就绪", "Camera ready") });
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
  let lastFeatures = null;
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
          message: L("推理出现异常，正在重试…", "Inference error; retrying…"),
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
    const features = extractFeatures(result, { width: video.videoWidth, height: video.videoHeight });
    lastFeatures = features;
    lastResult = result;
    onFrame?.({ features, fps, now, result, progress });
  };
  raf = requestAnimationFrame(loop);

  // Hidden tabs do not render frames. Pause explicitly instead of feeding a
  // stalled video clock into the gaze pipeline.
  const onVisibility = () => {
    if (stopped) return;
    if (document.hidden) {
      paused = true;
      cancelAnimationFrame(raf);
      raf = 0;
      onStatus?.({ stage: "paused", message: L("页面不可见，摄像头已暂停。", "Page hidden; camera paused.") });
    } else if (paused) {
      paused = false;
      lastVideoTime = -1;
      lastDetect = 0;
      raf = requestAnimationFrame(loop);
      onStatus?.({ stage: "ready", message: L("摄像头已恢复", "Camera resumed") });
    }
  };
  document.addEventListener("visibilitychange", onVisibility);

  let handle = null;
  const onTrackEnded = () => {
    if (stopped) return;
    onStatus?.({
      stage: "camera-ended",
      message: L("摄像头连接已断开或权限被撤销。请重新启动摄像头。", "The camera disconnected or permission was revoked. Start it again."),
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
      onStatus?.({ stage: "stopped", message: L("摄像头已关闭", "Camera stopped") });
    },
    get fps() { return fps; },
    get lastFeatures() { return lastFeatures; },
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