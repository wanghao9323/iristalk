/* Local-only speech synthesis. One source of truth for voice state + status. */

import { L } from "./i18n.js";

const listeners = new Set();
let voices = [];
let unlocked = false;
let speaking = false;
let lastError = "";
let queueToken = 0;
let activeUtterance = null;
let activeResolve = null;

function refreshVoices() {
  if (!("speechSynthesis" in window)) return;
  try {
    voices = window.speechSynthesis.getVoices() || [];
  } catch {
    voices = [];
  }
  emit();
}

function emit() {
  const status = getTtsStatus();
  for (const fn of listeners) fn(status);
}

export function initTts() {
  if (!("speechSynthesis" in window)) return;
  refreshVoices();
  if (typeof window.speechSynthesis.addEventListener === "function") {
    window.speechSynthesis.addEventListener("voiceschanged", refreshVoices);
  } else {
    window.speechSynthesis.onvoiceschanged = refreshVoices;
  }
  // Some engines populate voices asynchronously only after a user gesture.
  setTimeout(refreshVoices, 400);
}

export function isSpeechSupported() {
  return "speechSynthesis" in window && "SpeechSynthesisUtterance" in window;
}

export function unlockTts() {
  if (!isSpeechSupported()) return false;
  try {
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    u.rate = 2;
    window.speechSynthesis.speak(u);
    window.speechSynthesis.cancel();
    unlocked = true;
    refreshVoices();
    return true;
  } catch {
    return false;
  }
}

function pickVoice(langHint, preferredURI) {
  if (!voices.length) return null;
  if (preferredURI) {
    const exact = voices.find((v) => v.voiceURI === preferredURI);
    if (exact) return exact;
  }
  const hint = (langHint || "zh").toLowerCase();
  const matching = voices.filter((v) => (v.lang || "").toLowerCase().startsWith(hint));
  if (!matching.length) return null;
  const local = matching.filter((v) => v.localService);
  const pool = local.length ? local : matching;
  const preferredNames = /xiaoxiao|xiaoyi|huihui|tingting|yaoyao|meijia|natural|female|女/i;
  return pool.find((v) => preferredNames.test(v.name)) || pool[0];
}

function splitChunks(text, max = 160) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const parts = clean.match(/[^。！？!?；;\n]+[。！？!?；;\n]?/g) || [clean];
  const out = [];
  let buf = "";
  for (const part of parts) {
    if ((buf + part).length > max && buf) {
      out.push(buf);
      buf = part;
    } else {
      buf += part;
    }
  }
  if (buf) out.push(buf);
  return out;
}

export function speak(text, opts = {}) {
  if (!isSpeechSupported()) {
    lastError = L("此浏览器不支持本机语音合成。", "This browser does not support local speech synthesis.");
    emit();
    return Promise.resolve(false);
  }
  const clean = String(text || "").trim();
  if (!clean) return Promise.resolve(false);

  stopSpeak();
  const token = ++queueToken;
  unlocked = true;
  speaking = true;
  lastError = "";
  emit();

  const uiLang = document.documentElement.lang || "zh-CN";
  const langHint = opts.lang || (uiLang.startsWith("en") ? "en" : "zh");
  const voice = pickVoice(langHint, opts.voiceURI);
  if (!voice) {
    lastError = langHint === "zh"
      ? L("系统未安装中文语音，已尝试使用默认音色。", "No Chinese system voice was found; using the default voice.")
      : L("系统未找到对应语言的语音，已尝试使用默认音色。", "No matching system voice found; using the default voice.");
  }
  const chunks = splitChunks(clean);
  const rate = Math.min(1.6, Math.max(0.6, Number(opts.rate) || 1));

  return new Promise((resolve) => {
    const finish = (value) => {
      if (activeResolve === finish) activeResolve = null;
      resolve(value);
    };
    activeResolve = finish;
    let i = 0;
    const next = () => {
      if (token !== queueToken) {
        speaking = false;
        emit();
        finish(false);
        return;
      }
      if (i >= chunks.length) {
        speaking = false;
        activeUtterance = null;
        if (opts.onEnd) opts.onEnd();
        emit();
        finish(true);
        return;
      }
      const u = new SpeechSynthesisUtterance(chunks[i]);
      i += 1;
      u.lang = voice ? voice.lang : (langHint === "en" ? "en-US" : "zh-CN");
      u.rate = rate;
      if (voice) u.voice = voice;
      if (opts.pitch) u.pitch = opts.pitch;
      if (opts.volume !== undefined) u.volume = opts.volume;
      u.onstart = () => {
        if (i === 1 && opts.onStart) opts.onStart();
      };
      u.onend = () => {
        if (token === queueToken) next();
      };
      u.onerror = (ev) => {
        if (token !== queueToken) return;
        if (ev.error === "interrupted" || ev.error === "canceled") {
          speaking = false;
          activeUtterance = null;
          emit();
          finish(false);
          return;
        }
        lastError = L("语音播放失败：", "Speech failed: ") + (ev.error || "unknown");
        speaking = false;
        activeUtterance = null;
        emit();
        finish(false);
      };
      activeUtterance = u;
      try {
        window.speechSynthesis.speak(u);
      } catch (err) {
        lastError = String(err.message || err);
        speaking = false;
        activeUtterance = null;
        emit();
        finish(false);
      }
    };
    next();
  });
}

export function stopSpeak() {
  queueToken += 1;
  const finish = activeResolve;
  activeResolve = null;
  if (finish) finish(false);
  if (isSpeechSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }
  if (activeUtterance) activeUtterance = null;
  speaking = false;
  emit();
}

export function getTtsStatus() {
  const zhVoices = voices.filter((v) => (v.lang || "").toLowerCase().startsWith("zh"));
  const enVoices = voices.filter((v) => (v.lang || "").toLowerCase().startsWith("en"));
  return {
    supported: isSpeechSupported(),
    unlocked,
    speaking,
    used: false,
    voiceCount: voices.length,
    zhVoices,
    enVoices,
    currentVoice: pickVoice((document.documentElement.lang || "zh").startsWith("en") ? "en" : "zh"),
    lastError,
    localOnly: true,
  };
}

export function onTtsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}