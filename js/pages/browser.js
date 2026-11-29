import { h, icon, closeModal, confirmDialog, toast } from "../lib/dom.js";
import { L } from "../lib/i18n.js";
import * as desktopPage from "./desktop.js";
import {
  beginBridgeOperation,
  cancelPendingBridgeOperations,
  endBridgeOperation,
  bridgeHealth,
  bridgeState,
  bridgeStart,
  bridgeBrowserAction,
  bridgeBrowserArmText,
  bridgeBrowserBindTarget,
  bridgeBrowserClearTarget,
  bridgeBrowserDisarmText,
  bridgeBrowserTypeText,
  bridgeBrowserWindows,
  bridgePanic,
  revokeBridgeSession,
} from "../lib/bridge.js";
import { isBrowserControlSession, isSafeControlSession, keepControlSessionAlive, prepareControlConnection } from "../lib/quick-connect.js";

const TEXT_LEASE_SECONDS = 45;
const MAX_TEXT_CHARS = 80;
let leaveWarning = "";

function commandGroup(title, hint, open, ...children) {
  const group = h("details", {
    class: "fold-card browser-command-group",
    "data-browser-group": "",
  },
  h("summary", {}, title, h("span", { class: "fold-hint" }, hint)),
  h("div", { class: "fold-body browser-command-body" }, ...children)
  );
  group.open = !!open;
  return group;
}

function commandButton(label, action, iconName, onClick, { danger = false, alwaysEnabled = false } = {}) {
  return h("button", {
    type: "button",
    class: `btn ${danger ? "btn-danger" : ""}`.trim(),
    dataset: { browserCommand: action },
    "data-always-enabled": alwaysEnabled ? "" : null,
    "data-requires-target": alwaysEnabled ? null : "",
    onclick: onClick,
  }, icon(iconName, 16), label);
}

function textPurpose(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? "address" : "search";
  } catch {
    return "search";
  }
}

function cleanText(value) {
  const text = String(value ?? "").trim();
  if (!text) throw new Error(L("请输入要输入的文字。", "Enter text to type."));
  if ([...text].length > MAX_TEXT_CHARS) throw new Error(L("单次最多输入 80 个字符。", "Type at most 80 characters at a time."));
  if (/[\u0000-\u001f\u007f]/.test(text)) throw new Error(L("不支持换行或控制字符；提交请使用单独确认按钮。", "Line breaks and control characters are not supported; use the separate confirmed submit button."));
  return text;
}

export function mount(root) {
  let mounted = true;
  let cleanedUp = false;
  let generation = 0;
  let pending = false;
  let stopping = false;
  let disarming = false;
  let activeOperation = null;
  let disarmOperation = null;
  let sessionState = null;
  let sessionHeartbeatStop = null;
  let sessionHeartbeatIdentity = "";
  let pendingSessionStarts = 0;
  let stateVersion = 0;
  let controlBlocked = false;
  let ambiguousBrowserInput = false;
  let ambiguityRevocation = null;
  let textLeaseUntil = 0;
  let leaveRequested = false;
  let leaveRevocation = null;
  let statusTone = "idle";
  let statusText = L("点击命令时检查本地桥接。", "The local bridge is checked when you run a command.");
  const commandButtons = new Set();
  const targetButtons = new Set();
  const textInputs = new Set();
  let browserWindows = [];
  let dryRun = false;
  let quickMode = "prepare";

  function isCurrent(version, signal) {
    return mounted && !cleanedUp && generation === version && !signal?.aborted;
  }

  function canApplyPassiveState(version) {
    return mounted && !cleanedUp && version === stateVersion
      && !pending && !stopping && !disarming && leaveRevocation === null && !ambiguousBrowserInput;
  }

  function beginOwnedBridgeOperation() {
    stateVersion += 1;
    return beginBridgeOperation();
  }

  function assertCurrent(version, signal) {
    if (!isCurrent(version, signal)) {
      const error = new Error(L("操作已取消。", "The operation was cancelled."));
      error.code = "cancelled";
      throw error;
    }
  }

  function markActiveBrowserInput() {
    if (activeOperation) activeOperation.browserInput = true;
  }

  function beginAmbiguousBrowserInputRevocation() {
    if (ambiguityRevocation) return ambiguityRevocation;
    ambiguousBrowserInput = true;
    stopSessionHeartbeat();
    const ticket = sessionState;
    failClosed();
    const revoke = async () => {
      const result = await revokeBridgeSession(ticket, "browser-input-ambiguous", { keepalive: true });
      return { stopped: result.outcome === "paused", outcome: result.outcome };
    };
    ambiguityRevocation = revoke();
    return ambiguityRevocation;
  }

  function stopSessionHeartbeat() {
    sessionHeartbeatStop?.();
    sessionHeartbeatStop = null;
    sessionHeartbeatIdentity = "";
  }

  function isHostedControlSession(next) {
    return isBrowserControlSession(next) || desktopPage.isSharedBrowserControlSession(next);
  }

  function syncSessionHeartbeat(next) {
    if (ambiguousBrowserInput) {
      stopSessionHeartbeat();
      return;
    }
    const valid = isHostedControlSession(next);
    const identity = valid ? `${next.sessionId}:${next.authorizationEpoch}` : "";
    if (identity && identity === sessionHeartbeatIdentity) return;
    stopSessionHeartbeat();
    if (!valid) return;
    const version = generation;
    const sessionId = next.sessionId;
    sessionHeartbeatStop = keepControlSessionAlive(next, {
      isValid: isHostedControlSession,
      allowBrowserText: true,
      allowSharedClicks: true,
      isSharedClicks: desktopPage.isSharedBrowserClickLeaseResponse,
      isPendingTransition: (heartbeat) => desktopPage.isSharedBrowserAuthorizationTransitionPending(heartbeat),
      onLost: (error) => {
        if (!isCurrent(version) || sessionState?.sessionId !== sessionId) return;
        stopSessionHeartbeat();
        failClosed();
        setStatus("error", error.message);
        toast(error.message, { type: "danger", duration: 7000 });
      },
    });
    sessionHeartbeatIdentity = identity;
  }

  function revokeTextLeaseOnLeave(browserInputAborted = false) {
    if (leaveRequested) return leaveRevocation || Promise.resolve();
    leaveRequested = true;
    const ticket = sessionState;
    textLeaseUntil = 0;
    renderLease();
    const revoke = async () => {
      if (browserInputAborted) {
        ambiguousBrowserInput = true;
        const revocation = await beginAmbiguousBrowserInputRevocation();
        if (!revocation.stopped) {
          reportLeaveWarning(L("未能确认浏览器指令已停止。", "Could not confirm that the browser command was stopped."));
        }
        return;
      }
      const result = await revokeBridgeSession(ticket, "browser-page-leave", { keepalive: true });
      if (result.outcome === "unconfirmed" || result.outcome === "unknown") {
        reportLeaveWarning(L("未能确认安全撤销。", "Safe revocation was not confirmed."));
      }
    };
    const request = (leaveRevocation || Promise.resolve()).catch(() => {}).then(revoke);
    let tracked;
    tracked = request.finally(() => {
      if (leaveRevocation === tracked) {
        leaveRevocation = null;
        if (mounted && !cleanedUp) renderAvailability();
      }
    });
    leaveRevocation = tracked;
    renderAvailability();
    return tracked;
  }

  function reportLeaveWarning(detail) {
    const warning = L("离开页面时未能确认安全撤销：", "Safe revocation was not confirmed after leaving the page: ") + detail;
    leaveWarning = leaveWarning ? `${leaveWarning}\n${warning}` : warning;
    renderLeaveWarning();
    toast(warning, { type: "danger", duration: 10000 });
  }

  function prepareForLeave() {
    generation += 1;
    stateVersion += 1;
    stopSessionHeartbeat();
    const browserInputAborted = activeOperation?.browserInput === true;
    activeOperation?.controller.abort();
    closeModal();
    // The embedded gaze panel shares this page's session: leaving must stop its
    // camera and movement, otherwise a hidden tab keeps moving the real cursor.
    desktopPage.stopSharedBrowserGaze("browser-page-leave");
    revokeTextLeaseOnLeave(browserInputAborted);
  }

  const page = h("div", { class: "wrap page browser-page" });
  const dryRunBadge = h("span", {
    class: "chip chip-warn",
    dataset: { browserDryRun: "" },
    hidden: true,
    text: L("干跑模式 · 不会发送输入", "Dry-run · no input is sent"),
  });
  const status = h("div", {
    class: "browser-status",
    role: "status",
    "aria-live": "polite",
    "data-browser-status": "",
    dataset: { tone: statusTone },
  }, icon("info", 18), h("span", { text: statusText }));
  const leaveWarningText = h("span");
  const leaveWarningBox = h("div", {
    class: "browser-leave-warning",
    role: "alert",
    "aria-live": "assertive",
    "data-browser-leave-warning": "",
    hidden: true,
  }, icon("warn", 18), leaveWarningText, h("button", {
    type: "button",
    class: "btn btn-ghost",
    text: L("知道了", "Dismiss"),
    onclick: () => {
      leaveWarning = "";
      renderLeaveWarning();
    },
  }));
  const leaseText = h("strong", { text: L("文字输入租约未启用", "Browser text lease is off") });
  const disarmButton = commandButton(L("解除文字租约", "Disarm text lease"), "disarm", "lock", disarmTextLease, { alwaysEnabled: true });
  const queryInput = h("input", {
    class: "input",
    type: "text",
    maxlength: String(MAX_TEXT_CHARS),
    autocomplete: "off",
    spellcheck: "false",
    placeholder: L("输入搜索词，或完整的 http/https 网址", "Search terms or a full http/https URL"),
    "aria-label": L("搜索或输入网址", "Search or enter a URL"),
  });
  const pageTextInput = h("input", {
    class: "input",
    type: "text",
    maxlength: String(MAX_TEXT_CHARS),
    autocomplete: "off",
    placeholder: L("最多 80 个字符，不会自动提交", "Up to 80 characters; never submitted automatically"),
    "aria-label": L("要输入到当前网页的文字", "Text to type into the current page"),
  });
  const findInput = h("input", {
    class: "input",
    type: "text",
    maxlength: String(MAX_TEXT_CHARS),
    autocomplete: "off",
    placeholder: L("输入页面中要查找的文字", "Text to find on the page"),
    "aria-label": L("页内查找", "Find on page"),
  });
  textInputs.add(queryInput);
  textInputs.add(pageTextInput);
  textInputs.add(findInput);

  const targetSummary = h("strong", {
    dataset: { browserTarget: "" },
    text: L("尚未绑定目标浏览器窗口", "No target browser window is bound"),
  });
  const targetSelect = h("select", {
    class: "input",
    "aria-label": L("选择目标浏览器窗口", "Select a target browser window"),
    onchange: renderAvailability,
  }, h("option", { value: "", text: L("请选择浏览器窗口", "Choose a browser window") }));
  const refreshTargetsButton = commandButton(L("刷新窗口", "Refresh windows"), "targets-refresh", "refresh", () => runCommand(L("刷新窗口", "Refresh windows"), async (signal, version) => {
    await ensureBrowserSession(version, signal);
    await loadBrowserWindows(signal, version);
    setStatus("ok", L("浏览器窗口列表已更新。", "Browser window list refreshed."));
  }));
  const bindTargetButton = commandButton(L("绑定所选窗口", "Bind selected window"), "target-bind", "link", () => runCommand(L("绑定所选窗口", "Bind selected window"), async (signal, version) => {
    await ensureBrowserSession(version, signal);
    if (!browserWindows.length) await loadBrowserWindows(signal, version);
    const selected = browserWindows.find((window) => String(window.id) === targetSelect.value);
    if (!selected) throw new Error(L("请先选择一个可用的浏览器窗口。", "Choose an available browser window first."));
    const expected = browserFence();
    if (!ownsBrowserState(sessionState, expected)) rejectInvalidBrowserResponse();
    await withSharedAuthorizationTransition(expected, selected.id, async () => {
      const next = await bridgeBrowserBindTarget(selected.id, { sessionId: expected.sessionId, signal });
      assertCurrent(version, signal);
      assertOwnedBrowserResponse(next, expected, { epochOffset: 1, targetId: selected.id, lease: "disarmed" });
      applyState(next, version);
    });
    setStatus("ok", L("已绑定目标浏览器窗口。", "Target browser window bound."));
  }));
  const clearTargetButton = commandButton(L("清除目标", "Clear target"), "target-clear", "x", () => runCommand(L("清除目标", "Clear target"), async (signal, version) => {
    const expected = browserFence();
    if (!ownsBrowserState(sessionState, expected)) rejectInvalidBrowserResponse();
    await withSharedAuthorizationTransition(expected, null, async () => {
      const next = await bridgeBrowserClearTarget({ sessionId: expected.sessionId, signal });
      assertCurrent(version, signal);
      assertOwnedBrowserResponse(next, expected, { epochOffset: 1, targetId: null, lease: "disarmed" });
      applyState(next, version);
    });
    setStatus("ok", L("已清除目标浏览器窗口。", "Target browser window cleared."));
  }));
  targetButtons.add(refreshTargetsButton);
  targetButtons.add(bindTargetButton);
  targetButtons.add(clearTargetButton);

  const quickState = h("p", {
    class: "quick-connect-state",
    role: "status",
    "aria-live": "polite",
    "data-quick-connect-state": "",
    text: L("自动检查并连接本地桥接。点击和文字输入默认关闭。", "Checks and connects the local bridge automatically. Clicks and typing stay off."),
  });
  const quickChoice = h("label", { class: "field", hidden: true },
    h("span", { class: "field-label", text: L("请选择要控制的浏览器窗口", "Choose the browser window to control") }),
    targetSelect
  );
  const quickButton = h("button", {
    type: "button",
    class: "btn btn-primary quick-connect-button",
    dataset: { quickConnect: "" },
    onclick: quickConnect,
  }, icon("link", 17), L("一键连接浏览器", "Connect browser in one click"));
  const quickCard = h("section", { class: "card quick-connect-card", "aria-labelledby": "quick-connect-title" },
    h("div", { class: "section-heading" },
      h("div", {},
        h("span", { class: "eyebrow", text: L("一步准备", "One-step setup") }),
        h("h2", { id: "quick-connect-title", text: L("连接浏览器", "Connect your browser") })
      ),
      h("span", { class: "chip chip-ok", text: L("点击关闭", "Clicks off") })
    ),
    quickState,
    quickChoice,
    quickButton
  );

  function renderQuickConnect() {
    const busy = pending || stopping || disarming || leaveRevocation !== null;
    const choosing = quickMode === "select";
    const target = sessionState?.browserControl?.target;
    quickChoice.hidden = browserWindows.length === 0;
    quickButton.disabled = busy || ambiguousBrowserInput || (choosing && !targetSelect.value);
    quickButton.replaceChildren(icon("link", 17), choosing
      ? L("连接所选窗口", "Connect selected window")
      : target
        ? L("重新连接浏览器", "Reconnect browser")
        : L("一键连接浏览器", "Connect browser in one click"));
    if (choosing) {
      quickState.textContent = L("发现多个浏览器窗口。请选择其中一个，未选择前不会控制任何窗口。", "Multiple browser windows are available. Choose one; no window is controlled until you do.");
    } else if (target) {
      quickState.textContent = L(`已连接：${target.title}。现在可以使用下方命令。`, `Connected: ${target.title}. You can use the commands below.`);
    }
  }

  async function quickConnect() {
    const choosing = quickMode === "select";
    await runCommand(choosing ? L("连接所选窗口", "Connect selected window") : L("一键连接浏览器", "Connect browser in one click"), async (signal, version) => {
      try {
        const result = await prepareControlConnection({
          surface: "browser",
          windowId: choosing ? targetSelect.value || null : null,
          signal,
          withAuthorizationTransition: (expected, targetId, work) => withSharedAuthorizationTransition(expected, targetId, async () => {
            const next = await work();
            assertCurrent(version, signal);
            if (!isAuthoritativeBrowserState(next)
              || !ownsBrowserState(next, expected, { epochOffset: 1, targetId, lease: "disarmed" })) {
              rejectInvalidBrowserResponse();
            }
            if (!applyState(next, version)) {
              const error = new Error(L("操作已取消。", "The operation was cancelled."));
              error.code = "cancelled";
              throw error;
            }
            return next;
          }),
          onStep: (step) => {
            const labels = {
              health: L("正在检查本地桥接…", "Checking the local bridge…"),
              pair: L("正在自动配对…", "Pairing automatically…"),
              session: L("正在准备安全会话…", "Preparing a safe session…"),
              target: L("正在查找浏览器窗口…", "Finding browser windows…"),
            };
            setStatus("pending", labels[step] || labels.health);
          },
        });
        assertCurrent(version, signal);
        browserWindows = result.windows;
        quickMode = result.status === "select-target" ? "select" : "ready";
        applyState(result.state, version);
        if (result.status === "select-target") {
          setStatus("warn", L("发现多个浏览器窗口，请选择一个。", "Multiple browser windows found. Choose one."));
        } else {
          setStatus("ok", L("浏览器已连接，点击和文字输入仍关闭。", "Browser connected; clicks and typing remain off."));
        }
      } catch (error) {
        if (!isCurrent(version, signal)) return;
        failClosed();
        quickState.textContent = error?.message || String(error);
        renderQuickConnect();
        throw error;
      }
    });
  }

  function setStatus(tone, message) {
    statusTone = tone;
    statusText = String(message || "");
    status.dataset.tone = tone;
    const iconName = tone === "error" ? "danger" : tone === "warn" ? "warn" : tone === "ok" ? "check" : tone === "pending" ? "clock" : "info";
    status.replaceChildren(icon(iconName, 18), h("span", { text: statusText }));
  }

  function renderLeaveWarning() {
    leaveWarningText.textContent = leaveWarning;
    leaveWarningBox.hidden = !leaveWarning;
  }

  function renderLease() {
    const seconds = Math.max(0, Math.ceil((textLeaseUntil - Date.now()) / 1000));
    leaseText.textContent = seconds > 0
      ? L(`文字输入租约剩余 ${seconds} 秒`, `Browser text lease: ${seconds}s remaining`)
      : L("文字输入租约未启用", "Browser text lease is off");
    if (textLeaseUntil && seconds <= 0) textLeaseUntil = 0;
  }

  function renderTargetWindows() {
    const target = sessionState?.browserControl?.target;
    const previous = targetSelect.value || String(target?.id || "");
    const placeholder = h("option", { value: "", text: L("请选择浏览器窗口", "Choose a browser window") });
    const options = browserWindows.map((window) => h("option", {
      value: String(window.id),
      text: `${window.title} · ${window.browser}`,
    }));
    targetSelect.replaceChildren(placeholder, ...options);
    targetSelect.value = options.some((option) => option.value === previous) ? previous : "";
    targetSummary.textContent = target?.title
      ? L(`已绑定：${target.title}`, `Bound: ${target.title}`)
      : L("尚未绑定目标浏览器窗口", "No target browser window is bound");
    bindTargetButton.disabled = pending || stopping || disarming || leaveRevocation !== null || !targetSelect.value;
  }

  function renderAvailability() {
    const busy = pending || stopping || disarming || leaveRevocation !== null;
    const targetReady = Boolean(sessionState?.browserControl?.target)
      || (!controlBlocked && sessionState?.active === false);
    for (const button of commandButtons) {
      const alwaysEnabled = button.hasAttribute("data-always-enabled");
      button.disabled = ambiguousBrowserInput || (busy && !alwaysEnabled) || (!alwaysEnabled && !targetReady);
    }
    for (const button of targetButtons) button.disabled = busy || ambiguousBrowserInput;
    for (const input of textInputs) input.disabled = busy || ambiguousBrowserInput;
    targetSelect.disabled = busy || ambiguousBrowserInput || browserWindows.length === 0;
    bindTargetButton.disabled = busy || ambiguousBrowserInput || !targetSelect.value;
    renderQuickConnect();
    page.classList.toggle("browser-control-active", sessionState?.active === true || busy);
    page.setAttribute("aria-busy", busy ? "true" : "false");
  }

  function applyState(next, version = generation) {
    if (!mounted || cleanedUp || version !== generation) return false;
    if (ambiguousBrowserInput && next?.active === true) return false;
    stateVersion += 1;
    sessionState = next;
    syncSessionHeartbeat(next);
    desktopPage.syncSharedBrowserControl(next);
    dryRun = next?.dryRun === true;
    dryRunBadge.hidden = !dryRun;
    if (Array.isArray(next?.windows)) {
      browserWindows = next.windows
        .filter((window) => window && Number.isInteger(Number(window.id)) && Number(window.id) > 0)
        .map((window) => ({
          id: Number(window.id),
          title: String(window.title || "").slice(0, 300),
          browser: String(window.browser || "").slice(0, 40),
        }));
    }
    const browser = next?.browserControl;
    const armed = browser?.textArmed === true || next?.browserTextArmed === true;
    const seconds = Number(browser?.textExpiresIn ?? next?.browserTextExpiresIn ?? 0);
    textLeaseUntil = armed ? Date.now() + Math.max(0, seconds) * 1000 : 0;
    renderLease();
    renderTargetWindows();
    renderAvailability();
    return true;
  }

  function acceptSharedSession(next) {
    if (!mounted || cleanedUp || !isAuthoritativeBrowserState(next)
      || !desktopPage.isSharedBrowserControlSession(next)) {
      desktopPage.stopSharedBrowserGaze("shared-session-invalid");
      failClosed();
      return;
    }
    const current = sessionState;
    if (current?.active === true && (current.sessionId !== next.sessionId
      || current.sessionVersion !== next.sessionVersion
      || next.authorizationEpoch < current.authorizationEpoch
      || next.authorizationEpoch > current.authorizationEpoch + 1)) {
      desktopPage.stopSharedBrowserGaze("shared-session-changed");
      failClosed();
      return;
    }
    if (current?.active !== true && !isSafeControlSession(next)) {
      desktopPage.stopSharedBrowserGaze("shared-session-unsafe");
      failClosed();
      return;
    }
    applyState(next);
  }

  function failClosed() {
    textLeaseUntil = 0;
    browserWindows = [];
    quickMode = "prepare";
    applyState({
      ...(sessionState || {}),
      active: false,
      allowClicks: false,
      clicksRequested: false,
      textOnly: false,
      textArmed: false,
      textSecondsRemaining: 0,
      browserTextArmed: false,
      browserTextExpiresIn: 0,
      browserControl: {
        ...(sessionState?.browserControl || {}),
        textArmed: false,
        textExpiresIn: 0,
        target: null,
      },
      windows: [],
    }, generation);
    controlBlocked = true;
    renderAvailability();
  }

  function browserFence() {
    const target = sessionState?.browserControl?.target;
    return {
      sessionId: sessionState?.sessionId,
      sessionVersion: sessionState?.sessionVersion,
      authorizationEpoch: sessionState?.authorizationEpoch,
      targetId: target === null ? null : target?.id,
    };
  }

  function invalidBrowserResponse() {
    const error = new Error(L(
      "桥接返回了无效浏览器控制响应，已停止使用旧目标。",
      "The bridge returned an invalid browser-control response; the stale target was released."
    ));
    error.code = "invalid-browser-response";
    error.status = 409;
    return error;
  }

  function hasBrowserStateEnvelope(next) {
    const browser = next?.browserControl;
    const target = browser?.target;
    const expiry = browser?.textExpiresIn;
    return next?.ok === true
      && typeof next.active === "boolean"
      && Number.isInteger(next.sessionVersion)
      && next.sessionVersion >= 0
      && Number.isInteger(next.authorizationEpoch)
      && next.authorizationEpoch >= 0
      && typeof next.sessionId === "string"
      && typeof next.browserTextArmed === "boolean"
      && browser !== null
      && typeof browser === "object"
      && !Array.isArray(browser)
      && typeof browser.textArmed === "boolean"
      && Number.isInteger(expiry)
      && expiry >= 0
      && (target === null || (target !== undefined
        && typeof target === "object"
        && !Array.isArray(target)
        && Number.isInteger(target.id)
        && target.id > 0))
      && next.browserTextArmed === browser.textArmed
      && (browser.textArmed ? expiry > 0 && expiry <= 60 : expiry === 0);
  }

  function isStoppedBrowserState(next) {
    return hasBrowserStateEnvelope(next)
      && next.active === false
      && next.sessionId === ""
      && next.browserControl.target === null
      && next.browserTextArmed === false
      && next.allowClicks === false
      && next.clicksRequested === false
      && next.textOnly === false
      && next.textArmed === false
      && next.textSecondsRemaining === 0;
  }

  function isActiveBrowserState(next) {
    const desktopExpiry = next?.textSecondsRemaining;
    return hasBrowserStateEnvelope(next)
      && next.active === true
      && next.sessionId.trim().length > 0
      && typeof next.textOnly === "boolean"
      && typeof next.allowClicks === "boolean"
      && typeof next.clicksRequested === "boolean"
      && typeof next.textArmed === "boolean"
      && Number.isFinite(desktopExpiry) && desktopExpiry >= 0
      && (next.textArmed ? desktopExpiry > 0 : desktopExpiry === 0);
  }

  function isAuthoritativeBrowserState(next) {
    return hasBrowserStateEnvelope(next)
      && (next.active ? isActiveBrowserState(next) : isStoppedBrowserState(next));
  }

  function isStartedBrowserSession(previous, next) {
    return isSafeControlSession(next)
      && next.sessionVersion === previous.sessionVersion + 1
      && next.authorizationEpoch === previous.authorizationEpoch + 1
      && next.sessionId !== previous.sessionId
      && next.browserControl.target === null;
  }

  function assertWindowList(result) {
    if (!Array.isArray(result?.windows)) rejectInvalidBrowserResponse();
    const seen = new Set();
    for (const window of result.windows) {
      if (!window || typeof window !== "object" || !Number.isInteger(window.id)
        || window.id <= 0 || seen.has(window.id) || typeof window.title !== "string"
        || typeof window.browser !== "string") {
        rejectInvalidBrowserResponse();
      }
      seen.add(window.id);
    }
  }

  function ownsBrowserState(next, expected, { epochOffset = 0, targetId = expected.targetId, lease = "either" } = {}) {
    const browser = next?.browserControl;
    if (!isBrowserControlSession(next)) return false;
    const targetMatches = targetId === null
      ? browser.target === null
      : Number.isInteger(targetId) && targetId > 0 && browser.target?.id === targetId;
    const expiry = browser.textExpiresIn;
    const leaseValid = next.browserTextArmed === false
      ? browser.textArmed === false && expiry === 0
      : next.browserTextArmed === true
        && browser.textArmed === true
        && Number.isInteger(expiry)
        && expiry >= 1
        && expiry <= 60;
    return next.sessionId === expected.sessionId
      && next.sessionVersion === expected.sessionVersion
      && next.authorizationEpoch === expected.authorizationEpoch + epochOffset
      && targetMatches
      && leaseValid
      && (lease !== "armed" || next.browserTextArmed === true)
      && (lease !== "disarmed" || next.browserTextArmed === false);
  }

  function rejectInvalidBrowserResponse() {
    failClosed();
    throw invalidBrowserResponse();
  }

  function assertOwnedBrowserResponse(next, expected, options = {}) {
    if (!ownsBrowserState(sessionState, expected) || !ownsBrowserState(next, expected, options)) {
      rejectInvalidBrowserResponse();
    }
  }

  async function withSharedAuthorizationTransition(expected, targetId, work) {
    const release = desktopPage.beginSharedBrowserAuthorizationTransition(expected, { targetId });
    if (!release) rejectInvalidBrowserResponse();
    try {
      return await work();
    } finally {
      release();
    }
  }

  async function ensureBrowserSession(version, signal) {
    const health = await bridgeHealth();
    assertCurrent(version, signal);
    if (!health.ok) throw new Error(health.reason || L("本地桥接不可用。", "The local bridge is unavailable."));
    let current = await bridgeState();
    assertCurrent(version, signal);
    if (!hasBrowserStateEnvelope(current)) rejectInvalidBrowserResponse();
    if (!isBrowserControlSession(current) || current.textOnly === true) {
      // A session that still carries a live browser identity (a text-only
      // watchdog pass, an expired text lease, …) can be superseded by a fresh
      // clicks-off session. Anything else — an active session owned by another
      // surface, or one with clicks armed — must be stopped by its owner first.
      const supersedable = current?.active === true
        && current.ok === true
        && Number.isInteger(current.sessionVersion)
        && Number.isInteger(current.authorizationEpoch)
        && typeof current.sessionId === "string" && current.sessionId.trim().length > 0
        && current.browserControl !== null && typeof current.browserControl === "object"
        && typeof current.browserControl.textArmed === "boolean"
        && current.allowClicks !== true
        && current.clicksRequested !== true;
      if (current?.active !== false && !supersedable) rejectInvalidBrowserResponse();
      const previous = current;
      pendingSessionStarts += 1;
      try {
        current = await bridgeStart({
          allowClicks: false,
          userConfirmed: false,
          expectedSessionVersion: previous.sessionVersion,
          signal,
        });
        assertCurrent(version, signal);
        if (!isStartedBrowserSession(previous, current)) rejectInvalidBrowserResponse();
        applyState(current, version);
        return current;
      } finally {
        pendingSessionStarts -= 1;
      }
    }
    applyState(current, version);
    return current;
  }

  async function loadBrowserWindows(signal, version = generation) {
    const expected = browserFence();
    if (!ownsBrowserState(sessionState, expected)) rejectInvalidBrowserResponse();
    const result = await bridgeBrowserWindows({ signal });
    assertCurrent(version, signal);
    assertOwnedBrowserResponse(result, expected);
    assertWindowList(result);
    applyState(result, version);
    return result.windows;
  }

  async function ensureBrowserTarget(signal, version = generation) {
    const current = await ensureBrowserSession(version, signal);
    assertCurrent(version, signal);
    if (current.browserControl?.target) return current;
    if (!browserWindows.length) await loadBrowserWindows(signal, version);
    assertCurrent(version, signal);
    const selected = browserWindows.length === 1
      ? browserWindows[0]
      : browserWindows.find((window) => String(window.id) === targetSelect.value);
    if (!selected) throw new Error(L("请先选择一个可用的浏览器窗口。", "Choose an available browser window first."));
    const expected = browserFence();
    if (!ownsBrowserState(sessionState, expected)) rejectInvalidBrowserResponse();
    await withSharedAuthorizationTransition(expected, selected.id, async () => {
      const next = await bridgeBrowserBindTarget(selected.id, { sessionId: expected.sessionId, signal });
      assertCurrent(version, signal);
      assertOwnedBrowserResponse(next, expected, { epochOffset: 1, targetId: selected.id, lease: "disarmed" });
      applyState(next, version);
    });
    return sessionState;
  }

  async function disarmTextLease() {
    if (disarming || stopping || cleanedUp) return;
    generation += 1;
    const version = generation;
    const browserInputAborted = activeOperation?.browserInput === true;
    activeOperation?.controller.abort();
    textLeaseUntil = 0;
    renderLease();
    disarming = true;
    setStatus("pending", L("正在解除浏览器文字租约…", "Disarming the browser text lease…"));
    renderAvailability();
    const handle = beginOwnedBridgeOperation();
    disarmOperation = handle;
    try {
      if (browserInputAborted) {
        const revocation = await beginAmbiguousBrowserInputRevocation();
        const detail = L("浏览器指令结果不确定，已停止使用旧目标。", "The browser command outcome is uncertain; the stale target was released.");
        const message = revocation.stopped ? detail : `${detail}\n${L("未能确认控制已停止，请立即使用急停。", "Could not confirm that control stopped. Use emergency stop now.")}`;
        setStatus("error", message);
        toast(message, { type: "danger", duration: 7000 });
        return;
      }
      const expected = browserFence();
      if (!ownsBrowserState(sessionState, expected)) rejectInvalidBrowserResponse();
      await withSharedAuthorizationTransition(expected, expected.targetId, async () => {
        const next = await bridgeBrowserDisarmText({ sessionId: expected.sessionId, signal: handle.controller.signal });
        assertCurrent(version, handle.controller.signal);
        assertOwnedBrowserResponse(next, expected, { epochOffset: 1, lease: "disarmed" });
        applyState(next, version);
      });
      setStatus("ok", L("浏览器文字租约已解除。", "Browser text lease disarmed."));
    } catch (error) {
      if (!isCurrent(version, handle.controller.signal)) return;
      setStatus("error", error?.message || String(error));
      toast(error?.message || String(error), { type: "danger", duration: 6000 });
    } finally {
      endBridgeOperation(handle);
      if (disarmOperation === handle) {
        disarmOperation = null;
        disarming = false;
      }
      if (mounted && !cleanedUp) renderAvailability();
    }
  }

  async function runCommand(label, work) {
    if (pending || stopping || disarming || leaveRevocation !== null || cleanedUp) return;
    controlBlocked = false;
    const focusBefore = document.activeElement;
    const version = generation;
    const handle = beginOwnedBridgeOperation();
    activeOperation = handle;
    pending = true;
    setStatus("pending", L("正在处理：", "Working: ") + label);
    renderAvailability();
    try {
      await work(handle.controller.signal, version);
      if (!isCurrent(version, handle.controller.signal)) return;
      if (statusTone === "pending") {
        setStatus("ok", dryRun
          ? L(`干跑已完成（未发送）：${label}`, `Dry-run completed (nothing sent): ${label}`)
          : L(`已完成：${label}`, `Done: ${label}`));
      }
    } catch (error) {
      if (!isCurrent(version, handle.controller.signal)) return;
      if (error?.ambiguousBrowserInput) {
        const revocation = await beginAmbiguousBrowserInputRevocation();
        if (!isCurrent(version, handle.controller.signal)) return;
        const detail = error?.message || String(error);
        const safety = L("浏览器指令结果不确定，已停止使用旧目标。", "The browser command outcome is uncertain; the stale target was released.");
        const message = `${detail}\n${revocation.stopped ? safety : `${safety}\n${L("未能确认控制已停止，请立即使用急停。", "Could not confirm that control stopped. Use emergency stop now.")}`}`;
        setStatus("error", message);
        toast(message, { type: "danger", duration: 7000 });
        return;
      }
      if (error?.code === "cancelled") {
        if (!stopping) setStatus("idle", L("操作已取消。", "The operation was cancelled."));
      } else {
        setStatus("error", error?.message || String(error));
        toast(error?.message || String(error), { type: "danger", duration: 6000 });
        if (error?.status === 403) {
          failClosed();
          const detail = error?.message || String(error);
          const safety = L("无法确认浏览器当前状态，已停止使用旧目标。请刷新后重试。", "Could not confirm the browser state; the stale target was released. Refresh and retry.");
          setStatus("error", detail === safety ? detail : `${detail}\n${safety}`);
          const current = await bridgeState(undefined, { signal: handle.controller.signal }).catch(() => null);
          if (!isCurrent(version, handle.controller.signal)) return;
          if (current && isAuthoritativeBrowserState(current) && current.browserControl.target === null) {
            applyState(current, version);
          }
        }
      }
    } finally {
      endBridgeOperation(handle);
      if (activeOperation === handle) activeOperation = null;
      pending = false;
      // A command can settle without producing a result (a background state
      // refresh moved the generation, or the response was already superseded).
      // Leaving the tone on "pending" would strand the page on "Working: …" with
      // every control disabled, so fall back to a neutral confirmation.
      if (mounted && !cleanedUp && statusTone === "pending" && isCurrent(version, null)) {
        setStatus("ok", L(`已完成：${label}`, `Done: ${label}`));
      }
      if (mounted && !cleanedUp) {
        renderAvailability();
        if (document.activeElement === document.body && focusBefore instanceof HTMLElement
          && focusBefore.isConnected && !focusBefore.disabled) {
          focusBefore.focus({ preventScroll: true });
        }
      }
    }
  }

  async function confirmText(target) {
    return confirmDialog({
      title: L("允许浏览器文字输入？", "Allow browser text input?"),
      message: L(
        `将向${target}输入文字，租约为 ${TEXT_LEASE_SECONDS} 秒。单次最多 80 个字符，每分钟最多 600 个字符。不会自动按回车；提交搜索或表单必须再次单独确认。`,
        `Text will be typed into ${target} under a ${TEXT_LEASE_SECONDS}-second lease. Limits are 80 characters per request and 600 per minute. Enter is never pressed automatically; submitting a search or form requires separate confirmation.`
      ),
      confirmLabel: L(`允许输入 ${TEXT_LEASE_SECONDS} 秒`, `Allow typing for ${TEXT_LEASE_SECONDS}s`),
      cancelLabel: L("取消", "Cancel"),
      tone: "warn",
      onEmergency: emergencyStop,
    });
  }

  async function armAndType(text, purpose, signal, version) {
    const expected = browserFence();
    const { sessionId, authorizationEpoch: expectedAuthorizationEpoch, targetId: expectedWindowId } = expected;
    if (!ownsBrowserState(sessionState, expected)) rejectInvalidBrowserResponse();
    const armed = await bridgeBrowserArmText({
      seconds: TEXT_LEASE_SECONDS,
      sessionId,
      expectedAuthorizationEpoch,
      signal,
    });
    assertCurrent(version, signal);
    assertOwnedBrowserResponse(armed, expected, { lease: "armed" });
    applyState(armed, version);
    const typeExpected = browserFence();
    markActiveBrowserInput();
    const result = await bridgeBrowserTypeText(text, purpose, {
      sessionId,
      expectedAuthorizationEpoch,
      expectedWindowId,
      signal,
    });
    assertCurrent(version, signal);
    assertOwnedBrowserResponse(result, typeExpected);
    applyState(result, version);
  }

  async function action(name, signal, confirmed = false, version = generation) {
    assertCurrent(version, signal);
    const expected = browserFence();
    if (!ownsBrowserState(sessionState, expected)) rejectInvalidBrowserResponse();
    markActiveBrowserInput();
    const result = await bridgeBrowserAction(name, {
      confirmed,
      sessionId: expected.sessionId,
      expectedAuthorizationEpoch: expected.authorizationEpoch,
      signal,
    });
    assertCurrent(version, signal);
    assertOwnedBrowserResponse(result, expected);
    return result;
  }

  function regularActionButton(label, name, iconName, options) {
    const button = commandButton(label, name, iconName, () => runCommand(label, async (signal, version) => {
      await ensureBrowserTarget(signal, version);
      const result = await action(name, signal, false, version);
      assertCurrent(version, signal);
      applyState(result, version);
    }), options);
    commandButtons.add(button);
    return button;
  }

  function confirmedActionButton(label, name, iconName, title, message, confirmLabel) {
    const button = commandButton(label, name, iconName, () => runCommand(label, async (signal, version) => {
      await ensureBrowserTarget(signal, version);
      const confirmed = await confirmDialog({
        title,
        message,
        confirmLabel,
        cancelLabel: L("取消", "Cancel"),
        tone: "warn",
        onEmergency: emergencyStop,
      });
      assertCurrent(version, signal);
      if (!confirmed) {
        if (!stopping) setStatus("idle", L("已取消，未发送命令。", "Cancelled; no command sent."));
        return;
      }
      const result = await action(name, signal, true, version);
      assertCurrent(version, signal);
      applyState(result, version);
    }), { danger: true });
    commandButtons.add(button);
    return button;
  }

  const prepareButton = commandButton(L("输入并准备提交", "Type and prepare to submit"), "prepare", "keyboard", () => runCommand(L("输入并准备提交", "Type and prepare to submit"), async (signal, version) => {
    const value = cleanText(queryInput.value);
    await ensureBrowserTarget(signal, version);
    if (!await confirmText(L("浏览器地址栏", "the browser address bar"))) {
      if (!stopping) setStatus("idle", L("已取消，未聚焦地址栏或输入文字。", "Cancelled; the address bar was not focused and no text was typed."));
      return;
    }
    assertCurrent(version, signal);
    await action("address", signal, false, version);
    assertCurrent(version, signal);
    await armAndType(value, textPurpose(value), signal, version);
    setStatus("ok", L("已输入，尚未提交。请检查内容后单独确认提交。", "Typed but not submitted. Check the content, then confirm submission separately."));
  }));
  const pageTextButton = commandButton(L("输入到当前网页", "Type into current page"), "type-page", "keyboard", () => runCommand(L("输入到当前网页", "Type into current page"), async (signal, version) => {
    const value = cleanText(pageTextInput.value);
    await ensureBrowserTarget(signal, version);
    if (!await confirmText(L("当前网页的目标字段", "the target field on the current page"))) {
      if (!stopping) setStatus("idle", L("已取消，未输入文字。", "Cancelled; no text was typed."));
      return;
    }
    assertCurrent(version, signal);
    await armAndType(value, "page", signal, version);
    setStatus("ok", L("已输入到当前网页，未按回车。", "Typed into the current page without pressing Enter."));
  }));
  const findButton = commandButton(L("查找", "Find"), "find-type", "search", () => runCommand(L("页内查找", "Find on page"), async (signal, version) => {
    const value = cleanText(findInput.value);
    await ensureBrowserTarget(signal, version);
    if (!await confirmText(L("页面查找框", "the page find box"))) {
      if (!stopping) setStatus("idle", L("已取消，未打开查找或输入文字。", "Cancelled; find was not opened and no text was typed."));
      return;
    }
    assertCurrent(version, signal);
    await action("find", signal, false, version);
    assertCurrent(version, signal);
    await armAndType(value, "page", signal, version);
    setStatus("ok", L("已输入查找内容。", "Find text entered."));
  }));
  commandButtons.add(prepareButton);
  commandButtons.add(pageTextButton);
  commandButtons.add(findButton);
  commandButtons.add(disarmButton);

  const emergency = h("button", {
    type: "button",
    class: "emergency-btn browser-emergency",
    onclick: emergencyStop,
  }, icon("power", 20), L("立即停止", "Stop now"));
  const targetCard = h("section", { class: "card browser-target-card" },
    h("div", { class: "section-heading" }, h("div", {}, h("span", { class: "eyebrow", text: L("精确目标", "Exact target") }), h("h2", { text: L("目标浏览器窗口", "Target browser window") }))),
    targetSummary,
    h("div", { class: "toolbar-row" }, refreshTargetsButton, bindTargetButton, clearTargetButton),
    h("p", { class: "hint", text: L("只列出可见的 Edge / Chrome 窗口，并排除 IrisTalk 控制窗口。标题仅保留在本机内存中；每次输入前后都会核对同一窗口，结束后恢复 IrisTalk 焦点。", "Only visible Edge / Chrome windows are listed, with the IrisTalk control window excluded. Titles stay in local memory; every input verifies the same window before and after, then restores focus to IrisTalk.") })
  );

  page.appendChild(h("div", { class: "page-head" },
    h("div", { class: "page-head-main" },
      h("nav", { class: "crumbs", "aria-label": L("面包屑", "Breadcrumb") }, h("a", { href: "#/", text: L("首页", "Home") }), h("span", { text: "/" }), h("span", { text: L("控制", "Control") }), h("span", { text: "/" }), h("span", { text: L("浏览器与网页", "Browsers & pages") })),
      h("h1", { text: L("控制浏览器与网页", "Control browsers & pages") }),
      h("p", { class: "lede", text: L("把 IrisTalk 与 Edge 或 Chrome 并排放在同一屏幕。IrisTalk 保持可见以持续处理摄像头；只有明确命令才会切换到浏览器。点击默认关闭，提交与关闭标签逐次确认。", "Keep IrisTalk beside Edge or Chrome on the same screen. IrisTalk stays visible for camera processing; only an explicit command switches to the browser. Clicks stay off, and submission or closing a tab always needs separate confirmation.") })
    ),
    h("div", { class: "page-actions" },
      dryRunBadge,
      h("a", { class: "btn", href: "#/desktop" }, icon("gaze", 16), L("桌面眼控", "Desktop gaze")),
      emergency
    )
  ));
  page.appendChild(status);
  page.appendChild(leaveWarningBox);
  page.appendChild(h("div", { class: "browser-layout" },
    h("div", { class: "browser-main" },
      quickCard,
      targetCard,
      h("section", { class: "card browser-search-card" },
        h("div", { class: "section-heading" }, h("div", {}, h("span", { class: "eyebrow", text: L("搜索与导航", "Search & navigation") }), h("h2", { text: L("先输入，再决定是否提交", "Type first; submit only when you decide") }))),
        h("div", { class: "browser-input-row" },
          h("label", { class: "field browser-query-field" }, h("span", { class: "field-label", text: L("搜索或输入网址", "Search or enter a URL") }), queryInput),
          prepareButton
        ),
        h("p", { class: "hint", text: L("完整 http/https 网址按地址输入，其他内容按搜索词输入。此按钮不会自动打开网页或提交搜索。", "A full http/https URL is typed as an address; other text is typed as a search. This button never opens the page or submits the search automatically.") })
      ),
      commandGroup(
        L("标签与页面导航", "Tabs & page navigation"),
        L("常用操作", "Common actions"),
        true,
        h("div", { class: "toolbar-row" },
          regularActionButton(L("打开新标签页", "New tab"), "new_tab", "plus"),
          confirmedActionButton(
            L("关闭当前标签页", "Close current tab"), "close_tab", "trash",
            L("关闭当前标签页？", "Close the current tab?"),
            L("这会关闭 Edge 或 Chrome 当前前台标签页，且不会自动重试。请确认没有未保存的内容。", "This closes the active Edge or Chrome tab and will not be retried. Make sure there is no unsaved work."),
            L("确认关闭标签页", "Confirm close tab")
          )
        ),
        h("div", { class: "toolbar-row" },
          regularActionButton(L("后退", "Back"), "back", "arrowLeft"),
          regularActionButton(L("前进", "Forward"), "forward", "arrowRight"),
          regularActionButton(L("刷新", "Reload"), "reload", "refresh"),
          regularActionButton(L("停止", "Stop"), "stop", "stop")
        )
      ),
      commandGroup(
        L("滚动与页内查找", "Scroll & find on page"),
        L("需要时展开", "Expand when needed"),
        false,
        h("div", { class: "toolbar-row" },
          regularActionButton(L("向上滚动", "Scroll up"), "scroll_up", "arrowUp"),
          regularActionButton(L("向下滚动", "Scroll down"), "scroll_down", "arrowDown"),
          regularActionButton(L("回到顶部", "Scroll to top"), "scroll_top", "arrowUp"),
          regularActionButton(L("滚到底部", "Scroll to bottom"), "scroll_bottom", "arrowDown")
        ),
        h("div", { class: "browser-input-row" },
          h("label", { class: "field browser-query-field" }, h("span", { class: "field-label", text: L("页内查找", "Find on page") }), findInput),
          findButton,
          regularActionButton(L("下一处", "Next match"), "find_next", "chevronDown"),
          regularActionButton(L("关闭", "Close"), "find_close", "x")
        )
      ),
      commandGroup(
        L("文字与提交", "Text & submission"),
        L("单独授权，逐次确认", "Separate authorization and confirmation"),
        false,
        h("label", { class: "field" }, h("span", { class: "field-label", text: L("要输入到当前网页的文字", "Text to type into the current page") }), pageTextInput),
        h("div", { class: "toolbar-row" },
          pageTextButton,
          confirmedActionButton(
            L("提交搜索或表单", "Submit search or form"), "submit", "arrowRight",
            L("确认提交当前搜索或表单？", "Submit the current search or form?"),
            L("这会按一次回车，可能打开网页、发送消息或提交表单。请先检查当前浏览器内容；此操作不会自动重试。", "This presses Enter once and may open a page, send a message or submit a form. Check the active browser content first. This action is never retried automatically."),
            L("确认提交", "Confirm submit")
          )
        ),
        h("p", { class: "hint", text: L("输入文字不会按回车。地址栏搜索、网页字段和表单提交是三个独立步骤。", "Typing never presses Enter. Address-bar search, page-field input and form submission are separate steps.") })
      )
    ),
    h("aside", { class: "browser-aside" },
      h("section", { class: "card browser-lease-card" },
        h("div", { class: "section-heading" }, h("div", {}, h("span", { class: "eyebrow", text: L("独立授权", "Separate authorization") }), h("h2", { text: L("浏览器文字租约", "Browser text lease") }))),
        leaseText,
        h("p", { class: "hint", text: L("默认 45 秒，最长 60 秒；与桌面文字租约完全独立。急停、暂停、离开页面或桥接看门狗都会撤销。", "Defaults to 45 seconds, maximum 60. It is independent from the desktop text lease. Stop, pause, leaving the page or the bridge watchdog revokes it.") }),
        disarmButton
      ),
      h("section", { class: "card browser-reader" },
        h("div", { class: "section-heading" }, h("div", {}, h("span", { class: "eyebrow", text: L("可选能力", "Optional capability") }), h("h2", { text: L("网页可见内容读取", "Read visible page content") }))),
        h("span", { class: "chip chip-quiet", text: L("可选扩展未连接", "Optional reader not connected") }),
        h("p", { class: "hint", text: L("基础浏览器控制不需要扩展。可选扩展只在本机读取当前网页可见文字，不读取表单值、不上传、不持久化。", "Basic browser control needs no extension. The optional reader extracts visible text from the active page locally, without form values, uploads or persistence.") })
      ),
      h("section", { class: "card" },
        h("h2", { text: L("使用边界", "Operating boundaries") }),
        h("ul", { class: "browser-boundaries" },
          h("li", {}, icon("check", 16), L("只接受固定浏览器动作，不执行任意脚本。", "Fixed browser actions only; no arbitrary scripts.")),
          h("li", {}, icon("check", 16), L("命令只发送到已绑定的确切 Edge / Chrome 窗口。", "Commands go only to the exact bound Edge / Chrome window.")),
          h("li", {}, icon("check", 16), L("关闭标签与提交必须逐次确认。", "Closing tabs and submitting need per-action confirmation.")),
          h("li", {}, icon("warn", 16), L("隐藏标签页不会继续眼控；不要在此页面处理紧急操作。", "Gaze control does not continue in hidden tabs; do not use this page for emergency actions."))
        )
      )
    )
  ));
  root.appendChild(page);

  async function emergencyStop() {
    if (stopping || cleanedUp) return;
    desktopPage.stopSharedBrowserGaze("browser-emergency-stop");
    closeModal();
    generation += 1;
    const version = generation;
    stopping = true;
    activeOperation?.controller.abort();
    disarmOperation?.controller.abort();
    disarmOperation = null;
    disarming = false;
    textLeaseUntil = 0;
    controlBlocked = true;
    renderLease();
    renderAvailability();
    setStatus("pending", L("正在发送全局急停…", "Sending the global emergency stop…"));
    const handle = beginOwnedBridgeOperation();
    const panic = await bridgePanic().catch((error) => ({ rejected: true, reason: error }));
    endBridgeOperation(handle);
    if (!mounted || cleanedUp) return;
    stopping = false;
    const safeState = {
      ...(sessionState || {}),
      active: false,
      allowClicks: false,
      clicksRequested: false,
      textArmed: false,
      browserTextArmed: false,
      browserTextExpiresIn: 0,
      browserControl: {
        ...(sessionState?.browserControl || {}),
        textArmed: false,
        textExpiresIn: 0,
        target: null,
      },
    };
    applyState(panic.rejected ? safeState : panic, version);
    renderAvailability();
    if (panic.rejected) setStatus("error", L("急停请求失败：", "Stop request failed: ") + (panic.reason?.message || String(panic.reason)));
    else setStatus("ok", L("已停止控制并解除浏览器文字租约。", "Control stopped and the browser text lease disarmed."));
  }

  async function refreshStatus() {
    const version = stateVersion;
    try {
      const health = await bridgeHealth();
      if (!health.ok) throw new Error(health.reason || L("本地桥接不可用。", "The local bridge is unavailable."));
      const current = await bridgeState();
      if (canApplyPassiveState(version)) {
        if (!isAuthoritativeBrowserState(current)) rejectInvalidBrowserResponse();
        applyState(current);
        if (current.active && isBrowserControlSession(current)) {
          const requestVersion = stateVersion;
          const expected = browserFence();
          const listed = await bridgeBrowserWindows();
          if (canApplyPassiveState(requestVersion)) {
            assertOwnedBrowserResponse(listed, expected);
            assertWindowList(listed);
            applyState(listed);
          }
        }
      }
    } catch (error) {
      if (!mounted || cleanedUp) return;
      if (error?.code === "invalid-browser-response") setStatus("error", error.message);
      else if (version === stateVersion && statusTone === "idle") setStatus("warn", error?.message || String(error));
    }
  }

  async function refreshAfterLeaveRevocations() {
    while (leaveRevocation) await leaveRevocation;
    if (!mounted || cleanedUp) return;
    refreshStatus();
    if (leaveWarning) setStatus("warn", leaveWarning);
  }

  function onVisibilityChange() {
    if (document.hidden) {
      prepareForLeave();
      return;
    }
    leaveRequested = false;
    refreshAfterLeaveRevocations();
  }

  function onPageHide() {
    prepareForLeave();
  }

  renderAvailability();
  renderLease();
  renderLeaveWarning();
  document.addEventListener("visibilitychange", onVisibilityChange);
  window.addEventListener("pagehide", onPageHide);
  refreshStatus();
  const leaseTimer = setInterval(renderLease, 500);
  const disposeGaze = desktopPage.mount(root, {
    variant: "browser",
    showHeading: false,
    onSharedSession: acceptSharedSession,
    onEmergencyStop: emergencyStop,
  });

  return () => {
    if (cleanedUp) return;
    prepareForLeave();
    disposeGaze();
    cleanedUp = true;
    mounted = false;
    clearInterval(leaseTimer);
    document.removeEventListener("visibilitychange", onVisibilityChange);
    window.removeEventListener("pagehide", onPageHide);
    cancelPendingBridgeOperations();
    sessionState = null;
    browserWindows = [];
    commandButtons.clear();
    targetButtons.clear();
    textInputs.clear();
  };
}
