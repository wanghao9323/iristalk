/* Language state + tiny bilingual helper. Page re-render happens on change. */

import { getPrefs, setPref } from "./store.js";

const listeners = new Set();

export function currentLang() {
  return getPrefs().lang === "en" ? "en" : "zh";
}

export function isZh() {
  return currentLang() === "zh";
}

/** Pick copy by current language. */
export function L(zh, en) {
  return currentLang() === "zh" ? zh : en;
}

/** Pick an array by current language. */
export function LA(zh, en) {
  return currentLang() === "zh" ? zh : en;
}

export function setLang(lang, { persist = true } = {}) {
  const next = lang === "en" ? "en" : "zh";
  if (persist) setPref("lang", next);
  document.documentElement.lang = next === "en" ? "en" : "zh-CN";
  for (const fn of listeners) fn(next);
}

export function onLangChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function applyLangToDocument() {
  document.documentElement.lang = currentLang() === "en" ? "en" : "zh-CN";
}