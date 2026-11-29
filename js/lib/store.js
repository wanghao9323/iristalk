/* Namespaced localStorage with safe JSON access.
   Keys are versioned so a future data-shape change can't silently poison reads. */

import {
  calibrationContextKey,
  createCalibrationContext,
  isCalibrationCompatible,
} from "../vision/calib.js";

const PREFIX = "oh.v2.";
const memory = new Map();
let available = true;

try {
  const probe = `${PREFIX}probe`;
  localStorage.setItem(probe, "1");
  localStorage.removeItem(probe);
} catch {
  available = false;
}

function readRaw(key) {
  const prefixed = PREFIX + key;
  if (memory.has(prefixed)) return memory.get(prefixed);
  if (!available) return null;
  try {
    return localStorage.getItem(prefixed);
  } catch {
    return null;
  }
}

function writeRaw(key, value) {
  const prefixed = PREFIX + key;
  if (!available) {
    memory.set(prefixed, value);
    return;
  }
  try {
    localStorage.setItem(prefixed, value);
    memory.delete(prefixed);
  } catch {
    // Quota or privacy mode: fall back to memory for this session.
    memory.set(prefixed, value);
  }
}

function removeRaw(key) {
  memory.delete(PREFIX + key);
  if (!available) return;
  try {
    localStorage.removeItem(PREFIX + key);
  } catch {
    /* ignore */
  }
}

export const store = {
  get(key, fallback = null) {
    const raw = readRaw(key);
    if (raw === null) return fallback;
    try {
      const parsed = JSON.parse(raw);
      return parsed === undefined ? fallback : parsed;
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      writeRaw(key, JSON.stringify(value));
    } catch {
      /* circular or unserialisable: ignore */
    }
    return value;
  },
  remove(key) {
    removeRaw(key);
  },
  keys() {
    const out = [...memory.keys()]
      .filter((k) => k.startsWith(PREFIX))
      .map((k) => k.slice(PREFIX.length));
    if (!available) return out;
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const k = localStorage.key(i);
        if (k && k.startsWith(PREFIX) && !memory.has(k)) out.push(k.slice(PREFIX.length));
      }
    } catch {
      /* ignore */
    }
    return out;
  },
  clearAll() {
    for (const key of this.keys()) removeRaw(key);
    memory.clear();
  },
  isPersistent() {
    return available;
  },
};

export const DEFAULTS = {
  prefs: {
    theme: null,
    lang: null,
    reducedEffects: false,
  },
  settings: {
    dwellMs: 1150,
    smoothing: 0.42,
    maxSpeed: 0.62,
    clickEnabled: false,
    voiceRate: 1,
    autoSpeak: true,
    voiceURI: "",
    rememberCalibration: true,
    showGhost: true,
    screenMode: "web",
    gazeMode: "hybrid",
    calibPoints: 9,
    deviceId: "",
    // 采集分辨率：sd 640×480 / hd 1280×720 / fhd 1920×1080。见 face.js CAMERA_PRESETS。
    cameraResolution: "fhd",
  },
  favorites: [],
  recent: [],
  consent: false,
};

export function getPrefs() {
  const stored = store.get("prefs");
  const prefs = { ...DEFAULTS.prefs, ...(stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {}) };
  // Migrate the flat keys written by an early build (oh.v2.prefs.lang).
  let migrated = false;
  for (const key of ["lang", "theme"]) {
    if (prefs[key] == null) {
      const legacy = store.get(`prefs.${key}`);
      if (legacy === "en" || legacy === "zh" || legacy === "light" || legacy === "dark") {
        prefs[key] = legacy;
        migrated = true;
      }
    }
    store.remove(`prefs.${key}`);
  }
  if (migrated) store.set("prefs", prefs);
  return prefs;
}

export function setPref(key, value) {
  const next = { ...getPrefs(), [key]: value };
  store.set("prefs", next);
  return next;
}

export function getSettings() {
  return { ...DEFAULTS.settings, ...(store.get("settings") || {}) };
}

export function setSetting(key, value) {
  const next = { ...getSettings(), [key]: value };
  store.set("settings", next);
  return next;
}

export function getFavorites() {
  const value = store.get("favorites");
  return Array.isArray(value) ? value.filter((x) => typeof x === "string") : [];
}

export function toggleFavorite(id) {
  const list = getFavorites();
  const idx = list.indexOf(id);
  if (idx >= 0) list.splice(idx, 1);
  else list.unshift(id);
  const capped = list.slice(0, 80);
  store.set("favorites", capped);
  return capped;
}

export function getCalibration() {
  const c = store.get("calib");
  if (!c || typeof c !== "object" || !c.model) return null;
  return c;
}

export function setCalibration(profile) {
  store.set("calib", profile);
}

function calibrationModelBound(space, model, envelope) {
  return model?.space === space
    && envelope?.space === space
    && model.inputMode === envelope.inputMode
    && model.viewport?.width === envelope.viewport?.width
    && model.viewport?.height === envelope.viewport?.height;
}

function storedCalibrationEnvelope(model, entry, profile, space) {
  return model?.context || model?.calibrationContext || entry?.context
    || (profile.space === space ? profile.context : null);
}

/** Calibration is per mapping space and compatibility envelope. */
export function getCalibrationModel(space = "viewport", context = null) {
  const c = getCalibration();
  if (!c) return null;
  if (context) {
    const key = calibrationContextKey(context);
    const entry = (key && c.models?.[key]) || c.models?.[space];
    const model = entry?.model || entry || (c.space === space ? c.model : null);
    if (!model) return null;
    const envelope = storedCalibrationEnvelope(model, entry, c, space);
    if (!envelope || !calibrationModelBound(space, model, envelope)
        || !isCalibrationCompatible({ ...model, context: envelope }, context)) return null;
    return model;
  }
  const entry = c.models?.[space];
  const model = entry?.model || entry || (c.model && (c.model.space || "viewport") === space ? c.model : null);
  if (!model) return null;
  const envelope = storedCalibrationEnvelope(model, entry, c, space);
  if (!envelope) return model;
  return calibrationModelBound(space, model, envelope)
    && isCalibrationCompatible({ ...model, context: envelope }, envelope) ? model : null;
}

export function saveCalibrationModel(space, model, { error = null, grade = null, context = null } = {}) {
  const current = getCalibration() || {};
  const models = { ...(current.models || {}) };
  const savedAt = Date.now();
  const envelope = context || model.context || model.calibrationContext || null;
  let boundModel = model;
  if (envelope) {
    if (!isCalibrationCompatible({ context: envelope }, envelope)) {
      throw new Error("校准环境上下文无效（invalid calibration context）。");
    }
    const normalised = createCalibrationContext(envelope);
    if (!calibrationModelBound(space, model, normalised)) {
      throw new Error("校准模型与空间、输入模式或视口上下文不一致。");
    }
    boundModel = { ...model, context: normalised };
  }
  const entry = {
    model: boundModel,
    error: error || model.error,
    grade: grade || model.grade,
    context: envelope ? boundModel.context : null,
    savedAt,
  };
  models[space] = entry;
  const key = envelope ? calibrationContextKey(boundModel.context) : null;
  if (key) models[key] = entry;
  const profile = {
    version: 2,
    models,
    model: boundModel,
    space,
    inputMode: model.inputMode,
    context: entry.context,
    savedAt,
  };
  setCalibration(profile);
  return profile;
}

export function clearCalibration() {
  store.remove("calib");
}

export function getBridgeToken() {
  const t = store.get("bridge.token");
  return typeof t === "string" ? t : "";
}

export function setBridgeToken(token) {
  if (token) store.set("bridge.token", token);
  else store.remove("bridge.token");
}

export function getConsent() {
  try {
    return sessionStorage.getItem("oh.v2.consent") === "1";
  } catch {
    return false;
  }
}

export function setConsent(value) {
  try {
    if (value) sessionStorage.setItem("oh.v2.consent", "1");
    else sessionStorage.removeItem("oh.v2.consent");
  } catch {
    /* ignore */
  }
}

export function storageSummary() {
  const keys = store.keys();
  return {
    persistent: store.isPersistent(),
    keys,
    favorites: getFavorites().length,
    calibration: !!getCalibration(),
    bridgeToken: !!getBridgeToken(),
  };
}