/* Tiny DOM helpers. No dependencies. */

import { L } from "./i18n.js";
import { icon } from "./icons.js";

export { icon };

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === "class" || key === "className") {
      el.className = Array.isArray(value) ? value.filter(Boolean).join(" ") : String(value);
    } else if (key === "style" && typeof value === "object") {
      for (const [prop, val] of Object.entries(value)) {
        if (prop.startsWith("--")) el.style.setProperty(prop, String(val));
        else el.style[prop] = val;
      }
    } else if (key === "dataset" && typeof value === "object") {
      Object.assign(el.dataset, value);
    } else if (key.startsWith("on") && typeof value === "function") {
      el.addEventListener(key.slice(2).toLowerCase(), value);
    } else if (key === "html") {
      el.innerHTML = value;
    } else if (key === "text") {
      el.textContent = value;
    } else if (key === "ref" && typeof value === "function") {
      value(el);
    } else if (value === true) {
      el.setAttribute(key, "");
    } else {
      el.setAttribute(key, String(value));
    }
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function frag(...children) {
  const f = document.createDocumentFragment();
  append(f, children);
  return f;
}

export function clear(el) {
  while (el && el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function clamp(value, min, max) {
  return value < min ? min : value > max ? max : value;
}

export function fmt(n, digits = 0) {
  const v = Number(n);
  if (!Number.isFinite(v)) return "—";
  return v.toLocaleString(undefined, { maximumFractionDigits: digits, minimumFractionDigits: digits });
}

export function pct(v) {
  return `${Math.round(clamp(v, 0, 1) * 100)}%`;
}

export function debounce(fn, ms = 180) {
  let t = 0;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function prefersReducedMotion() {
  return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function isDesktopViewport() {
  return window.matchMedia("(pointer: fine)").matches && window.innerWidth >= 900;
}

/* ---------- toast ---------- */

export function toast(message, { type = "info", duration = 3200 } = {}) {
  const root = document.getElementById("toast-root");
  if (!root) return;
  // 同一句话不重复堆叠：校准/桥接这类“环境又变了”的提示一秒能触发好几次，
  // 堆三块一样的红条只会把页面内容全挡住。重复时只保留最新一条并重新计时。
  const existing = Array.from(root.children).find((node) => node.dataset.message === message && node.dataset.type === type);
  if (existing) existing.remove();
  const MAX_TOASTS = 3;
  const live = Array.from(root.children);
  if (live.length >= MAX_TOASTS) live.slice(0, live.length - MAX_TOASTS + 1).forEach((node) => node.remove());
  const iconName = type === "ok" ? "check" : type === "warn" ? "warn" : type === "danger" ? "danger" : "info";
  const node = h("div", { class: "toast", role: "status" },
    icon(iconName, 18),
    h("span", { text: message })
  );
  node.dataset.message = message;
  node.dataset.type = type;
  root.appendChild(node);
  setTimeout(() => {
    node.classList.add("toast-out");
    setTimeout(() => node.remove(), 260);
  }, duration);
}

/* ---------- modal ---------- */

let lastFocused = null;
let activeModal = null;
let activeModalDismiss = null;
let activeKeyboardHandler = null;

export function closeModal() {
  if (!activeModal) return;
  const onDismiss = activeModalDismiss;
  activeModalDismiss = null;
  if (activeKeyboardHandler) {
    document.removeEventListener("keydown", activeKeyboardHandler);
    activeKeyboardHandler = null;
  }
  activeModal.remove();
  activeModal = null;
  document.body.style.overflow = "";
  if (lastFocused && typeof lastFocused.focus === "function") {
    try { lastFocused.focus(); } catch { /* ignore */ }
  }
  lastFocused = null;
  if (onDismiss) onDismiss();
}

export function modal({ title, body, actions = [], dismissible = true, tone = "default", labelledBy, onDismiss }) {
  closeModal();
  lastFocused = document.activeElement;
  const titleId = labelledBy || `modal-title-${Math.random().toString(36).slice(2, 8)}`;
  const titleNode = title ? h("h2", { id: titleId }, title) : null;
  const actionNodes = actions.map((a) =>
    h("button", {
      type: "button",
      class: a.class || (a.primary ? "btn btn-primary" : "btn"),
      onClick: () => {
        const result = a.onClick ? a.onClick() : undefined;
        if (result !== false && a.keepOpen !== true) closeModal();
      },
    }, a.label)
  );
  const dialog = h("div", {
    class: "modal",
    role: "dialog",
    "aria-modal": "true",
    "aria-labelledby": titleNode ? titleId : undefined,
    "aria-label": titleNode ? undefined : title,
  },
    h("div", { class: "row", style: { justifyContent: "space-between", alignItems: "flex-start" } },
      h("div", {},
        tone === "danger" ? h("span", { class: "chip chip-danger", style: { marginBottom: "10px" } }, icon("warn", 14), L("紧急确认", "Urgent check")) : null,
        tone === "warn" ? h("span", { class: "chip chip-warn", style: { marginBottom: "10px" } }, icon("info", 14), L("请确认", "Please confirm")) : null,
        titleNode
      ),
      dismissible ? h("button", {
        type: "button",
        class: "icon-btn",
        "aria-label": L("关闭", "Close"),
        onClick: closeModal,
      }, icon("x", 18)) : null
    ),
    h("div", { class: "stack", style: { "--stack-gap": "14px", marginTop: "12px" } }, body),
    actionNodes.length ? h("div", { class: "modal-actions" }, actionNodes) : null
  );
  const overlay = h("div", {
    class: "overlay",
    onPointerdown: (ev) => {
      if (dismissible && ev.target === overlay) closeModal();
    },
  }, dialog);
  document.getElementById("overlay-root").appendChild(overlay);
  activeModal = overlay;
  activeModalDismiss = onDismiss;
  document.body.style.overflow = "hidden";

  const keyboard = (ev) => {
    if (ev.key === "Escape" && dismissible) {
      ev.preventDefault();
      ev.stopPropagation();
      closeModal();
      return;
    }
    if (ev.key === "Tab") {
      const focusables = [...dialog.querySelectorAll(
        'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
      )].filter((el) => el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (ev.shiftKey && document.activeElement === first) {
        ev.preventDefault();
        last.focus();
      } else if (!ev.shiftKey && document.activeElement === last) {
        ev.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener("keydown", keyboard);
  activeKeyboardHandler = keyboard;
  const focusTarget = dialog.querySelector("button, [href], input, select, textarea");
  setTimeout(() => focusTarget && focusTarget.focus(), 20);
  return overlay;
}

export function confirmDialog({ title, message, confirmLabel = "确认", cancelLabel = "取消", tone = "warn", onEmergency = null }) {
  return new Promise((resolve) => {
    modal({
      title,
      tone,
      body: h("p", { style: { margin: 0 } }, message),
      actions: [
        ...(onEmergency ? [{
          label: L("立即停止", "Stop now"),
          class: "btn btn-danger",
          onClick: () => { void onEmergency(); return false; },
        }] : []),
        { label: cancelLabel, onClick: () => { resolve(false); } },
        { label: confirmLabel, primary: true, onClick: () => { resolve(true); } },
      ],
      onDismiss: () => resolve(false),
    });
  });
}

export async function copyText(text) {
  const value = String(text ?? "");
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall back for denied clipboard permissions or unsupported contexts.
    }
  }
  const ta = document.createElement("textarea");
  ta.value = value;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  try {
    ta.select();
    if (!document.execCommand("copy")) throw new Error("copy failed");
  } catch (err) {
    throw new Error(L("复制失败，请手动选择。", "Copy failed; select the text manually."), { cause: err });
  } finally {
    ta.remove();
  }
}