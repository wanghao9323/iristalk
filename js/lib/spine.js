/* Signal spine: the input pipeline as navigable status. */

import { h } from "./dom.js";
import { L } from "./i18n.js";

const NODES = [
  { id: "camera", num: "01", zh: "画面", en: "Signal", route: "#/desktop" },
  { id: "calibration", num: "02", zh: "校准", en: "Calibrate", route: "#/desktop" },
  { id: "dwell", num: "03", zh: "停留", en: "Dwell", route: "#/desktop" },
  { id: "bridge", num: "04", zh: "桥接", en: "Bridge", route: "#/desktop" },
  { id: "safety", num: "05", zh: "安全", en: "Safety", route: "#/help" },
];

let el = null;
let state = {};
const nodes = new Map();

function defaults() {
  return {
    camera: { tone: "quiet", label: L("未启动", "Off"), value: L("摄像头", "Camera") },
    calibration: { tone: "warn", label: L("未校准", "Not calibrated"), value: L("9 点", "9-pt") },
    dwell: { tone: "brand", label: L("手动", "Manual"), value: "1.15s" },
    bridge: { tone: "quiet", label: L("离线", "Offline"), value: "127.0.0.1" },
    safety: { tone: "ok", label: L("点击关闭", "Clicks off"), value: L("急停可用", "Stop ready") },
  };
}

function render() {
  if (!el) return;
  const base = defaults();
  for (const node of NODES) {
    const s = state[node.id] || base[node.id];
    let button = nodes.get(node.id);
    if (!button) {
      button = h("button", {
        type: "button",
        dataset: { spine: node.id },
        onclick: () => { location.hash = node.route; },
      },
        h("span", { class: "spine-num" }),
        h("span", { class: "spine-label" }),
        h("span", { class: "spine-value mono" }),
        h("span", { class: "dot", "aria-hidden": "true" })
      );
      nodes.set(node.id, button);
      el.appendChild(button);
    }
    button.className = `spine-node is-${s.tone}`;
    button.setAttribute("aria-label", `${L(node.zh, node.en)}：${s.label}${s.value ? `，${s.value}` : ""}。${L("打开", "Open")} ${node.route}`);
    button.querySelector(".spine-num").textContent = node.num;
    button.querySelector(".spine-label").textContent = L(node.zh, node.en);
    button.querySelector(".spine-value").textContent = s.value || s.label;
    button.querySelector(".dot").className = `dot ${s.tone === "quiet" ? "" : s.tone}`.trim();
  }
}

export function mountSpine() {
  state = defaults();
  nodes.clear();
  el = h("aside", { class: "signal-spine", "aria-label": L("信号脊柱", "Signal spine") });
  render();
  return el;
}

export function updateSpine(patch) {
  if (!el) return;
  state = { ...state, ...patch };
  render();
}

export function resetSpine() {
  state = defaults();
  render();
}

export function unmountSpine() {
  el = null;
  state = {};
  nodes.clear();
}