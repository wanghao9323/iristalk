/* Client for the local desktop bridge (Python, loopback only).
   The browser never sends images — only a normalized pointer + click events. */

import { L } from "./i18n.js";
import { getBridgeToken, setBridgeToken } from "./store.js";

export const BRIDGE_URL = "http://127.0.0.1:8898";

export function localSiteInfo() {
  const host = location.hostname;
  const localHost = host === "127.0.0.1" || host === "localhost" || host === "::1";
  const http = location.protocol === "http:";
  return {
    ok: localHost && http,
    localHost,
    http,
    reason: !localHost
      ? L(
          "当前页面不是在本机地址打开。浏览器会阻止 HTTPS 页面访问本地桥接，请用 start_site.bat 打开 http://127.0.0.1:8899。",
          "This page is not opened on a local address. Browsers block HTTPS pages from calling the local bridge. Open http://127.0.0.1:8899 via start_site.bat."
        )
      : !http
        ? L(
            "当前页面不是 HTTP。请用 http://127.0.0.1:8899 打开，HTTPS 页面无法访问本地桥接。",
            "This page is not served over HTTP. Open http://127.0.0.1:8899; HTTPS pages cannot call the local bridge."
          )
        : "",
  };
}

class BridgeError extends Error {
  constructor(message, status = 0, code = "") {
    super(message);
    this.name = "BridgeError";
    this.status = status;
    this.code = code;
  }
}

async function rawRequest(path, { method = "GET", body = null, token = "", timeout = 1600, signal = null, keepalive = false } = {}) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal?.aborted) {
    throw new BridgeError(L("操作已取消。", "The operation was cancelled."), 0, "cancelled");
  }
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${BRIDGE_URL}${path}`, {
      method,
      cache: "no-store",
      credentials: "omit",
      mode: "cors",
      keepalive,
      headers: {
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { "X-Bridge-Token": token } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      const msg = data?.error || `HTTP ${res.status}`;
      throw new BridgeError(msg, res.status, data?.code || "");
    }
    return data;
  } catch (err) {
    if (err instanceof BridgeError) throw err;
    if (err?.name === "AbortError") {
      if (signal?.aborted) {
        throw new BridgeError(L("操作已取消。", "The operation was cancelled."), 0, "cancelled");
      }
      throw new BridgeError(L("本地桥接响应超时。", "The local bridge timed out."), 0, "timeout");
    }
    throw new BridgeError(
      L(
        "无法连接本地桥接（端口 8898）。网站服务会自动启动它：稍等 2 秒后刷新本页重试；仍失败就双击 start_all.bat（或运行 bridge\\start_bridge.bat），并确认 8898 没有被其他程序占用。",
        "Cannot reach the local bridge on port 8898. The site server starts it automatically: wait about 2 seconds and reload; if it still fails, double-click start_all.bat (or run bridge\\start_bridge.bat) and make sure port 8898 is free."
      ),
      0,
      "network"
    );
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

const pendingOperations = new Set();
const sessionRevocations = new Map();

export function beginBridgeOperation() {
  const controller = new AbortController();
  const handle = { controller, generation: Symbol("bridge-operation") };
  pendingOperations.add(handle);
  return handle;
}

export function endBridgeOperation(handle) {
  pendingOperations.delete(handle);
}

export function cancelPendingBridgeOperations() {
  for (const handle of pendingOperations) handle.controller.abort();
  pendingOperations.clear();
}

export async function bridgeHealth({ signal = null } = {}) {
  const info = localSiteInfo();
  if (!info.ok) return { ok: false, reason: info.reason, local: false };
  try {
    const data = await rawRequest("/health", { timeout: 1100, signal });
    if (data?.ok !== true || data?.name !== "IrisTalk desktop bridge") {
      return {
        ok: false,
        local: true,
        reason: L(
          "端口 8898 返回了无效服务响应，未将其视为 IrisTalk 桥接。",
          "Port 8898 returned an invalid service response; it was not treated as the IrisTalk bridge."
        ),
        code: "invalid-service",
      };
    }
    const compatible = data?.protocolVersion === 1
      && Array.isArray(data?.capabilities)
      && ["desktop-input", "browser-control", "owned-start"].every((name) => data.capabilities.includes(name));
    if (!compatible) {
      return {
        ok: false,
        local: true,
        reason: L(
          "检测到旧版或不完整的 IrisTalk 桥接。请关闭旧桥接窗口，再双击“一键启动”更新启动器。",
          "An outdated or incomplete IrisTalk bridge was detected. Close the old bridge window and run the one-click launcher again."
        ),
        code: "incompatible-bridge",
      };
    }
    return { ...data, ok: true, local: true };
  } catch (err) {
    if (err?.code === "cancelled") throw err;
    return { ok: false, local: true, reason: err.message, code: err.code };
  }
}

export async function bridgeState(token = getBridgeToken(), { signal = null, timeout = 1600 } = {}) {
  if (!token) throw new BridgeError(L("还没有配对码（本机点一次“一键连接”即可自动完成配对）。", "No pairing code yet. Click “connect” once on this machine and pairing completes automatically."), 401, "no-token");
  return rawRequest("/state", { token, signal, timeout });
}

const BROWSER_INPUT_TIMEOUT = 3500;

const BROWSER_ACTION_NAMES = new Set([
  "new_tab", "close_tab", "address", "back", "forward", "reload", "stop",
  "scroll_up", "scroll_down", "scroll_top", "scroll_bottom", "find",
  "find_next", "find_close", "submit",
]);

function requireBrowserToken() {
  const token = getBridgeToken();
  if (!token) throw new BridgeError(L("请先填写并验证配对码。", "Enter and verify the pairing code first."), 401, "no-token");
  return token;
}

async function browserInputRequest(path, options) {
  try {
    return await rawRequest(path, options);
  } catch (error) {
    if (error instanceof BridgeError && ["cancelled", "timeout", "network"].includes(error.code)) {
      error.ambiguousBrowserInput = true;
    }
    throw error;
  }
}

export async function bridgeBrowserStatus({ signal = null } = {}) {
  return rawRequest("/browser/status", { token: requireBrowserToken(), signal, timeout: 1200 });
}

export async function bridgeBrowserWindows({ signal = null } = {}) {
  return rawRequest("/browser/windows", { token: requireBrowserToken(), signal, timeout: 1400 });
}

export async function bridgeBrowserBindTarget(windowId, { sessionId = "", signal = null } = {}) {
  return rawRequest("/browser/target", {
    method: "POST",
    token: requireBrowserToken(),
    body: { windowId, sessionId },
    signal,
    timeout: 1800,
  });
}

export async function bridgeBrowserClearTarget({ sessionId = "", signal = null } = {}) {
  return rawRequest("/browser/target/clear", {
    method: "POST",
    token: requireBrowserToken(),
    body: { sessionId },
    signal,
    timeout: 1200,
  });
}

export async function bridgeBrowserAction(action, { confirmed = false, sessionId = "", expectedAuthorizationEpoch = null, signal = null } = {}) {
  if (!BROWSER_ACTION_NAMES.has(action)) {
    throw new BridgeError(L("未知浏览器动作。", "Unknown browser action."), 400, "invalid-action");
  }
  return browserInputRequest("/browser/action", {
    method: "POST",
    token: requireBrowserToken(),
    body: { action, confirmed: confirmed === true, sessionId, expectedAuthorizationEpoch },
    signal,
    timeout: BROWSER_INPUT_TIMEOUT,
  });
}

export async function bridgeBrowserArmText({ seconds = 45, sessionId = "", expectedAuthorizationEpoch = null, signal = null } = {}) {
  return rawRequest("/browser/text/arm", {
    method: "POST",
    token: requireBrowserToken(),
    body: { userConfirmed: true, seconds, sessionId, expectedAuthorizationEpoch },
    signal,
    timeout: 1400,
  });
}

export async function bridgeBrowserTypeText(text, purpose, { sessionId = "", expectedAuthorizationEpoch = null, expectedWindowId = null, signal = null } = {}) {
  return browserInputRequest("/browser/type", {
    method: "POST",
    token: requireBrowserToken(),
    body: { text, purpose, sessionId, expectedAuthorizationEpoch, expectedWindowId },
    signal,
    timeout: BROWSER_INPUT_TIMEOUT,
  });
}

export async function bridgeBrowserDisarmText({ sessionId = "", signal = null, keepalive = false } = {}) {
  return rawRequest("/browser/text/disarm", {
    method: "POST",
    token: requireBrowserToken(),
    body: { sessionId },
    signal,
    keepalive,
    timeout: 1000,
  });
}

export async function bridgePair(token, { signal = null } = {}) {
  const clean = String(token || "").trim();
  if (!clean) throw new BridgeError(L("配对码不能为空。", "Pairing code cannot be empty."), 400, "empty");
  const state = await rawRequest("/state", { token: clean, signal });
  if (signal?.aborted) throw new BridgeError(L("操作已取消。", "The operation was cancelled."), 0, "cancelled");
  const valid = state
    && typeof state === "object"
    && !Array.isArray(state)
    && state.ok === true
    && Number.isInteger(state.sessionVersion)
    && state.sessionVersion >= 0
    && Number.isInteger(state.authorizationEpoch)
    && state.authorizationEpoch >= 0
    && typeof state.active === "boolean"
    && (!state.active || (typeof state.sessionId === "string" && state.sessionId.trim().length > 0));
  if (!valid) {
    throw new BridgeError(
      L("桥接返回了无效状态，配对码尚未保存。", "The bridge returned an invalid state; the pairing code was not saved."),
      200,
      "invalid-state",
    );
  }
  setBridgeToken(clean);
  return state;
}

async function requestDirectPairToken({ signal, timeout }) {
  const data = await rawRequest("/local/pair", { method: "POST", signal, timeout });
  const token = typeof data?.token === "string" ? data.token.trim() : "";
  if (data?.ok !== true || !token || token.length > 256 || /\s/.test(token)) {
    throw new BridgeError(
      L("自动配对返回了无效结果。请展开“手动配对”。", "Automatic pairing returned an invalid result. Open Manual pairing."),
      200,
      "pairing-invalid"
    );
  }
  return token;
}

async function verifyPairToken(token, { signal } = {}) {
  try {
    return await bridgePair(token, { signal });
  } catch (err) {
    if (err?.code !== "cancelled") setBridgeToken("");
    throw err;
  }
}

export async function bridgePairLocal({ signal = null, timeout = 1600 } = {}) {
  const site = localSiteInfo();
  if (!site.ok) throw new BridgeError(site.reason, 403, "local-site");
  if (signal?.aborted) throw new BridgeError(L("操作已取消。", "The operation was cancelled."), 0, "cancelled");
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(), timeout);
  let token = "";
  let source = "sidecar";
  try {
    const res = await fetch("/local/bridge/pair", {
      method: "POST",
      cache: "no-store",
      credentials: "same-origin",
      mode: "cors",
      redirect: "error",
      signal: controller.signal,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) {
      throw new BridgeError(
        L("无法自动配对。请展开“手动配对”，按页面提示操作。", "Automatic pairing is unavailable. Open Manual pairing and follow the on-page steps."),
        res.status,
        data?.code || "pairing-unavailable"
      );
    }
    token = typeof data?.token === "string" ? data.token.trim() : "";
    if (data?.ok !== true || !token || token.length > 256 || /\s/.test(token)) {
      throw new BridgeError(
        L("自动配对返回了无效结果。请展开“手动配对”。", "Automatic pairing returned an invalid result. Open Manual pairing."),
        res.status,
        "pairing-invalid"
      );
    }
  } catch (err) {
    if (err instanceof BridgeError && ![404, 405, 503].includes(err.status) && err.code !== "pairing-network") throw err;
    if (signal?.aborted) throw new BridgeError(L("操作已取消。", "The operation was cancelled."), 0, "cancelled");
    if (!(err instanceof BridgeError) && err?.name === "AbortError") {
      throw new BridgeError(L("本地自动配对响应超时。", "Local automatic pairing timed out."), 0, "timeout");
    }
    source = "direct";
    token = await requestDirectPairToken({ signal, timeout });
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
  try {
    return await verifyPairToken(token, { signal });
  } catch (err) {
    if (source === "sidecar" && err?.status === 401) {
      source = "direct";
      token = await requestDirectPairToken({ signal, timeout });
      return verifyPairToken(token, { signal });
    }
    throw err;
  }
}

export async function bridgeStart({
  allowClicks = false,
  userConfirmed = false,
  dryRun = null,
  expectedSessionVersion = null,
  startId = "",
  signal = null,
} = {}) {
  const token = getBridgeToken();
  if (!token) throw new BridgeError(L("请先填写并验证配对码。", "Enter and verify the pairing code first."), 401, "no-token");
  let expected = expectedSessionVersion;
  if (expected == null) {
    const current = await bridgeState(token, { signal });
    expected = current.sessionVersion;
  }
  return rawRequest("/start", {
    method: "POST",
    token,
    body: {
      allowClicks: !!allowClicks,
      userConfirmed: !!userConfirmed,
      dryRun,
      expectedSessionVersion: expected,
      ...(startId ? { startId } : {}),
    },
    signal,
  });
}

export async function bridgeArmClicks({ seconds = 180, sessionId = "", expectedAuthorizationEpoch = null, signal = null } = {}) {
  const token = getBridgeToken();
  return rawRequest("/arm", {
    method: "POST",
    token,
    body: { allowClicks: true, userConfirmed: true, seconds, sessionId, expectedAuthorizationEpoch },
    signal,
  });
}

export async function bridgeDisarmClicks({ sessionId = "", signal = null } = {}) {
  const token = getBridgeToken();
  return rawRequest("/clicks/disarm", {
    method: "POST",
    token,
    body: { sessionId },
    signal,
    timeout: 1000,
  });
}

export async function bridgeArmText({ seconds = 45, sessionId = "", expectedAuthorizationEpoch = null, signal = null } = {}) {
  const token = getBridgeToken();
  return rawRequest("/text/arm", {
    method: "POST",
    token,
    body: { userConfirmed: true, seconds, sessionId, expectedAuthorizationEpoch },
    signal,
    timeout: 1400,
  });
}

export async function bridgeDisarmText({ sessionId = "" } = {}) {
  const token = getBridgeToken();
  return rawRequest("/text/disarm", {
    method: "POST",
    token,
    body: { sessionId },
    timeout: 1000,
  });
}

export async function bridgeTypeText(text, { sessionId = "", expectedAuthorizationEpoch = null, signal = null } = {}) {
  const token = getBridgeToken();
  return rawRequest("/type", {
    method: "POST",
    token,
    body: { text: String(text ?? ""), sessionId, expectedAuthorizationEpoch },
    signal,
    timeout: 2400,
  });
}

export async function bridgeMove(x, y, { sessionId = "", expectedAuthorizationEpoch = null, signal = null } = {}) {
  const token = getBridgeToken();
  return rawRequest("/move", {
    method: "POST",
    token,
    body: { x, y, sessionId, expectedAuthorizationEpoch },
    signal,
    timeout: 900,
  });
}

export async function bridgeClick(x, y, { sessionId = "", expectedAuthorizationEpoch = null, signal = null } = {}) {
  const token = getBridgeToken();
  return rawRequest("/click", {
    method: "POST",
    token,
    body: { x, y, button: "left", sessionId, expectedAuthorizationEpoch },
    signal,
    timeout: 1400,
  });
}

export async function bridgeHeartbeat({ sessionId = "", sessionVersion = null, signal = null } = {}) {
  const token = getBridgeToken();
  return rawRequest("/heartbeat", {
    method: "POST",
    token,
    body: { sessionId, sessionVersion },
    signal,
    timeout: 1000,
  });
}

export async function bridgePause(reason = "page", { sessionId = "", signal = null, keepalive = false } = {}) {
  const token = getBridgeToken();
  return rawRequest("/pause", {
    method: "POST",
    token,
    body: { reason, ...(sessionId ? { sessionId } : {}) },
    signal,
    keepalive,
    timeout: 1000,
  });
}

export function revokeBridgeSession(session, reason = "page", { keepalive = true } = {}) {
  const sessionId = session?.sessionId;
  const sessionVersion = session?.sessionVersion;
  const startId = session?.startId;
  const valid = typeof sessionId === "string"
    && sessionId.trim().length > 0
    && Number.isInteger(sessionVersion)
    && sessionVersion >= 0
    && (startId === undefined || startId === null || startId === "" || typeof startId === "string");
  if (!valid || !getBridgeToken()) return Promise.resolve({ outcome: "unknown" });
  const key = JSON.stringify([sessionId, sessionVersion, startId || ""]);
  const existing = sessionRevocations.get(key);
  if (existing) return existing;
  const stopReason = typeof reason === "string" && reason.trim() ? reason : "page";
  const request = bridgePause(stopReason, { sessionId, keepalive }).then((paused) => (
    paused?.ok === true && paused.active === false && paused.reason === stopReason
      ? { outcome: "paused" }
      : { outcome: "unconfirmed" }
  )).catch((error) => (
    error instanceof BridgeError && error.status === 409 ? { outcome: "not-owned" } : { outcome: "unconfirmed" }
  ));
  sessionRevocations.set(key, request);
  return request;
}

export async function bridgeStop(reason = "page") {
  const token = getBridgeToken();
  return rawRequest("/stop", { method: "POST", token, body: { reason }, timeout: 1000 });
}

export async function bridgePanic({ keepalive = false } = {}) {
  // Stopping is intentionally allowed without a token: fail safe, not fail open.
  return rawRequest("/panic", { method: "POST", body: { reason: "page-panic" }, keepalive, timeout: 1000 });
}

/** Throttled move pump: at most ~30 requests/s, never queued. */
export class MovePump {
  constructor({ interval = 33, onError, getSession, beforeMove = null } = {}) {
    this.interval = interval;
    this.onError = onError;
    this.getSession = getSession;
    this.beforeMove = beforeMove;
    this.timer = 0;
    this.target = null;
    this.inFlight = false;
    this.moveController = null;
    this.lastSent = null;
    this.enabled = false;
    this.moves = 0;
    this.errors = 0;
    this.consecutiveErrors = 0;
  }

  start() {
    if (this.timer) return;
    this.enabled = true;
    this.timer = setInterval(() => this.tick(), this.interval);
  }

  stop() {
    this.enabled = false;
    this.target = null;
    this.lastSent = null;
    this.moveController?.abort();
    this.moveController = null;
    if (this.timer) clearInterval(this.timer);
    this.timer = 0;
  }

  setTarget(x, y) {
    this.target = { x, y, at: performance.now() };
  }

  async tick() {
    if (!this.enabled || this.inFlight) return;
    if (this.beforeMove && !this.beforeMove()) {
      this.stop();
      return;
    }
    if (!this.target) return;
    const target = this.target;
    const { x, y, at } = target;
    if (performance.now() - at > 250) {
      this.target = null;
      this.lastSent = null;
      return;
    }
    if (this.lastSent && x === this.lastSent.x && y === this.lastSent.y) return;
    this.inFlight = true;
    this.lastSent = null;
    const controller = new AbortController();
    this.moveController = controller;
    const session = this.getSession?.() || {};
    const sessionId = session.sessionId || "";
    try {
      const result = await bridgeMove(x, y, {
        sessionId,
        expectedAuthorizationEpoch: session.authorizationEpoch,
        signal: controller.signal,
      });
      if (!this.enabled || controller.signal.aborted) return;
      const valid = result?.ok === true
        && typeof result.reached === "boolean"
        && (result.coalesced === undefined || typeof result.coalesced === "boolean")
        && (result.dryRun === undefined || typeof result.dryRun === "boolean")
        && (result.coalesced === true || (Number.isFinite(result.x) && Number.isFinite(result.y)));
      if (!valid) {
        throw new BridgeError(
          L("本地桥接返回了无效的移动响应。", "The local bridge returned an invalid movement response."),
          200,
          "invalid-move-response"
        );
      }
      if (this.enabled && this.target === target && result.reached === true && !result.coalesced) {
        this.lastSent = { x, y };
      }
      this.moves += 1;
      this.consecutiveErrors = 0;
    } catch (err) {
      if (!this.enabled || controller.signal.aborted || err?.code === "cancelled") return;
      this.errors += 1;
      this.consecutiveErrors += 1;
      this.lastSent = null;
      if (this.errors === 1 || this.consecutiveErrors >= 3 || this.errors % 12 === 0) {
        this.onError?.(err, sessionId, this.consecutiveErrors);
      }
    } finally {
      this.inFlight = false;
      if (this.moveController === controller) this.moveController = null;
    }
  }
}

export { BridgeError };