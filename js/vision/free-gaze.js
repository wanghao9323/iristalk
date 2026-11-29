/*
 * 免全屏校准 + 免校准实时追踪（不依赖 MediaPipe 之外的新依赖）
 *
 * 两个能力：
 * 1) viewportPointToScreen / viewportMetrics
 *    浏览器把窗口视口左上角放在屏幕上的 (screenX, screenY)，配合 innerWidth/innerHeight 就能把
 *    "窗口内的相对坐标"换算成"屏幕归一化坐标"。因此校准点不必铺满整屏，在窗口里点完也行。
 * 2) createOnlineGazeModel —— 免校准准星
 *
 * 免校准准星的原理（2026-11-29 重写，依据真实模型实测）：
 *   摄像头看到的是"画面坐标"：画面左 = 使用者的右手边。旧实现把画面坐标直接当屏幕坐标
 *   相加（看左走右），而且全部增益（1.35/1.6/0.85…）都是经验拍的，比物理值小 3–7 倍。
 *   现在改为物理几何：
 *     a) 头部位姿：MediaPipe 已经输出厘米制 4x4 变换矩阵（canonical 面部 → 摄像头），
 *        取旋转 R 与平移 T；眼球中心 = T + R·eyeOffset。
 *     b) 眼在头中的朝向：虹膜中心相对眼中心的偏移 / 眼角宽 = 0.4·sin(角度)
 *        （眼球半径 12mm、眼角宽 30mm），方向定义在 canonical 面部坐标系里
 *        （+x = 画面右 = 使用者左，+y = 上，+z = 朝向摄像头）。
 *     c) 视线 = 眼球中心 + t·(R·d_eye)，与屏幕平面 z = 0 求交（摄像头在屏幕上沿中部），
 *        再按假设的屏幕物理尺寸换算成视口归一化坐标。
 *   d) 在线学习只学"对几何先验的修正"：每个轴 [眼球分量, 头部转动分量, 头部位置分量, 1]·w，
 *      w 向 (1,1,1,0) 收缩。0 样本 = 纯几何；样本越多越贴近用户；永远不会跳到另一套映射。
 *   e) 锚定：注视视口中心按空格 → 记下几何预测与中心的差，作为个体偏置（kappa 角 / 坐姿）。
 */

const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const faceWidth = (f) => {
  const w = num(f?.faceW, 0);
  return w > 0.02 ? w : 0.2; // 缺失或异常时退回一个"中等距离"的常数
};

/** 物理常量。全部可被 createOnlineGazeModel 的同名选项覆盖（测试/外部显示器用）。 */
export const GAZE_DEFAULTS = Object.freeze({
  // 瞳孔中心横向位移 / 眼角宽 的上限比：眼球半径 ≈ 12mm，眼角宽 ≈ 30mm
  irisRatio: 0.4,
  // blendshape 眼向 score ≈ 1 时对应的 sin(角度)（只在虹膜缺失时兜底）
  lookRatio: 0.8,
  // 默认假设一块笔记本屏幕：高 19.5cm（14–15.6 寸都接近），宽高比取自 window.screen
  screenHeightCm: 19.5,
  // 摄像头到屏幕上沿的垂直距离（摄像头在屏幕上沿边框里）
  bezelCm: 1.0,
  // 眼球中心在 canonical 面部坐标系中的位置（cm；实测矩阵原点在两眼与鼻尖之间、约鼻尖后 7.5cm）。
  // y 取 0：矩阵原点本来就在两眼高度，再抬 2cm 会让"正视"落到屏幕上沿之外（实测 y = -0.10），
  // 剩余的个体偏移完全由锚定吸收；z 保留 4.5cm 是眼球在原点前方的真实距离。
  eyeOffsetCm: Object.freeze([0, 0, 4.5]),
  // 没有 3D 矩阵时的二维近似参数
  noseRatio: 0.30, // 鼻尖横向偏移 / 脸宽 ≈ 0.3·sin(转头角)
  pitch0: 0.30, // 正视时 (鼻尖-眼中线)/脸宽 的基线
  pitchGain: 2.5, // 上述量每变化 1 对应的弧度
  distancePerFaceW: 15.6, // 距离(cm) ≈ 15.6 / 脸宽占比（按 60° 水平视场的 640x480 摄像头）
  imageWidthPerCm: 1.155, // 画面宽度(cm) = 1.155 · 距离
  imageHeightPerCm: 0.866, // 画面高度(cm) = 0.866 · 距离
});

const DEFAULT_ENV = () =>
  typeof window === "undefined"
    ? null
    : {
        screenX: window.screenX,
        screenY: window.screenY,
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        screen: window.screen,
      };

/** 视口在屏幕上的位置与尺寸（单位：CSS 像素）。 */
export function viewportMetrics(env = DEFAULT_ENV()) {
  const e = env || {};
  const width = Number(e.innerWidth);
  const height = Number(e.innerHeight);
  const left = Number(e.screenX);
  const top = Number(e.screenY);
  const screenWidth = Number(e.screen?.width);
  const screenHeight = Number(e.screen?.height);
  if (![width, height, screenWidth, screenHeight].every((v) => Number.isFinite(v) && v > 0)) {
    return null;
  }
  if (![left, top].every((v) => Number.isFinite(v))) return null;
  return { left, top, width, height, screenWidth, screenHeight };
}

/**
 * 把视口内的归一化坐标 (x, y) 换算成屏幕归一化坐标。
 * 返回值可以超过 [0, 1]：窗口一部分在屏幕外时，外推点会落在屏幕之外。
 */
export function viewportPointToScreen(x, y, env = DEFAULT_ENV()) {
  const m = viewportMetrics(env);
  if (!m) return null;
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const px = m.left + x * m.width;
  const py = m.top + y * m.height;
  return { x: px / m.screenWidth, y: py / m.screenHeight, px, py };
}

/** 视口覆盖了整屏多少面积（用于提示"窗口太小误差会大"）。 */
export function viewportCoverage(env = DEFAULT_ENV()) {
  const m = viewportMetrics(env);
  if (!m) return 0;
  return Math.min(1, (m.width * m.height) / (m.screenWidth * m.screenHeight));
}

/* --------------------------------------------------------------------- */
/* 头部位姿：4x4 变换矩阵（列主序，canonical 面部 → 摄像头，厘米）          */
/* --------------------------------------------------------------------- */

/**
 * MediaPipe FaceLandmarker 的 facialTransformationMatrixes[0].data（16 个浮点，列主序）。
 * 摄像头坐标系：+x 画面右，+y 上，-z 朝前；canonical 面部坐标系：+x 画面右（使用者左），
 * +y 上，+z 面部朝向（正对摄像头时 ≈ +z）。
 * 2026-11-29 用合成人脸实测：头转向画面左 → c2.x = -0.26；眼向上 → c2.y = +0.28。
 * 返回 null 表示矩阵缺失/非正交/不是朝向摄像头，调用方应回退到二维近似。
 */
export function headPoseFromMatrix(matrix) {
  if (!matrix || matrix.length < 16) return null;
  const v = [];
  for (let i = 0; i < 16; i += 1) {
    const n = Number(matrix[i]);
    if (!Number.isFinite(n)) return null;
    v.push(n);
  }
  const c0 = [v[0], v[1], v[2]];
  const c1 = [v[4], v[5], v[6]];
  const c2 = [v[8], v[9], v[10]];
  const T = [v[12], v[13], v[14]];
  const norm = (a) => Math.hypot(a[0], a[1], a[2]);
  if (Math.abs(norm(c2) - 1) > 0.15 || Math.abs(norm(c0) - 1) > 0.15) return null;
  if (c2[2] < 0.2) return null; // 背对或侧对摄像头：没有可信的视线
  if (T[2] > -5 || T[2] < -300) return null; // 距离 5cm 以内 / 3m 以外视为异常
  return {
    c0, c1, c2, T,
    // 使用者视角：右转为正、低头为正、右耳向下(顺时针)为正
    yaw: Math.atan2(-c2[0], c2[2]),
    pitch: Math.atan2(-c2[1], c2[2]),
    roll: Math.atan2(c0[1], Math.hypot(c0[0], c0[2])),
    x: T[0], y: T[1], distance: -T[2],
  };
}

const applyR = (R, v) => [
  v[0] * R.c0[0] + v[1] * R.c1[0] + v[2] * R.c2[0],
  v[0] * R.c0[1] + v[1] * R.c1[1] + v[2] * R.c2[1],
  v[0] * R.c0[2] + v[1] * R.c1[2] + v[2] * R.c2[2],
];

/* --------------------------------------------------------------------- */
/* 在线自校准模型                                                          */
/* --------------------------------------------------------------------- */

function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col += 1) {
    let pivot = col;
    for (let r = col + 1; r < n; r += 1) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    if (Math.abs(M[pivot][col]) < 1e-9) return null;
    if (pivot !== col) [M[col], M[pivot]] = [M[pivot], M[col]];
    const pv = M[col][col];
    for (let c = col; c <= n; c += 1) M[col][c] /= pv;
    for (let r = 0; r < n; r += 1) {
      if (r === col) continue;
      const f = M[r][col];
      for (let c = col; c <= n; c += 1) M[r][c] -= f * M[col][c];
    }
  }
  return M.map((row) => row[n]);
}

/**
 * 免校准准星模型。输出 **视口归一化坐标**（左上 0,0；右下 1,1）。
 *
 *   predict(frame)            → { x, y, source }，不可用的帧返回 null
 *   observe(frame, {x, y})   → 一条真值标签（用户点击/确认）
 *   anchor(frame, {x, y})    → 注视 {x,y} 时锚定，立刻消掉个体偏置
 *   geometry(frame)          → 不带学习的纯几何（调试）
 *   debug(frame)             → 本帧的位姿/各分量/距离（诊断导出）
 *   residual() / samples / ready / eyeSignalSource / anchorOffset / reset()
 *
 * frame 的字段来自 face.js 的 extractFeatures：eyeX/eyeY（画面坐标里的虹膜偏移/眼角宽）、
 * lookX/lookY/lookHas、yaw/pitch/faceX/faceY/faceW（二维近似）、headMatrix（3D 位姿）、
 * openness（眨眼门控）。
 */
export function createOnlineGazeModel({
  inputMode = "hybrid",
  anchorWeight = 4,
  huberDelta = 0.08,
  maxSamples = 600,
  decayPerSample = 0.985,
  // 几何先验的强度（相当于多少条样本）。0 = 完全不约束，退回普通的岭回归。
  priorWeight = 0.6,
  screenHeightCm = GAZE_DEFAULTS.screenHeightCm,
  bezelCm = GAZE_DEFAULTS.bezelCm,
  eyeOffsetCm = GAZE_DEFAULTS.eyeOffsetCm,
  irisRatio = GAZE_DEFAULTS.irisRatio,
  lookRatio = GAZE_DEFAULTS.lookRatio,
  fallback = GAZE_DEFAULTS,
  env = DEFAULT_ENV,
  /*
   * 冷启动各分量的先验权重（2026-11-29 接手后新增）。
   * head 默认 0.35：真人转头时眼球会反向补偿（vestibulo-ocular reflex），视线并不跟着头转满；
   * 而合成/真人的头部 yaw 估计噪声又大（实测 15° yaw 让准星冲出屏幕 27%），冷启动时它只该占小头。
   * eye / pos 保持 1。在线学习会从用户点击里把 head 权重学回真实值。
   */
  priorWeights: priorIn = {},
  /*
   * 头部稳定门控（2026-11-29 真人实测后新增）。
   * 真人数据：头稳（1 s 内 yaw 波动 0.1°）时眼动信号可分性 4.6–4.8，1 点锚定误差 ≈160 px；
   * 头一动（yaw ±15°、距离 34→64 cm）所有特征都随头漂移，误差 >400 px，准星"飞走"。
   * 所以 predict() 在头不稳时返回 null，调用方保持上一点（冻结），稳住后再恢复。
   * 门控只看头部（yaw/pitch/距离/脸位置），不看眼部——眼部本来就该动。
   * stability = null 关闭门控（旧行为）。
   */
  stability = { yawRad: 0.018, pitchRad: 0.018, faceX: 0.0018, faceY: 0.0018, distanceCm: 0.8, window: 15, minStable: 6 },
} = {}) {
  if (!["pupil", "head", "hybrid"].includes(inputMode)) throw new Error("未知免校准输入模式。");
  // head 模式只看头部朝向；pupil / hybrid 都是"眼球 + 头部 + 位置"的完整视线
  const useEye = inputMode !== "head";
  const parts = useEye ? ["eye", "head", "pos"] : ["head", "pos"];
  const prior = parts.map((name) => (Number.isFinite(priorIn[name]) ? priorIn[name] : 1)).concat([0]);
  // 每个分量的"典型幅度"（视口单位）：决定先验对各个权重的约束强弱
  const scale = { eye: { x: 0.3, y: 0.2 }, head: { x: 0.5, y: 0.4 }, pos: { x: 0.25, y: 0.2 } };
  const biasScale = 0.1;
  const DIM = parts.length + 1;
  const decayFor = (index) => Math.pow(decayPerSample, Math.max(0, samples.length - 1 - index));
  const gate = stability ? { ...stability } : null;

  let samples = [];
  let dirty = true;
  // wx / wy 是每个轴相对先验的修正量 Δ = 权重 − prior（0 = 纯几何）
  let wx = new Array(DIM).fill(0);
  let wy = new Array(DIM).fill(0);
  let offset = { x: 0, y: 0 };
  /*
   * 多点锚定（2026-11-29 接手后新增）：单点锚定只能消个体偏置；但冷启动几何的"增益"
   * （头转 1° 准星走多远）在不同人 / 不同屏幕尺寸下差很多，一个点救不回来。
   * 所以 anchor() 改成累积：记住每个锚点的 (预测, 真值)；≥2 个位置不同的锚点时，
   * 每轴做一次最小二乘求 增益 g 与 偏置 c（真值 = g·预测 + c），之后预测按 g 缩放、按 c 平移。
   * 只有 1 个点时 g 保持 1，退回"纯偏置"（和旧行为一致）。
   */
  let anchorPts = [];
  let gain = { x: 1, y: 1 };
  let lastSource = "none";
  // 头部稳定门控的环形缓冲：每帧记录 (yaw, pitch, faceX, faceY, distance)
  let headRing = [];
  let headStable = true; // 冷启动：缓冲为空 → 视为未知 → 放行
  let lastStableAt = -1;

  const resolveEnv = () => (typeof env === "function" ? env() : env);

  /** 把最近 window 帧的头部指标做 sd，任一项超阈值即"头在动"。缓冲未满时视为"未知"→ 不拦（冷启动放行）。 */
  function updateStability(frame) {
    if (!gate) { headStable = true; return true; }
    const pose = frame.headHas === false ? null : headPoseFromMatrix(frame.headMatrix);
    const yaw = pose ? pose.yaw : Number(frame.yaw);
    const pitch = pose ? pose.pitch : Number(frame.pitch);
    // 每项缺失（NaN）时跳过该项，不把"没这个指标"当成"头在动"
    const row = [yaw, pitch, Number(frame.faceX), Number(frame.faceY), Number(frame.headDistance)];
    if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) { headRing = []; headStable = true; return true; }
    headRing.push(row);
    if (headRing.length > gate.window) headRing.shift();
    // 还没攒够帧：不能判定"头在动"，放行；攒够后才开始真正门控
    if (headRing.length < gate.minStable) { headStable = true; return true; }
    const sd = (i) => {
      const a = headRing.map((r) => r[i]).filter(Number.isFinite);
      if (a.length < gate.minStable) return 0; // 该项大多缺失：不参与判定
      const m = a.reduce((s, v) => s + v, 0) / a.length;
      return Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length);
    };
    headStable = sd(0) <= gate.yawRad && sd(1) <= gate.pitchRad
      && sd(2) <= gate.faceX && sd(3) <= gate.faceY && sd(4) <= gate.distanceCm;
    return headStable;
  }

  /** 屏幕模型：物理尺寸 + 视口在屏幕上的位置 */
  function screenModel() {
    const m = viewportMetrics(resolveEnv());
    if (!m) return null;
    const H = screenHeightCm;
    const W = H * (m.screenWidth / m.screenHeight);
    return { m, W, H, bezel: bezelCm };
  }

  /**
   * 视线（起点 E、方向 d，摄像头厘米坐标）与屏幕平面 z = 0 的交点 → 视口归一化坐标（不裁剪）。
   * 摄像头在屏幕上沿中部：屏幕上沿 = 摄像头下方 bezelCm。
   * 注意镜像：摄像头与使用者面对面，摄像头的 +x（画面右）= 使用者的左手边 = 屏幕左。
   * 所以屏幕 x = W/2 - 摄像头 x；而 +y（上）两边一致。
   */
  function hit(E, d, S) {
    if (d[2] < 0.08) return null; // 不朝屏幕看（> 85°）
    const t = -E[2] / d[2];
    const sx = S.W / 2 - (E[0] + t * d[0]);
    const sy = -S.bezel - (E[1] + t * d[1]);
    const px = (sx / S.W) * S.m.screenWidth;
    const py = (sy / S.H) * S.m.screenHeight;
    return [(px - S.m.left) / S.m.width, (py - S.m.top) / S.m.height];
  }

  /**
   * 把一帧拆成视口坐标里的三个分量（相加 = 完整几何预测）：
   *   pos  = 头部位置（眼球中心）带来的位移
   *   head = 头部转动带来的位移
   *   eye  = 眼球在头中转动带来的位移
   * 以及 center = 摄像头正前方的点。全部不裁剪。
   */
  function decompose(frame) {
    if (!frame) return null;
    // 眨眼/眯眼：虹膜关键点乱飘，这一帧不预测（调用方保持上一点）
    const open = Number(frame.openness);
    if (Number.isFinite(open) && frame.openness !== null && frame.openness !== undefined && open < 0.2) return null;
    const S = screenModel();
    if (!S) return null;

    // ---- a) 头部位姿 ----
    let R;
    let E;
    let pose;
    let poseSource = "matrix";
    const fromMatrix = frame.headHas === false ? null : headPoseFromMatrix(frame.headMatrix);
    if (fromMatrix) {
      R = fromMatrix;
      const eo = applyR(fromMatrix, eyeOffsetCm);
      E = [fromMatrix.T[0] + eo[0], fromMatrix.T[1] + eo[1], fromMatrix.T[2] + eo[2]];
      pose = fromMatrix;
    } else {
      const yaw2 = num(frame.yaw, Number.NaN);
      const pitch2 = num(frame.pitch, Number.NaN);
      if (!Number.isFinite(yaw2) || !Number.isFinite(pitch2)) return null;
      // 鼻尖偏左(画面) = 使用者右转 → 正
      const psi = Math.asin(clamp(-yaw2 / fallback.noseRatio, -1, 1));
      const phi = clamp((pitch2 - fallback.pitch0) * fallback.pitchGain, -1, 1);
      const c2 = [-Math.sin(psi) * Math.cos(phi), -Math.sin(phi), Math.cos(psi) * Math.cos(phi)];
      const c0 = [Math.cos(psi), 0, Math.sin(psi)];
      const c1 = [
        c2[1] * c0[2] - c2[2] * c0[1],
        c2[2] * c0[0] - c2[0] * c0[2],
        c2[0] * c0[1] - c2[1] * c0[0],
      ];
      R = { c0, c1, c2 };
      const D = fallback.distancePerFaceW / faceWidth(frame);
      E = [
        num(frame.faceX) * fallback.imageWidthPerCm * D,
        -num(frame.faceY) * fallback.imageHeightPerCm * D,
        -D,
      ];
      pose = { yaw: psi, pitch: phi, distance: D, x: E[0], y: E[1] };
      poseSource = "2d";
    }

    // ---- b) 眼在头中的朝向（canonical 坐标：+x 使用者左，+y 上，+z 朝摄像头）----
    let dH = [0, 0, 1];
    let eyeSource = "none";
    if (useEye) {
      const ex = frame.eyeX;
      const ey = frame.eyeY;
      const hasIris = frame.iris !== false
        && ex !== null && ex !== undefined && ex !== ""
        && ey !== null && ey !== undefined && ey !== ""
        && Number.isFinite(Number(ex)) && Number.isFinite(Number(ey));
      const lookOk = frame.lookHas !== false
        && Number.isFinite(frame.lookX) && Number.isFinite(frame.lookY);
      if (hasIris) {
        // 画面右 = 使用者左 = canonical +x；画面下 = canonical -y
        dH = [
          Math.tan(Math.asin(clamp(Number(ex) / irisRatio, -0.95, 0.95))),
          Math.tan(Math.asin(clamp(-Number(ey) / irisRatio, -0.95, 0.95))),
          1,
        ];
        eyeSource = "iris";
      } else if (lookOk) {
        // 实测：blendshape 正号 = 画面左(使用者右) / 画面下；且幅度约 2 倍于虹膜比
        dH = [
          Math.tan(Math.asin(clamp(-frame.lookX / lookRatio, -0.95, 0.95))),
          Math.tan(Math.asin(clamp(-frame.lookY / lookRatio, -0.95, 0.95))),
          1,
        ];
        eyeSource = "look";
      } else {
        return null;
      }
    }

    // ---- c) 与屏幕平面求交，按分量拆开 ----
    const zAxis = [0, 0, 1];
    const base = hit([0, 0, 0], zAxis, S);
    const withPos = hit(E, zAxis, S);
    const withHead = hit(E, R.c2, S);
    const dFull = applyR(R, dH);
    const withEye = hit(E, dFull, S);
    if (!base || !withPos || !withHead || !withEye) return null;
    lastSource = eyeSource;
    return {
      center: base,
      pos: [withPos[0] - base[0], withPos[1] - base[1]],
      head: [withHead[0] - withPos[0], withHead[1] - withPos[1]],
      eye: [withEye[0] - withHead[0], withEye[1] - withHead[1]],
      total: withEye,
      yaw: pose.yaw,
      pitch: pose.pitch,
      roll: pose.roll ?? 0,
      distance: pose.distance,
      poseSource,
      eyeSource,
    };
  }

  const rowFor = (d, axis) => parts.map((name) => d[name][axis === "x" ? 0 : 1]).concat([1]);

  function solveAxis(axis, extraWeight) {
    const A = Array.from({ length: DIM }, () => new Array(DIM).fill(0));
    const b = new Array(DIM).fill(0);
    samples.forEach((s, index) => {
      const w = s.weight * decayFor(index) * (extraWeight ? extraWeight(s) : 1);
      if (w <= 0) return;
      const row = axis === "x" ? s.rowX : s.rowY;
      // 回归拟合的是"基准点之外"的部分：标签要先扣掉 center（Huber/residual 同口径）
      const t = (axis === "x" ? s.x - s.cx : s.y - s.cy);
      for (let i = 0; i < DIM; i += 1) {
        b[i] += w * row[i] * t;
        for (let j = 0; j < DIM; j += 1) A[i][j] += w * row[i] * row[j];
      }
    });
    // 几何先验：Δ = w − prior 向 0 收缩（即 w 向 prior 收缩）。先验强度固定，样本多了自然盖过它。
    for (let i = 0; i < DIM - 1; i += 1) {
      A[i][i] += priorWeight * scale[parts[i]][axis] ** 2;
    }
    A[DIM - 1][DIM - 1] += priorWeight * biasScale ** 2; // 偏置向 0 收缩（很弱）
    return solveLinear(A, b);
  }

  const dot = (row, w) => row.reduce((acc, v, i) => acc + v * w[i], 0);

  function refit() {
    dirty = false;
    const zero = () => new Array(DIM).fill(0);
    if (!samples.length) {
      wx = zero();
      wy = zero();
      return;
    }
    let fx = solveAxis("x", null);
    let fy = solveAxis("y", null);
    if (!fx || !fy) {
      wx = zero();
      wy = zero();
      return;
    }
    // 一次 Huber 重加权：残差大的样本降权，防止误点把映射带偏
    const huber = (s) => {
      const r = Math.hypot(dot(s.rowX, fx) + (s.cx ?? 0) - s.x, dot(s.rowY, fy) + (s.cy ?? 0) - s.y);
      return r <= huberDelta ? 1 : huberDelta / Math.max(r, Math.abs(r), 1e-6);
    };
    const rx = solveAxis("x", huber);
    const ry = solveAxis("y", huber);
    if (rx && ry) { fx = rx; fy = ry; }
    wx = fx;
    wy = fy;
  }

  function evaluate(frame) {
    if (dirty) refit();
    const d = decompose(frame);
    if (!d) return null;
    const rx = rowFor(d, "x");
    const ry = rowFor(d, "y");
    /*
     * 不裁剪的预测（锚定要用）= 中心 + 增益·(先验几何) + 偏置 + 回归修正量
     * 把"先验几何"和"回归修正 (w − prior)"拆开写，是为了让多点锚定的 gain/offset 永远精确：
     * gain/offset 是用先验几何的最小二乘解出来的，如果这里混进回归权重 w，锚点就不再被精确命中。
     */
    const geoX = dot(rx, prior);
    const geoY = dot(ry, prior);
    const corrX = dot(rx, wx); // 回归相对先验的修正量（w 即 Δ = 权重 − 先验）
    const corrY = dot(ry, wy);
    return {
      d,
      raw: {
        x: d.center[0] + gain.x * geoX + offset.x + corrX,
        y: d.center[1] + gain.y * geoY + offset.y + corrY,
      },
    };
  }

  /** 每轴最小二乘：truth' ≈ g·geo + c（truth' = 真值 − 中心 − 回归修正）。返回 {g, c}；退化时 null。 */
  function fitGain(pts, axis) {
    const n = pts.length;
    if (n < 2) return null;
    const P = pts.map((p) => (axis === "x" ? p.geoX : p.geoY));
    const Tt = pts.map((p) => (axis === "x"
      ? p.tx - p.centerX - p.corrX
      : p.ty - p.centerY - p.corrY));
    const sP = P.reduce((a, b) => a + b, 0);
    const sT = Tt.reduce((a, b) => a + b, 0);
    const sPP = P.reduce((a, b) => a + b * b, 0);
    const sPT = P.reduce((a, b, i) => a + b * Tt[i], 0);
    const denom = n * sPP - sP * sP;
    if (denom < 1e-6) return null; // 所有锚点预测几乎相同：没有信息量，不解增益
    const g = (n * sPT - sP * sT) / denom;
    const c = (sT - g * sP) / n;
    // 增益限制在 [0.3, 3]：超出说明锚点本身有问题（看错位置/头动了），不要盲目相信
    if (!(g > 0.3 && g < 3)) return null;
    return { g, c };
  }

  /** 重新求解增益与偏置（锚点数 ≥ 2 且位置有差异时） */
  function refitAnchor() {
    const fx = fitGain(anchorPts, "x");
    const fy = fitGain(anchorPts, "y");
    gain = { x: fx ? fx.g : 1, y: fy ? fy.g : 1 };
    offset = {
      x: fx ? clamp(fx.c, -1, 1) : 0,
      y: fy ? clamp(fy.c, -1, 1) : 0,
    };
    // 单轴没解出时，沿用"最后一个锚点的偏置差"（和旧的单点锚定行为一致）
    const last = anchorPts[anchorPts.length - 1];
    if (!fx) offset.x = clamp(last.tx - (last.centerX + gain.x * last.geoX + last.corrX), -1, 1);
    if (!fy) offset.y = clamp(last.ty - (last.centerY + gain.y * last.geoY + last.corrY), -1, 1);
  }

  return {
    inputMode,
    get samples() { return samples.length; },
    get ready() { return samples.length > 0; },
    get weights() { if (dirty) refit(); return { x: wx.map((v, i) => v + prior[i]), y: wy.map((v, i) => v + prior[i]), parts: [...parts] }; },
    observe(frame, target, { weight = 1 } = {}) {
      if (dirty) refit();
      const d = decompose(frame);
      if (!d || !target || !Number.isFinite(target.x) || !Number.isFinite(target.y)) return false;
      const rowX = rowFor(d, "x");
      const rowY = rowFor(d, "y");
      /*
       * 标签先扣掉"增益·先验几何 + 锚定偏置"：回归只学这之外的修正 (w − prior)，
       * 避免同一个偏移被锚定和回归各算一遍。
       */
      samples.push({
        rowX, rowY,
        cx: d.center[0] + gain.x * dot(rowX, prior) + offset.x,
        cy: d.center[1] + gain.y * dot(rowY, prior) + offset.y,
        x: clamp(target.x, -0.6, 1.6), y: clamp(target.y, -0.6, 1.6),
        weight: Math.max(0.05, weight),
      });
      if (samples.length > maxSamples) samples = samples.slice(-maxSamples);
      dirty = true;
      return true;
    },
    /**
     * 注视 {x, y}（视口归一化）时按一下：把当前预测与真值的差记为个体偏置，立刻生效。
     * 个体差异里最大的一项是视轴偏置（kappa 角）和坐姿，一个锚点就能消掉大部分。
     * 多个不同位置的锚点会额外解出每轴增益（见 anchorPts / refitAnchor），让"头转多远、准星走多远"
     * 也贴合这个人；同一位置重复锚定只刷新那一点，不会把增益解歪。
     */
    anchor(frame, target = { x: 0.5, y: 0.5 }) {
      // 不在这里推进稳定缓冲：frame 可能是倒计时 medoid（旧帧），推进会污染 ring。只读 headStable。
      // 头在动时锚定会把"头姿漂移"记成个体偏置，之后准星整体偏——拒绝，让 UI 提示"稳住再按"
      if (gate && !headStable) return false;
      const out = evaluate(frame);
      if (!out || !Number.isFinite(target?.x) || !Number.isFinite(target?.y)) return false;
      const rx = rowFor(out.d, "x");
      const ry = rowFor(out.d, "y");
      const pt = {
        px: out.raw.x, py: out.raw.y, tx: target.x, ty: target.y,
        centerX: out.d.center[0], centerY: out.d.center[1],
        // 先验几何（不含 gain/offset/回归）：gain 的最小二乘自变量
        geoX: dot(rx, prior), geoY: dot(ry, prior),
        // 回归相对先验的修正：当作已知量并入"偏置"一侧
        corrX: dot(rx, wx), corrY: dot(ry, wy),
      };
      // 同一目标位置（±0.03）已有点 → 替换；否则新增。最多保留 6 个点。
      const same = anchorPts.findIndex((p) => Math.hypot(p.tx - pt.tx, p.ty - pt.ty) < 0.03);
      if (same >= 0) anchorPts[same] = pt;
      else anchorPts.push(pt);
      if (anchorPts.length > 6) anchorPts = anchorPts.slice(-6);
      gain = { x: 1, y: 1 };
      offset = { x: 0, y: 0 };
      refitAnchor();
      this.observe(frame, target, { weight: anchorWeight });
      return true;
    },
    /** 有学习结果就用修正后的几何，否则纯几何；不可用的帧返回 null。头不稳时返回 null（调用方保持上一点）。 */
    predict(frame) {
      if (frame) updateStability(frame);
      if (gate && !headStable) return null;
      const out = evaluate(frame);
      if (!out) return null;
      return {
        x: clamp(out.raw.x, 0, 1),
        y: clamp(out.raw.y, 0, 1),
        source: samples.length ? "regression" : "geometry",
      };
    },
    /** 头部是否处于稳定状态（门控关闭时恒为 true）。 */
    get headStable() { return !gate || headStable; },
    /** 纯几何 + 锚定偏置（不含学习修正）。 */
    geometry(frame) {
      if (dirty) refit();
      const d = decompose(frame);
      if (!d) return null;
      const ones = [...prior];
      return {
        x: clamp(d.center[0] + gain.x * dot(rowFor(d, "x"), ones) + offset.x, 0, 1),
        y: clamp(d.center[1] + gain.y * dot(rowFor(d, "y"), ones) + offset.y, 0, 1),
        source: "geometry",
      };
    },
    /** 诊断：本帧的位姿、各分量与未裁剪预测（供“导出诊断”用）。 */
    debug(frame) {
      if (dirty) refit();
      const d = decompose(frame);
      if (!d) return null;
      const out = evaluate(frame);
      return {
        ...d, eye: d.eye, raw: out.raw,
        weights: { x: wx.map((v, i) => v + prior[i]), y: wy.map((v, i) => v + prior[i]) }, delta: { x: [...wx], y: [...wy] }, offset: { ...offset }, gain: { ...gain }, samples: samples.length,
      };
    },
    get anchorOffset() { return { ...offset }; },
    /** 多点锚定解出的每轴增益（1 = 未解出，沿用几何原值） */
    get anchorGain() { return { ...gain }; },
    /** 已记录的锚点数（去重后） */
    get anchorPoints() { return anchorPts.length; },
    /** 最近一帧的眼部信号来源：iris = 虹膜；look = blendshape 兜底；none = 头部模式 */
    get eyeSignalSource() { return lastSource; },
    reset() {
      samples = [];
      dirty = true;
      offset = { x: 0, y: 0 };
      anchorPts = [];
      gain = { x: 1, y: 1 };
      lastSource = "none";
      headRing = [];
      headStable = true; // 冷启动：缓冲为空 → 视为未知 → 放行
      wx = new Array(DIM).fill(0);
      wy = new Array(DIM).fill(0);
    },
    /** 加权残差（视口单位，用来看"现在到底准不准"）。 */
    residual() {
      if (dirty) refit();
      if (!samples.length) return null;
      let sum = 0;
      let total = 0;
      samples.forEach((s, index) => {
        const w = s.weight * decayFor(index);
        const px = s.cx + dot(s.rowX, wx);
        const py = s.cy + dot(s.rowY, wy);
        sum += w * Math.hypot(px - s.x, py - s.y);
        total += w;
      });
      return total > 0 ? sum / total : null;
    },
  };
}

/**
 * 目标磁吸。没有校准时剩下的几厘米误差，靠"把点吸到最近的可交互目标"吸收掉：
 * 只要视线大致落在目标附近，就会命中，而不是压在 1 像素上比手气。
 * targets: [{ x, y, ... }]（归一化坐标，可带 key）；radius: 归一化半径。
 */
export function snapToTarget(point, targets, { radius = 0.09 } = {}) {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  if (!Array.isArray(targets) || !targets.length) return null;
  let best = null;
  for (const target of targets) {
    if (!Number.isFinite(target?.x) || !Number.isFinite(target?.y)) continue;
    const distance = Math.hypot(point.x - target.x, point.y - target.y);
    if (distance > radius) continue;
    if (!best || distance < best.distance) best = { target, distance };
  }
  return best;
}
