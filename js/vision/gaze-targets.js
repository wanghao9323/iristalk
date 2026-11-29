/*
 * 目标级注视选择（gaze-to-target）
 *
 * 为什么要把问题换个提法：纯 RGB 摄像头拿不到角膜反射，屏幕绝对坐标在桌面距离
 * 上就是 2–5 cm 量级的误差（GazeCapture/iTracker 零校准 1.71/2.53 cm 已是外观模型
 * 上限），再优化回归也到不了像素级。但交互真正需要的不是坐标，而是
 * “我是不是在看这个按钮” —— 后者只要目标间距大于误差就能判对。
 *
 * 所以这里不做坐标平滑，而做三件事：
 * 1) collectTargets：直接把页面里真实可交互的元素（DOM）当目标集，中心与半径都
 *    从 getBoundingClientRect 来，视口归一化，和预测点的坐标系统完全一致；
 * 2) decide：把预测点当高斯均值，算每个目标的后验概率，取 top1，并要求
 *    “概率够高 + 领先第二名够多” 才算确定 —— 不确定就明说“不确定”，不硬选；
 * 3) createDwellGate：注视停留门控，同一个目标上稳定停留 N 毫秒才触发选中，
 *    杜绝“视线扫过就误点”。半径随当前残差自适应：越准就要求越准。
 */

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const finite = (v) => Number.isFinite(Number(v));

/** 视口归一化中心与等效半径（取 bbox 长短边的几何平均的一半，圆形/方形都好用） */
function targetFromRect(el, rect, index) {
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  const cx = (rect.left + rect.width / 2) / vw;
  const cy = (rect.top + rect.height / 2) / vh;
  const rw = rect.width / vw;
  const rh = rect.height / vh;
  const label = (
    el.getAttribute("aria-label")
    || el.getAttribute("title")
    || el.textContent
    || ""
  ).replace(/\s+/g, " ").trim().slice(0, 40);
  return {
    el,
    key: el.dataset.gazeKey || `g${index}`,
    label,
    rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
    cx,
    cy,
    radius: clamp(Math.sqrt(Math.max(rw * rh, 1e-6)) / 2, 0.012, 0.25),
  };
}

/**
 * 收集当前页面上“看得见、点得到、不算太小”的可交互元素。
 * 默认跳过被禁用、被隐藏、以及显式标了 data-gaze-ignore 的元素
 * （试用层自己的按钮就标了这个，避免视线选中自己造成自激）。
 */
export function collectTargets(root = document, { minSize = 26, limit = 40, exclude = [] } = {}) {
  if (!root?.querySelectorAll) return [];
  const selector = [
    "button", "a[href]", "input:not([type=hidden])", "select", "textarea",
    '[role="button"]', '[role="tab"]', '[role="menuitem"]', '[tabindex]:not([tabindex="-1"])',
  ].join(",");
  const found = [];
  for (const el of root.querySelectorAll(selector)) {
    if (!el || el.disabled) continue;
    if (el.closest("[data-gaze-ignore]")) continue;
    if (exclude.some((node) => node && (node === el || node.contains?.(el)))) continue;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width < minSize || rect.height < minSize) continue;
    if (rect.bottom <= 0 || rect.right <= 0) continue;
    if (rect.top >= window.innerHeight || rect.left >= window.innerWidth) continue;
    let style;
    try { style = window.getComputedStyle(el); } catch { style = null; }
    if (!style) continue;
    if (style.visibility === "hidden" || style.display === "none") continue;
    if (Number(style.opacity) < 0.2) continue;
    found.push(targetFromRect(el, rect, found.length));
    if (found.length >= limit) break;
  }
  return found;
}

/**
 * 把预测点当高斯均值给每个目标打分。
 * sigma 是“当前这一路的可信半径”（归一化），由 decide 的调用方按残差给。
 */
export function scoreTargets(point, targets, { sigma = 0.12 } = {}) {
  if (!point || !Array.isArray(targets) || !targets.length) return [];
  if (!finite(point.x) || !finite(point.y)) return [];
  const s = clamp(Number(sigma) || 0.12, 0.02, 0.5);
  const rows = [];
  let total = 0;
  for (const target of targets) {
    if (!finite(target.cx) || !finite(target.cy)) continue;
    const d = Math.hypot(point.x - target.cx, point.y - target.cy);
    // 目标半径越大，等效 sigma 越大：小图标需要更准，大按钮容错更多
    const eff = Math.hypot(s, target.radius * 0.7);
    const p = Math.exp(-(d * d) / (2 * eff * eff));
    rows.push({ target, distance: d, p });
    total += p;
  }
  if (!total) return [];
  for (const row of rows) row.posterior = row.p / total;
  rows.sort((a, b) => b.posterior - a.posterior);
  return rows;
}

/**
 * 判定 top1 是否“够确定”。
 *  - posterior 达到 minPosterior；
 *  - 领先第二名达到 margin（避免两个相邻按钮来回跳）；
 *  - 距离不超过 target.radius + slack（避免“屏幕另一头的大按钮”靠尺寸赢得概率）。
 * 返回 { target, posterior, margin, confident, candidates }
 */
export function decide(point, targets, {
  sigma = 0.10, minStrength = 0.5, minRatio = 2.5, slack = 0.06,
} = {}) {
  const ranked = scoreTargets(point, targets, { sigma });
  if (!ranked.length) {
    return { target: null, strength: 0, posterior: 0, ratio: 0, confident: false, candidates: 0, ranked: [] };
  }
  const first = ranked[0];
  const second = ranked[1] || null;
  // 判“确定”用未归一化的相似度，不用归一化后验：
  // 页面上有 30 个控件时，即使正对着一个按钮，归一化后验也只有 10–20%，
  // 拿它当阈值等于永远判不确定。真正该问的是“我离这个目标够近吗、比其他候选近得多吗”。
  const strength = first.p;
  const ratio = second && second.p > 0 ? first.p / second.p : Infinity;
  const close = first.distance <= first.target.radius + slack;
  const confident = strength >= minStrength && ratio >= minRatio && close;
  return {
    target: first.target,
    strength,
    posterior: first.posterior,
    ratio,
    confident,
    candidates: ranked.length,
    ranked: ranked.slice(0, 6),
  };
}

/** 残差 → 可信半径：残差 0 时 6%，每 1% 残差加 2.4%，上限 28% */
export function sigmaForResidual(residual) {
  // 注意 Number(null) === 0，所以必须先把“没有残差”与“残差为 0”分开
  if (residual === null || residual === undefined) return 0.10;
  const value = Number(residual);
  if (!Number.isFinite(value)) return 0.10;
  return clamp(0.06 + Math.max(0, value) * 2.4, 0.06, 0.28);
}

/**
 * 注视停留门控。同一个目标上连续停留 dwellMs 才返回 state:"selected"，
 * 只触发一次（要重新选必须先离开或 reset），避免一直按住就连续触发。
 */
export function createDwellGate({ dwellMs = 700 } = {}) {
  let key = null;
  let since = 0;
  let fired = false;
  return {
    get current() { return key; },
    update(target, now) {
      const next = target?.key || null;
      if (!next) {
        key = null;
        since = 0;
        fired = false;
        return { state: "idle", progress: 0, target: null };
      }
      if (next !== key) {
        key = next;
        since = Number.isFinite(now) ? now : Date.now();
        fired = false;
      }
      const elapsed = (Number.isFinite(now) ? now : Date.now()) - since;
      const progress = clamp(elapsed / Math.max(1, dwellMs), 0, 1);
      if (progress >= 1 && !fired) {
        fired = true;
        return { state: "selected", progress: 1, target };
      }
      return { state: fired ? "held" : "dwelling", progress, target };
    },
    reset() {
      key = null;
      since = 0;
      fired = false;
    },
  };
}



