/* Action registry + command palette. No new permissions; runs existing page functions. */

import { h, clear, icon, toast } from "./dom.js";
import { L } from "./i18n.js";
import { store } from "./store.js";

const RECENT_KEY = "actions.recent";
const registry = new Map();
let overlay = null;
let input = null;
let list = null;
let rows = [];
let active = 0;
let previousFocus = null;

function recentIds() {
  const v = store.get(RECENT_KEY, []);
  return Array.isArray(v) ? v : [];
}

export function registerActions(actions) {
  const ids = [];
  for (const a of actions) {
    if (!a || !a.id || typeof a.run !== "function") continue;
    registry.set(a.id, a);
    ids.push(a.id);
  }
  return () => { for (const id of ids) registry.delete(id); };
}

export function listActions() {
  const recent = recentIds();
  return [...registry.values()]
    .map((a) => ({
      ...a,
      enabled: a.isEnabled ? a.isEnabled() !== false : true,
      reason: a.reason ? a.reason() : "",
    }))
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      const ra = recent.indexOf(a.id);
      const rb = recent.indexOf(b.id);
      if (ra !== -1 || rb !== -1) return (ra === -1 ? 99 : ra) - (rb === -1 ? 99 : rb);
      return String(a.zh).localeCompare(String(b.zh), "zh");
    });
}

function matches(a, q) {
  if (!q) return true;
  const hay = [a.zh, a.en, ...(a.aliases || [])].join(" ").toLowerCase();
  return hay.includes(q.toLowerCase());
}

export function isPaletteOpen() { return !!overlay; }

export function openPalette() {
  if (overlay) return;
  previousFocus = document.activeElement;
  overlay = h("div", {
    class: "palette-overlay",
    onPointerdown: (ev) => { if (ev.target === overlay) closePalette(); },
    onkeydown: onKey,
  },
    h("div", { class: "palette", role: "dialog", "aria-modal": "true", "aria-label": L("动作面板", "Action palette") },
      h("div", { class: "palette-head" },
        icon("search", 18),
        input = h("input", {
          class: "palette-input",
          type: "text",
          placeholder: L("搜索动作…", "Search actions…"),
          role: "combobox",
          "aria-expanded": "true",
          "aria-controls": "palette-list",
          autocomplete: "off",
          oninput: () => renderRows(),
        })
      ),
      list = h("div", { class: "palette-list", id: "palette-list", role: "listbox" })
    )
  );
  (document.fullscreenElement || document.getElementById("overlay-root")).appendChild(overlay);
  renderRows();
  input?.focus();
}

export function closePalette() {
  if (!overlay) return;
  overlay.remove();
  overlay = null;
  input = null;
  list = null;
  rows = [];
  active = 0;
  if (previousFocus && typeof previousFocus.focus === "function") {
    try { previousFocus.focus(); } catch { /* ignore */ }
  }
  previousFocus = null;
}

export function togglePalette() {
  if (overlay) closePalette();
  else openPalette();
}

function renderRows() {
  if (!list) return;
  const q = input?.value.trim() || "";
  rows = listActions().filter((a) => matches(a, q));
  active = Math.min(active, Math.max(0, rows.length - 1));
  clear(list);
  if (!rows.length) {
    list.appendChild(h("p", { class: "palette-empty", text: L("没有匹配的动作。", "No matching actions.") }));
    input?.removeAttribute("aria-activedescendant");
    return;
  }
  rows.forEach((a, i) => {
    list.appendChild(h("button", {
      type: "button",
      class: `palette-row${i === active ? " is-active" : ""}`,
      id: `palette-row-${i}`,
      role: "option",
      "aria-selected": i === active ? "true" : "false",
      "aria-disabled": a.enabled ? null : "true",
      dataset: { actionId: a.id },
      onclick: () => runAction(a.id),
      onpointerenter: () => { active = i; paintActive(); },
    },
      h("span", { class: "palette-label", text: L(a.zh, a.en) }),
      a.enabled ? null : h("span", { class: "palette-reason", text: a.reason || L("当前不可用", "Unavailable") })
    ));
  });
  paintActive();
}

function paintActive() {
  if (!list) return;
  [...list.querySelectorAll(".palette-row")].forEach((el, i) => {
    el.classList.toggle("is-active", i === active);
    el.setAttribute("aria-selected", i === active ? "true" : "false");
  });
  const el = list.querySelector(`#palette-row-${active}`);
  if (el) {
    input?.setAttribute("aria-activedescendant", el.id);
    el.scrollIntoView({ block: "nearest" });
  }
}

function onKey(ev) {
  if (ev.key === "Escape") { ev.preventDefault(); closePalette(); return; }
  if (ev.key === "Tab") {
    const focusables = [...overlay.querySelectorAll("input, button:not([aria-disabled='true'])")].filter((el) => el.offsetParent !== null);
    if (!focusables.length) return;
    const idx = focusables.indexOf(document.activeElement);
    ev.preventDefault();
    const next = ev.shiftKey ? (idx <= 0 ? focusables.length - 1 : idx - 1) : (idx === focusables.length - 1 ? 0 : idx + 1);
    focusables[next].focus();
    return;
  }
  if (ev.key === "ArrowDown") { ev.preventDefault(); active = Math.min(active + 1, rows.length - 1); paintActive(); return; }
  if (ev.key === "ArrowUp") { ev.preventDefault(); active = Math.max(active - 1, 0); paintActive(); return; }
  if (ev.key === "Enter") {
    if (document.activeElement !== input) return;
    ev.preventDefault();
    const a = rows[active];
    if (a) runAction(a.id);
  }
}

export function runAction(id) {
  const a = registry.get(id);
  if (!a) return false;
  if (a.isEnabled && a.isEnabled() === false) return false;
  store.set(RECENT_KEY, [id, ...recentIds().filter((x) => x !== id)].slice(0, 12));
  closePalette();
  try {
    const result = a.run();
    if (result && typeof result.then === "function") {
      Promise.resolve(result).catch((err) => {
        toast(String(err?.message || err), { type: "danger" });
      });
    }
    return true;
  } catch (err) {
    toast(String(err?.message || err), { type: "danger" });
    return false;
  }
}