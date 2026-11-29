import { L } from "./i18n.js";
import { getBridgeToken, setBridgeToken } from "./store.js";
import {
  BRIDGE_URL,
  bridgeBrowserBindTarget,
  bridgeBrowserClearTarget,
  bridgeBrowserDisarmText,
  bridgeBrowserWindows,
  bridgeHealth,
  bridgeHeartbeat,
  bridgePairLocal,
  bridgePause,
  bridgeStart,
  bridgeState,
  BridgeError,
} from "./bridge.js";

export class QuickConnectError extends Error {
  constructor(message, { code = "quick-connect", recovery = "retry", status = 0, cause = null } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = "QuickConnectError";
    this.code = code;
    this.recovery = recovery;
    this.status = status;
  }
}

function hasBrowserSessionIdentity(state) {
  const browser = state?.browserControl;
  return state?.ok === true
    && state.active === true
    && Number.isInteger(state.sessionVersion)
    && state.sessionVersion >= 0
    && Number.isInteger(state.authorizationEpoch)
    && state.authorizationEpoch >= 0
    && typeof state.sessionId === "string"
    && state.sessionId.trim().length > 0
    && state.textOnly === false
    && state.allowClicks === false
    && state.clicksRequested === false
    && state.textArmed === false
    && state.textSecondsRemaining === 0
    && browser !== null
    && typeof browser === "object"
    && !Array.isArray(browser);
}

export function isSafeControlSession(state) {
  const browser = state?.browserControl;
  return hasBrowserSessionIdentity(state)
    && state.browserTextArmed === false
    && browser.textArmed === false
    && browser.textExpiresIn === 0;
}

export function isBrowserControlSession(state) {
  if (!hasBrowserSessionIdentity(state)) return false;
  const browser = state.browserControl;
  const armed = state.browserTextArmed;
  if (armed === false && browser.textArmed === false && browser.textExpiresIn === 0) return true;
  return armed === true
    && browser.textArmed === true
    && Number.isInteger(browser.textExpiresIn)
    && browser.textExpiresIn > 0;
}

function heartbeatTextSafe(heartbeat, allowBrowserText) {
  if (heartbeat?.textArmed !== false || heartbeat.textSecondsRemaining !== 0) return false;
  const browser = heartbeat.browserControl;
  if (!browser || typeof browser !== "object" || Array.isArray(browser)) return false;
  const unarmed = heartbeat.browserTextArmed === false
    && browser.textArmed === false
    && browser.textExpiresIn === 0;
  if (!allowBrowserText) return unarmed;
  const armed = heartbeat.browserTextArmed === true
    && browser.textArmed === true
    && Number.isInteger(browser.textExpiresIn)
    && browser.textExpiresIn > 0;
  return unarmed || armed;
}

export function keepControlSessionAlive(state, {
  onLost = null,
  isValid = isSafeControlSession,
  allowBrowserText = false,
  allowSharedClicks = false,
  isSharedClicks = null,
  isPendingTransition = () => false,
} = {}) {
  const controller = new AbortController();
  const sessionId = state?.sessionId;
  const sessionVersion = state?.sessionVersion;
  const authorizationEpoch = state?.authorizationEpoch;
  let timer = null;
  let stopped = false;
  let lossReported = false;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    controller.abort();
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const lose = (error) => {
    if (stopped || lossReported) return;
    lossReported = true;
    stop();
    onLost?.(error);
  };
  const stateProblem = () => {
    if (state?.active === false) {
      return new QuickConnectError(
        L("控制会话已停止或失效。", "The control session stopped or is no longer active."),
        { code: "session-lost", recovery: "stop" }
      );
    }
    if (!isValid(state)) {
      return new QuickConnectError(
        L("桥接未确认安全会话。请立即停止后重试。", "The bridge did not confirm a safe session. Stop everything and retry."),
        { code: "unsafe-session", recovery: "stop" }
      );
    }
    if (state.sessionId !== sessionId || state.sessionVersion !== sessionVersion || state.authorizationEpoch !== authorizationEpoch) {
      return new QuickConnectError(
        L("连接期间控制会话已变化，请重新连接。", "The control session changed while connecting. Reconnect."),
        { code: "state-changed", recovery: "retry", status: 409 }
      );
    }
    return null;
  };
  const schedule = () => {
    if (!stopped) timer = setTimeout(tick, 600);
  };
  async function tick() {
    timer = null;
    if (stopped) return;
    const problem = stateProblem();
    if (problem) {
      lose(problem);
      return;
    }
    try {
      const heartbeat = await bridgeHeartbeat({ sessionId, sessionVersion, signal: controller.signal });
      if (stopped) return;
      const sharedClicks = allowSharedClicks
        && typeof isSharedClicks === "function"
        && isSharedClicks(heartbeat) === true;
      const clicksSafe = heartbeat?.allowClicks === false && heartbeat?.clicksRequested === false;
      const sharedClicksSafe = sharedClicks
        && heartbeat?.allowClicks === true
        && heartbeat?.clicksRequested === true
        && Number.isFinite(heartbeat?.clickLeaseRemaining)
        && heartbeat.clickLeaseRemaining > 0
        && Number.isInteger(heartbeat?.clicksRemaining)
        && heartbeat.clicksRemaining >= 0;
      const clickStateSafe = clicksSafe || sharedClicksSafe;
      const heartbeatUnsafe = !heartbeatTextSafe(heartbeat, allowBrowserText)
        || (!sharedClicks && heartbeat?.clicksRequested === true);
      const identityChanged = heartbeat?.sessionId !== sessionId || heartbeat?.sessionVersion !== sessionVersion;
      const pendingTransition = !identityChanged
        && heartbeat?.authorizationEpoch === authorizationEpoch + 1
        && typeof isPendingTransition === "function"
        && isPendingTransition(heartbeat) === true;
      const epochMatches = heartbeat?.authorizationEpoch === authorizationEpoch || pendingTransition;
      if (heartbeat?.ok !== true || heartbeat.active !== true
        || identityChanged || !epochMatches
        || heartbeat.textOnly !== false || !clickStateSafe || heartbeatUnsafe) {
        if (heartbeat?.active === false) {
          lose(new QuickConnectError(
            L("控制会话心跳已失效。", "The control session heartbeat is no longer active."),
            { code: "session-lost", recovery: "stop" }
          ));
        } else if (heartbeatUnsafe || heartbeat?.allowClicks === true || heartbeat?.textOnly === true) {
          lose(new QuickConnectError(
            L("控制会话不再安全。请立即使用急停。", "The control session is no longer safe. Use emergency stop now."),
            { code: "unsafe-session", recovery: "stop" }
          ));
        } else if (identityChanged || (Number.isInteger(heartbeat?.authorizationEpoch) && heartbeat.authorizationEpoch !== authorizationEpoch)) {
          lose(new QuickConnectError(
            L("连接期间授权已变化，请重新连接。", "Authorization changed while connecting. Reconnect."),
            { code: "state-changed", recovery: "retry", status: 409 }
          ));
        } else {
          lose(new QuickConnectError(
            L("桥接返回了无效心跳。", "The bridge returned an invalid heartbeat."),
            { code: "invalid-heartbeat", recovery: "stop" }
          ));
        }
        return;
      }
      schedule();
    } catch (error) {
      if (stopped) return;
      lose(new QuickConnectError(
        error?.message || L("控制会话心跳丢失。", "The control session heartbeat was lost."),
        { code: "session-lost", recovery: "stop", status: error?.status || 0, cause: error }
      ));
    }
  }

  const initialProblem = stateProblem();
  if (initialProblem) lose(initialProblem);
  else schedule();
  return stop;
}

function assertCurrent(signal) {
  if (signal?.aborted) throw new BridgeError(L("操作已取消。", "The operation was cancelled."), 0, "cancelled");
}

function assertSafeSession(state, signal) {
  assertCurrent(signal);
  if (!isSafeControlSession(state)) {
    throw new QuickConnectError(
      L("桥接未确认安全会话。请立即停止后重试。", "The bridge did not confirm a safe session. Stop everything and retry."),
      { code: "unsafe-session", recovery: "stop" }
    );
  }
  return state;
}

function assertSameSession(expected, state, signal, transition = "unchanged") {
  assertSafeSession(state, signal);
  const expectedEpoch = transition === "mutation" ? expected.authorizationEpoch + 1 : expected.authorizationEpoch;
  if (state.sessionId !== expected.sessionId || state.sessionVersion !== expected.sessionVersion || state.authorizationEpoch !== expectedEpoch) {
    throw new QuickConnectError(
      L("连接期间控制会话已变化，请重新连接。", "The control session changed while connecting. Reconnect."),
      { code: "state-changed", recovery: "retry", status: 409 }
    );
  }
  return state;
}

function assertSuccessorSession(previous, state, signal, startId) {
  assertSafeSession(state, signal);
  if (state.sessionVersion !== previous.sessionVersion + 1
    || state.authorizationEpoch !== previous.authorizationEpoch + 1
    || state.sessionId === previous.sessionId
    || state.startId !== startId
    || state.browserControl.target !== null) {
    throw new QuickConnectError(
      L("连接期间控制会话已变化，请重新连接。", "The control session changed while connecting. Reconnect."),
      { code: "state-changed", recovery: "retry", status: 409 }
    );
  }
  return state;
}

function isOwnedStartSuccessor(previous, state, startId) {
  return state?.ok === true
    && state.active === true
    && Number.isInteger(state.sessionVersion)
    && state.sessionVersion === previous.sessionVersion + 1
    && Number.isInteger(state.authorizationEpoch)
    && state.authorizationEpoch === previous.authorizationEpoch + 1
    && typeof state.sessionId === "string"
    && state.sessionId.trim().length > 0
    && state.sessionId !== previous.sessionId
    && typeof state.startId === "string"
    && state.startId === startId;
}

function ownedStartIdentity(previous, state, startId) {
  if (!isOwnedStartSuccessor(previous, state, startId)) return null;
  return {
    startId,
    sessionId: state.sessionId,
    sessionVersion: state.sessionVersion,
    authorizationEpoch: state.authorizationEpoch,
  };
}

async function pauseOwnedStart(state) {
  let paused;
  try {
    paused = await bridgePause("quick-connect-cancelled", { sessionId: state.sessionId, keepalive: true });
  } catch (error) {
    if (error?.status === 409) return;
    throw new QuickConnectError(
      L("无法确认控制已停止，请立即使用急停。", "Could not confirm that control stopped. Use emergency stop now."),
      { code: "cleanup-failed", recovery: "stop", cause: error }
    );
  }
  if (paused?.ok !== true || paused.active !== false || paused.reason !== "quick-connect-cancelled") {
    throw new QuickConnectError(
      L("无法确认控制已停止，请立即使用急停。", "Could not confirm that control stopped. Use emergency stop now."),
      { code: "cleanup-failed", recovery: "stop" }
    );
  }
}

async function recoverStartState({ keepalive = false } = {}) {
  if (!keepalive) return bridgeState(getBridgeToken(), { timeout: 1200 }).catch(() => null);
  const token = getBridgeToken();
  if (!token) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    const response = await fetch(`${BRIDGE_URL}/state`, {
      cache: "no-store",
      credentials: "omit",
      mode: "cors",
      keepalive: true,
      headers: { "X-Bridge-Token": token },
      signal: controller.signal,
    });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function recoverAmbiguousStart(previous, startId, { keepalive = false } = {}) {
  const observed = await recoverStartState({ keepalive });
  if (!isOwnedStartSuccessor(previous, observed, startId)) return null;
  return observed;
}

async function clearStaleTarget(state, signal, withAuthorizationTransition = null) {
  if (!state.browserControl?.target) return state;
  const clear = async () => {
    const cleared = await bridgeBrowserClearTarget({ sessionId: state.sessionId, signal });
    assertSameSession(state, cleared, signal, "mutation");
    if (cleared.browserControl.target !== null) {
      throw new QuickConnectError(
        L("无法确认失效浏览器目标已清除，请立即使用急停。", "Could not confirm that the stale browser target was cleared. Use emergency stop now."),
        { code: "cleanup-failed", recovery: "stop" }
      );
    }
    return cleared;
  };
  return typeof withAuthorizationTransition === "function"
    ? withAuthorizationTransition(state, null, clear)
    : clear();
}

async function disarmBrowserTextLease(state, signal, withAuthorizationTransition = null) {
  const target = state.browserControl?.target;
  const targetId = target === null ? null : target?.id;
  if (!(targetId === null || (Number.isInteger(targetId) && targetId > 0))) {
    throw new QuickConnectError(
      L("浏览器目标状态无效，请立即使用急停。", "The browser target state is invalid. Use emergency stop now."),
      { code: "cleanup-failed", recovery: "stop" }
    );
  }
  const disarm = async () => {
    const disarmed = await bridgeBrowserDisarmText({ sessionId: state.sessionId, signal });
    const confirmed = assertSameSession(state, disarmed, signal, "mutation");
    if (!isSafeControlSession(confirmed)
      || confirmed.authorizationEpoch !== state.authorizationEpoch + 1
      || (confirmed.browserControl.target === null ? null : confirmed.browserControl.target?.id) !== targetId) {
      throw new QuickConnectError(
        L("无法确认浏览器文字租约已解除，请立即使用急停。", "Could not confirm that the browser text lease was disarmed. Use emergency stop now."),
        { code: "cleanup-failed", recovery: "stop" }
      );
    }
    return confirmed;
  };
  return typeof withAuthorizationTransition === "function"
    ? withAuthorizationTransition(state, targetId, disarm)
    : disarm();
}

function connectionError(error) {
  if (error?.code === "cancelled") return error;
  if (error?.status === 401 || error?.code === "no-token") {
    return new QuickConnectError(
      L("自动配对未成功。请展开“手动配对”。", "Automatic pairing did not succeed. Open Manual pairing."),
      { code: "pairing-required", recovery: "manual-pair", status: error.status, cause: error }
    );
  }
  if (error?.code === "pairing-denied" || error?.code === "pairing-unavailable" || error?.code === "pairing-invalid" || error?.code === "local-site") {
    return new QuickConnectError(error.message, { code: error.code, recovery: "manual-pair", status: error.status, cause: error });
  }
  if (!error?.status || error.code === "network" || error.code === "timeout") {
    return new QuickConnectError(
      error?.message || L("无法连接本地桥接。", "Cannot reach the local bridge."),
      { code: "bridge-offline", recovery: "launcher", status: error?.status || 0, cause: error }
    );
  }
  return error;
}

function safeWindows(windows) {
  const seen = new Set();
  return (Array.isArray(windows) ? windows : []).filter((window) => {
    const id = Number(window?.id);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) return false;
    seen.add(id);
    return true;
  }).map((window) => ({
    id: Number(window.id),
    title: String(window.title || "").slice(0, 300),
    browser: String(window.browser || "").slice(0, 40),
  }));
}

export async function prepareControlConnection({ surface = "desktop", windowId = null, signal = null, onStep = null, withAuthorizationTransition = null } = {}) {
  if (surface !== "desktop" && surface !== "browser") {
    throw new QuickConnectError(L("未知控制对象。", "Unknown control surface."), { code: "invalid-surface", recovery: "retry", status: 400 });
  }
  if (withAuthorizationTransition !== null && typeof withAuthorizationTransition !== "function") {
    throw new QuickConnectError(L("授权协调器无效。", "The authorization coordinator is invalid."), { code: "invalid-authorization-coordinator", recovery: "stop" });
  }
  assertCurrent(signal);
  const controller = new AbortController();
  const requestSignal = controller.signal;
  const onAbort = () => controller.abort();
  let pageHidden = false;
  const onPageHide = () => {
    pageHidden = true;
    controller.abort();
  };
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  if (typeof globalThis.addEventListener === "function") globalThis.addEventListener("pagehide", onPageHide);

  let ownedStart = null;
  try {
    onStep?.("health");
    const health = await bridgeHealth({ signal: requestSignal });
    assertCurrent(requestSignal);
    if (!health.ok) {
      throw new QuickConnectError(
        health.reason || L("本地桥接离线。请双击“一键启动 IrisTalk”。", "The local bridge is offline. Double-click Launch IrisTalk."),
        { code: "bridge-offline", recovery: "launcher" }
      );
    }

    let current = null;
    let token = getBridgeToken();
    if (token) {
      try {
        current = await bridgeState(token, { signal: requestSignal });
      } catch (error) {
        if (error?.status !== 401 && error?.code !== "no-token") throw connectionError(error);
        setBridgeToken("");
        token = "";
      }
    }
    assertCurrent(requestSignal);
    if (!token) {
      onStep?.("pair");
      try {
        current = await bridgePairLocal({ signal: requestSignal });
      } catch (error) {
        throw connectionError(error);
      }
      assertCurrent(requestSignal);
    }
    assertCurrent(requestSignal);

    onStep?.("session");
    if (!isSafeControlSession(current)) {
      // Reuse is only worth it for an active, already bound browser session whose
      // sole unsafe bit is the live text lease: disarm it and keep the target.
      // Anything else (clicks armed or requested, desktop text, text-only mode,
      // or a browser session with no bound target) is rebuilt from scratch.
      const browser = current?.browserControl;
      const reusableBrowserLease = surface === "browser"
        && isBrowserControlSession(current)
        && current.active === true
        && browser.target
        && current.allowClicks !== true
        && current.clicksRequested !== true
        && current.textArmed !== true
        && current.textOnly !== true;
      if (reusableBrowserLease) {
        current = await disarmBrowserTextLease(current, requestSignal, withAuthorizationTransition);
      } else {
        // An active but unsafe session (clicks or text left armed) is rebuilt
        // instead of refused: one-click must be able to get the user back to a
        // clicks-off session. The bridge's /start replaces the session under
        // expectedSessionVersion, and the successor is verified safe below.
        const previous = current;
        const startId = globalThis.crypto.randomUUID();
        try {
          current = await bridgeStart({
            allowClicks: false,
            userConfirmed: false,
            expectedSessionVersion: current.sessionVersion,
            startId,
            signal: requestSignal,
          });
          ownedStart = ownedStartIdentity(previous, current, startId);
          assertCurrent(requestSignal);
        } catch (error) {
          if (!error?.status || error.code === "cancelled") {
            const recovered = await recoverAmbiguousStart(previous, startId, {
              keepalive: pageHidden || requestSignal.aborted,
            });
            if (recovered) {
              current = recovered;
              ownedStart = ownedStartIdentity(previous, recovered, startId);
            } else {
              throw error;
            }
          } else {
            throw error;
          }
        }
        assertSuccessorSession(previous, current, requestSignal, startId);
      }
    }
    if (!isSafeControlSession(current)) {
      throw new QuickConnectError(
        L("桥接未确认安全会话。请立即停止后重试。", "The bridge did not confirm a safe session. Stop everything and retry."),
        { code: "unsafe-session", recovery: "stop" }
      );
    }
    if (surface === "desktop") return { status: "ready", state: current, windows: [] };
    const hasExplicitWindow = windowId !== null && windowId !== undefined && windowId !== "";
    onStep?.("target");
    const listed = await bridgeBrowserWindows({ signal: requestSignal });
    const enumerated = assertSameSession(current, listed, requestSignal);
    const windows = safeWindows(listed.windows);
    if (!windows.length) {
      await clearStaleTarget(enumerated, requestSignal, withAuthorizationTransition);
      throw new QuickConnectError(
        L("没有发现可控制的 Edge 或 Chrome 窗口。请打开一个浏览器窗口后重试。", "No Edge or Chrome window is available. Open a browser window and retry."),
        { code: "no-browser-window", recovery: "open-browser" }
      );
    }
    const boundId = Number(enumerated.browserControl?.target?.id);
    const boundStillListed = Number.isInteger(boundId) && windows.some((window) => window.id === boundId);
    if (!hasExplicitWindow && boundStillListed) {
      return { status: "ready", state: enumerated, windows };
    }

    let selected = null;
    if (hasExplicitWindow) {
      const id = Number(windowId);
      selected = Number.isInteger(id) ? windows.find((window) => window.id === id) : null;
      if (!selected) {
        await clearStaleTarget(enumerated, requestSignal, withAuthorizationTransition);
        throw new QuickConnectError(
          L("所选浏览器窗口已变化。请刷新列表并重新选择。", "The selected browser window changed. Refresh the list and choose again."),
          { code: "target-unavailable", recovery: "refresh-target" }
        );
      }
    } else if (windows.length === 1) {
      selected = windows[0];
    } else {
      const cleared = await clearStaleTarget(enumerated, requestSignal, withAuthorizationTransition);
      return { status: "select-target", state: cleared, windows };
    }

    const bind = async () => {
      const bound = await bridgeBrowserBindTarget(selected.id, { sessionId: enumerated.sessionId, signal: requestSignal });
      const confirmed = assertSameSession(enumerated, bound, requestSignal, "mutation");
      if (confirmed.browserControl?.target?.id !== selected.id) {
        throw new QuickConnectError(
          L("桥接未确认目标浏览器窗口。请刷新后重试。", "The bridge did not confirm the target browser window. Refresh and retry."),
          { code: "target-unavailable", recovery: "refresh-target" }
        );
      }
      return confirmed;
    };
    const confirmed = typeof withAuthorizationTransition === "function"
      ? await withAuthorizationTransition(enumerated, selected.id, bind)
      : await bind();
    return { status: "ready", state: confirmed, windows };
  } catch (error) {
    if (!ownedStart) throw error;
    try {
      await pauseOwnedStart(ownedStart);
    } catch (cleanupError) {
      throw cleanupError;
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    if (typeof globalThis.removeEventListener === "function") globalThis.removeEventListener("pagehide", onPageHide);
  }
}
