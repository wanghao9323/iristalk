/* Sign & gesture page.

   Two pathways, both on-device:
   - quick gestures: six universal hand shapes, no setup;
   - personal signs: the user teaches three short takes per word, stored in
     this browser only. The page never claims to translate full CSL. */

import { h, clear, icon, toast, copyText, confirmDialog, sleep } from "../lib/dom.js";
import { L } from "../lib/i18n.js";
import { QUICK_GESTURES, SIGN_WORDS, SIGN_BY_ID } from "../data/signs.js";
import { store, getSettings } from "../lib/store.js";
import { speak, stopSpeak, isSpeechSupported } from "../lib/tts.js";
import { startHandEngine, HAND_CONNECTIONS, FINGER_TIPS } from "../vision/hands.js";
import { SignRecognizer } from "../vision/signRecognizer.js";
import { describeState } from "../lib/statusText.js";
import { updateSpine } from "../lib/spine.js";
import { registerActions } from "../lib/actions.js";

const SIGNS_KEY = "signs.v1";
const MODE_KEY = "sign.mode";
const MAX_TOKENS = 14;
const MAX_CHARS = 90;

let refs = {};
let engine = null;
let cameraBoot = null;
let cameraStart = null;
let recognizer = null;
let stageObserver = null;
let drawing = false;
let lastDraw = 0;
let cleanupFns = [];
let teachTimer = 0;
let teachActive = false;
let teachRecording = false;
let mounted = false;
let typingOperation = null;
let speechOperation = 0;

const QUICK_ICONS = { open: "hand", fist: "shield", point: "arrowRight", thumb: "check", ok: "sparkles", victory: "hand" };

function isEn() {
  return document.documentElement.lang === "en";
}

function wordText(word, lang = isEn() ? "en" : "zh") {
  if (!word) return "";
  if (word.phraseZh) return lang === "en" ? word.phraseEn : word.phraseZh;
  return lang === "en" ? word.en || word.zh : word.zh || word.en;
}

function loadSigns() {
  const raw = store.get(SIGNS_KEY, {});
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [id, entry] of Object.entries(raw)) {
    if (!entry || !Array.isArray(entry.templates) || !entry.templates.length) continue;
    out[id] = entry;
  }
  return out;
}

function saveSigns(map) {
  store.set(SIGNS_KEY, map);
}

function templatesMap(signs) {
  const map = {};
  for (const [id, entry] of Object.entries(signs)) {
    map[id] = {
      templates: entry.templates,
      threshold: entry.threshold,
      word: SIGN_BY_ID[id] || { id, zh: entry.zh || id, en: entry.en || id },
    };
  }
  return map;
}

function sentenceString(tokens, lang = isEn() ? "en" : "zh") {
  const parts = tokens.map((t) => (lang === "en" ? t.en : t.zh)).filter(Boolean);
  return lang === "en" ? parts.join(" ") : parts.join("");
}

function setChip(node, text, tone = "") {
  if (!node) return;
  node.className = `chip ${tone ? `chip-${tone}` : "chip-quiet"}`.trim();
  clear(node);
  node.appendChild(h("span", { class: "dot" }));
  node.appendChild(document.createTextNode(text));
}

function buildStage() {
  const video = h("video", {
    class: "sign-video",
    playsinline: true,
    autoplay: true,
    muted: true,
    "aria-label": L("手部摄像头预览", "Hand camera preview"),
  });
  const canvas = h("canvas", { class: "sign-overlay", "aria-hidden": "true" });
  const live = h("div", { class: "sign-live", "aria-live": "polite", "aria-atomic": "true" });
  const meter = h("i");
  const handChip = h("span", { class: "chip chip-quiet" }, h("span", { class: "dot" }), L("等待手部", "Show your hand"));
  const fpsChip = h("span", { class: "chip chip-quiet", hidden: true });
  const modeChip = h("span", { class: "chip chip-quiet", hidden: true });
  const startBtn = h("button", {
    class: "btn btn-primary sign-start",
    type: "button",
    onclick: () => startCamera(),
  }, icon("camera", 18), L("启动手势识别", "Start hand tracking"));
  const stopBtn = h("button", {
    class: "btn btn-sm btn-ghost sign-stop",
    type: "button",
    hidden: true,
    onclick: () => stopCamera(),
  }, icon("x", 14), L("关闭摄像头", "Stop camera"));

  const empty = h("div", { class: "sign-empty" },
    h("div", { class: "sign-empty-orb" }, icon("hand", 34)),
    h("h3", { text: L("把手抬到镜头前，就能开始。", "Raise a hand to the camera to begin.") }),
    h("p", { text: L("画面只在本机推理，不上传，也不保存录像。", "Frames are processed on this device. Nothing is uploaded and no video is saved.") }),
    startBtn
  );

  const teach = h("div", { class: "sign-teach", hidden: true });
  const statusChip = h("span", { class: "chip chip-quiet", text: L("摄像头未启动", "Camera off") });
  refs = { ...refs, video, canvas, live, meter, handChip, fpsChip, modeChip, empty, teach, startBtn, stopBtn, statusChip, stage: null };
  return { video, canvas, live, meter, handChip, fpsChip, modeChip, empty, teach, stopBtn, statusChip };
}

function buildQuickPanel() {
  const grid = h("div", { class: "sign-quick-grid" });
  for (const g of QUICK_GESTURES) {
    grid.appendChild(
      h("button", {
        type: "button",
        class: "sign-quick",
        onclick: () => {
          void speakWithFeedback(wordText(g));
        },
        "aria-label": `${g.zh}，${wordText(g)}，${L("点击直接朗读", "Click to speak now")}`,
      },
        h("span", { class: "sign-quick-icon" }, icon(QUICK_ICONS[g.id] || "hand", 20)),
        h("span", { class: "sign-quick-shape", text: isEn() ? g.en : g.zh }),
        h("strong", { text: wordText(g) }),
        h("span", { class: "sign-quick-action", text: L("点击直接朗读", "Click to speak now") }),
        h("span", { class: "sign-quick-how", text: isEn() ? g.howEn : g.howZh })
      )
    );
  }
  return grid;
}

function buildPersonalPanel() {
  const grid = h("div", { class: "sign-word-grid", ref: (el) => { refs.wordGrid = el; } });
  const count = h("span", { class: "chip chip-quiet", ref: (el) => { refs.wordCount = el; } });
  const head = h("div", { class: "sign-panel-head" },
    h("div", {},
      h("h3", { text: L("我的手势词表", "My sign vocabulary") }),
      h("p", { class: "muted", text: L("每个词由你亲自录三次。手语因地区、学校和每个人而不同。", "Record each word three times yourself. Sign languages vary by region, school and person.") })
    ),
    count
  );
  refs.wordGrid = grid;
  refreshWords();
  return h("div", { class: "sign-personal" }, head, grid);
}

function refreshWords() {
  const grid = refs.wordGrid;
  if (!grid) return;
  const signs = loadSigns();
  clear(grid);
  const learned = SIGN_WORDS.filter((w) => signs[w.id]);
  if (refs.wordCount) {
    refs.wordCount.textContent = L(`已学 ${learned.length} / ${SIGN_WORDS.length}`, `${learned.length} / ${SIGN_WORDS.length} learned`);
  }
  for (const word of SIGN_WORDS) {
    const entry = signs[word.id];
    const isLearned = !!entry;
    grid.appendChild(
      h("div", { class: `sign-word ${isLearned ? "is-learned" : ""}`.trim() },
        h("div", { class: "sign-word-top" },
          h("strong", { text: wordText(word) }),
          h("span", { class: `chip ${isLearned ? "chip-ok" : "chip-quiet"}`.trim() },
            isLearned ? icon("check", 12) : icon("plus", 12),
            isLearned ? L("已学习", "Learned") : L("未学习", "Not yet"))
        ),
        h("p", { class: "sign-word-hint", text: isEn() ? word.hintEn : word.hintZh }),
        h("div", { class: "row sign-word-actions" },
          h("button", {
            type: "button",
            class: "btn btn-sm",
            onclick: () => beginTeach(word),
          }, icon("video", 14), isLearned ? L("重新录制", "Reteach") : L("教我", "Teach me")),
          isLearned ? h("button", {
            type: "button",
            class: "btn btn-sm btn-ghost",
            onclick: () => {
              const next = loadSigns();
              delete next[word.id];
              saveSigns(next);
              recognizer?.setTemplates(templatesMap(next));
              refreshWords();
              toast(L("已删除这个词的手势。", "Removed this sign."), { type: "info" });
            },
            "aria-label": L("删除手势", "Delete sign"),
          }, icon("trash", 14)) : null
        )
      )
    );
  }
  if (!learned.length) {
    grid.appendChild(
      h("p", { class: "sign-empty-note" },
        L("还没有个人手势。先选一个词，跟着提示录三次即可；句子只在做出手势时自动追加。",
          "No personal signs yet. Pick a word and follow the prompt three times; the sentence appends only when a sign fires."))
    );
  }
}

function buildSentence() {
  const tokens = h("div", { class: "sign-tokens", ref: (el) => { refs.tokens = el; } });
  const empty = h("p", { class: "sign-token-empty", text: L("做出的手势会出现在这里。", "Gestures you make will appear here.") });
  const actions = h("div", { class: "sign-sentence-actions" },
    h("button", { type: "button", class: "btn btn-sm btn-primary", onclick: speakSentence, ref: (el) => { refs.speakBtn = el; } },
      icon("volume2", 15), L("朗读", "Speak")),
    h("button", { type: "button", class: "btn btn-sm", onclick: sendToDesktop, ref: (el) => { refs.sendBtn = el; } },
      icon("desktop", 15), L("输入到电脑", "Type on PC")),
    h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: copySentence }, icon("copy", 15), L("复制", "Copy")),
    h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: undoToken }, icon("undo", 15), L("撤销", "Undo")),
    h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: clearTokens }, icon("trash", 15), L("清空", "Clear"))
  );
  refs.sentenceTokens = tokens;
  refs.sentenceEmpty = empty;
  refs.sentenceActions = actions;
  return h("section", { class: "sign-sentence", "aria-label": L("手势句子", "Sign sentence") },
    h("div", { class: "sign-sentence-head" },
      h("div", {},
        h("h3", { text: L("手势句子", "Sign sentence") }),
        h("p", { class: "muted", text: L("只在做出手势时追加；可逐条撤销。", "Appended only when a sign fires; undo any token.") })
      ),
      h("span", { class: "chip chip-quiet", ref: (el) => { refs.sentenceCount = el; } }, "0")
    ),
    tokens,
    actions,
    h("p", { class: "sign-speech-status", role: "status", "aria-live": "polite", ref: (el) => { refs.speechStatus = el; } }),
    h("button", {
      type: "button",
      class: "btn btn-danger sign-typing-panic",
      hidden: true,
      onclick: panicTyping,
      ref: (el) => { refs.typingPanic = el; },
    }, icon("power", 18), L("急停", "Stop now"))
  );
}

function renderTokens() {
  const tokens = refs.tokens;
  if (!tokens) return;
  const list = tokens._list || [];
  clear(tokens);
  if (!list.length) {
    tokens.appendChild(refs.sentenceEmpty);
  } else {
    list.forEach((token, index) => {
      tokens.appendChild(
        h("span", { class: "sign-token" },
          isEn() ? token.en : token.zh,
          h("button", {
            type: "button",
            "aria-label": L(`删除第 ${index + 1} 个词`, `Remove token ${index + 1}`),
            onclick: () => { void cancelTyping(); list.splice(index, 1); renderTokens(); },
          }, icon("x", 12))
        )
      );
    });
  }
  const last = list[list.length - 1];
  if (last?.suggest && last.alternatives?.length) {
    const alt = last.alternatives[0];
    const altWord = alt.word || {};
    tokens.appendChild(h("div", { class: "sign-suggestion", role: "status" },
      icon("suggestion", 16),
      h("span", { text: L(`可能是「${altWord.zh || alt.id}」？`, `Maybe “${altWord.en || alt.id}”?`) }),
      h("button", { type: "button", class: "btn btn-sm", "data-suggest-replace": "1", onclick: () => { void cancelTyping(); list[list.length - 1] = { id: alt.id, mode: "personal", zh: altWord.zh, en: altWord.en, confidence: alt.confidence, alternatives: [], suggest: false }; renderTokens(); } }, L("替换", "Replace")),
      h("button", { type: "button", class: "btn btn-sm btn-ghost", "data-suggest-undo": "1", onclick: () => { void cancelTyping(); list.pop(); renderTokens(); } }, L("撤销", "Undo")),
      h("button", { type: "button", class: "btn btn-sm btn-ghost", "data-suggest-dismiss": "1", onclick: () => { last.suggest = false; renderTokens(); } }, L("不是", "No"))
    ));
  }
  const count = sentenceString(list).length;
  if (refs.sentenceCount) refs.sentenceCount.textContent = String(list.length);
  if (refs.speakBtn) refs.speakBtn.disabled = !list.length || !isSpeechSupported();
  if (refs.sendBtn) refs.sendBtn.disabled = !list.length || !!typingOperation;
}

function addToken(payload) {
  if (teachActive) return;
  void cancelTyping();
  const list = refs.tokens?._list || [];
  const word = payload.sign || {};
  const zh = payload.mode === "quick" ? word.phraseZh : word.zh;
  const en = payload.mode === "quick" ? word.phraseEn : word.en;
  if (!zh && !en) return;
  const current = sentenceString(list);
  const addition = isEn() ? en : zh;
  if (current.length + addition.length > MAX_CHARS) {
    toast(L("句子已接近上限，请先朗读或清空。", "The sentence is near its limit; speak or clear it first."), { type: "warn" });
    return;
  }
  if (list.length >= MAX_TOKENS) {
    const removed = list.shift();
    const removedText = isEn() ? removed.en : removed.zh;
    toast(L(`已移除最早的「${removedText}」；句子最多保留 14 个词。`, `Removed the oldest “${removedText}”; the sentence keeps up to 14 tokens.`), { type: "warn", duration: 4200 });
  }
  list.push({
    id: payload.id, mode: payload.mode, zh, en, confidence: payload.confidence,
    alternatives: payload.alternatives || [],
    suggest: payload.mode === "personal" && (payload.confidence || 1) < 0.65 && (payload.alternatives || []).length > 0,
  });
  refs.tokens._list = list;
  renderTokens();
  setChip(refs.modeChip, payload.mode === "personal"
    ? L("个人手势", "Personal sign")
    : L("快捷手势", "Quick gesture"), "ok");
  if (getSettings().autoSpeak && isSpeechSupported()) {
    void speakWithFeedback(addition);
  }
  flashLive(L(`已加入句子：${word.zh || word.phraseZh || ""}`, `Added to sentence: ${word.en || word.phraseEn || ""}`), "ok");
}

function setSpeechStatus(text, tone = "") {
  if (!refs.speechStatus) return;
  refs.speechStatus.textContent = text;
  refs.speechStatus.dataset.tone = tone;
}

function speakWithFeedback(text) {
  const operation = ++speechOperation;
  const isCurrent = () => mounted && operation === speechOperation;
  setSpeechStatus(L("正在用本机语音朗读…", "Speaking with the on-device voice…"));
  return speak(text, {
    onStart: () => {
      if (isCurrent()) setSpeechStatus(L("正在朗读。", "Speaking."));
    },
    onEnd: () => {
      if (isCurrent()) setSpeechStatus(L("朗读完成。", "Finished speaking."), "ok");
    },
  }).then((ok) => {
    if (!ok && isCurrent()) {
      setSpeechStatus(L("朗读未完成，请检查系统音色。", "Speech did not finish; check the system voices."), "warn");
    }
    return ok;
  });
}

function speakSentence() {
  const list = refs.tokens?._list || [];
  if (!list.length) return;
  void speakWithFeedback(sentenceString(list));
}

async function copySentence() {
  const text = sentenceString(refs.tokens?._list || []);
  if (!text) return;
  try {
    await copyText(text);
    toast(L("句子已复制。", "Sentence copied."), { type: "ok" });
  } catch {
    toast(L("复制失败，请手动选择。", "Copy failed; select the text manually."), { type: "warn" });
  }
}

function undoToken() {
  const list = refs.tokens?._list || [];
  void cancelTyping();
  list.pop();
  renderTokens();
}

function clearTokens() {
  void cancelTyping();
  if (refs.tokens) refs.tokens._list = [];
  renderTokens();
}

function splitForTyping(text, size = 80) {
  const chunks = [];
  let rest = String(text || "");
  while (rest.length > size) {
    const newline = rest.lastIndexOf("\n", size - 1);
    const cut = newline >= 0 ? newline + 1 : size;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) chunks.push(rest);
  return chunks;
}

function typingIsCurrent(operation) {
  return typingOperation === operation && !operation.cancelled && mounted;
}

function releaseTyping(operation) {
  if (operation.release) return operation.release;
  operation.release = (async () => {
    if (!operation.mod) return;
    const panicRequest = operation.panicRequest;
    if (panicRequest) {
      operation.typeController?.abort();
      await Promise.allSettled([operation.sessionRequest, operation.armRequest, operation.typeRequest]);
      try {
        await panicRequest;
        operation.panicked = true;
        return;
      } catch {
        if (operation.panicRequest === panicRequest) operation.panicRequest = null;
      }
    }
    if (operation.panicked) return;
    if (operation.armed) {
      if (operation.armRequest) {
        try { await operation.armRequest; } catch { /* the lease may not have been granted */ }
      }
      const disarmRequest = operation.mod.bridgeDisarmText({ sessionId: operation.sessionId });
      operation.typeController?.abort();
      if (operation.typeRequest) {
        try { await operation.typeRequest; } catch { /* the chunk may not have been delivered */ }
      }
      try { await disarmRequest; } catch { /* best effort on teardown */ }
    }
    if (operation.ownsSession) {
      if (operation.sessionRequest) {
        try { await operation.sessionRequest; } catch { /* the session may not have started */ }
      }
      if (operation.sessionId) {
        try { await operation.mod.bridgePause("typing-finished", { sessionId: operation.sessionId }); } catch { /* a newer session may own control */ }
      }
    }
  })();
  return operation.release;
}

async function panicTyping() {
  const operation = typingOperation;
  if (!operation || operation.panicRequest) return;
  operation.cancelled = true;
  operation.panicking = true;
  operation.typeController?.abort();
  if (!operation.mod) return;
  const panicRequest = operation.mod.bridgePanic({ keepalive: true });
  operation.panicRequest = panicRequest;
  // Pending arm/type cleanup can take seconds, so surface the panic result without waiting for it.
  void panicRequest.catch(() => {});
  if (refs.typingPanic) refs.typingPanic.disabled = true;
  setSpeechStatus(L("正在发送急停…", "Sending emergency stop…"), "warn");
  let confirmed = true;
  try {
    await panicRequest;
  } catch {
    confirmed = false;
  }
  if (operation.panicRequest !== panicRequest) return;
  if (confirmed) {
    operation.panicked = true;
    if (typingOperation === operation) typingOperation = null;
    if (refs.typingPanic) {
      refs.typingPanic.hidden = true;
      refs.typingPanic.disabled = false;
    }
    setSpeechStatus(L("已急停，所有输入授权已撤销。", "Emergency stop sent; all input permission was revoked."), "ok");
    renderTokens();
    void releaseTyping(operation);
    return;
  }
  operation.panicRequest = null;
  // A failed panic may leave teardown waiting on an unresolved arm; allow a fresh retry.
  operation.release = null;
  if (refs.typingPanic) refs.typingPanic.disabled = false;
  setSpeechStatus(L("急停请求未确认。请按 Ctrl+Alt+Q，或关闭桥接窗口。", "Emergency stop was not confirmed. Press Ctrl+Alt+Q or close the bridge window."), "warn");
}

function cancelTyping() {
  const operation = typingOperation;
  if (!operation) return Promise.resolve();
  operation.cancelled = true;
  return releaseTyping(operation);
}

async function sendToDesktop() {
  if (typingOperation) return;
  const text = sentenceString(refs.tokens?._list || []);
  if (!text) {
    toast(L("先做几个手势，组成一句话。", "Make a few signs to build a sentence first."), { type: "info" });
    return;
  }
  const operation = {
    mod: null,
    armed: false,
    ownsSession: false,
    authorizationEpoch: null,
    sessionRequest: null,
    armRequest: null,
    typeRequest: null,
    typeController: null,
    cancelled: false,
    panicking: false,
    panicked: false,
    panicRequest: null,
    release: null,
  };
  typingOperation = operation;
  if (refs.sendBtn) refs.sendBtn.disabled = true;
  try {
    let mod;
    try {
      mod = await import("../lib/bridge.js");
    } catch {
      toast(L("本地桥接模块加载失败。", "Could not load the local bridge module."), { type: "danger" });
      return;
    }
    operation.mod = mod;
    if (!typingIsCurrent(operation)) return;
    if (refs.typingPanic) refs.typingPanic.hidden = false;
    const info = mod.localSiteInfo();
    if (!info.ok) {
      toast(info.reason, { type: "warn", duration: 7000 });
      return;
    }
    const health = await mod.bridgeHealth();
    if (!typingIsCurrent(operation)) return;
    if (!health.ok) {
      toast(health.reason || L("无法连接本地桥接。", "Cannot reach the local bridge."), { type: "warn", duration: 7000 });
      return;
    }
    if (health.textEnabled === false) {
      toast(L(
        "桥接以 --no-text 启动，文字输入被禁用。",
        "The bridge was started with --no-text, so typing is disabled."
      ), { type: "warn", duration: 6000 });
      return;
    }
    const ok = await confirmDialog({
      title: L("把这句话输入电脑？", "Type this sentence on your computer?"),
      message: L(
        "确认后会有 3 秒倒计时，请切换到要输入的软件或输入框。文字会作为键盘输入发送，45 秒后自动失效；Ctrl+Alt+Q 可随时急停。",
        "After you confirm, a 3-second countdown starts — switch to the app or text field you want. Text is sent as simulated keystrokes, expires after 45 seconds, and Ctrl+Alt+Q stops everything."
      ),
      confirmLabel: L("开始倒计时", "Start countdown"),
      cancelLabel: L("取消", "Cancel"),
      tone: "warn",
    });
    if (!ok || !typingIsCurrent(operation)) return;

    flashLive(L("3 秒后开始输入……请切换窗口", "Typing in 3 s — switch windows"), "warn");
    toast(L("请切换到要输入文字的软件或输入框。", "Switch to the app or input field now."), { type: "info", duration: 2800 });
    await sleep(3000);
    if (!typingIsCurrent(operation)) return;

    if (!health.active) {
      const session = await mod.bridgeState();
      if (!typingIsCurrent(operation)) return;
      operation.ownsSession = true;
      operation.sessionRequest = mod.bridgeStart({
        allowClicks: false,
        userConfirmed: true,
        dryRun: null,
        expectedSessionVersion: session.sessionVersion,
      });
      const started = await operation.sessionRequest;
      operation.sessionId = started.sessionId;
      operation.authorizationEpoch = started.authorizationEpoch;
      if (!typingIsCurrent(operation)) return;
    } else {
      const session = await mod.bridgeState();
      if (!typingIsCurrent(operation)) return;
      operation.sessionId = session.sessionId;
      operation.authorizationEpoch = session.authorizationEpoch;
    }
    operation.armed = true;
    operation.armRequest = mod.bridgeArmText({
      seconds: 45,
      sessionId: operation.sessionId,
      expectedAuthorizationEpoch: operation.authorizationEpoch,
    });
    await operation.armRequest;
    if (!typingIsCurrent(operation)) return;

    let typed = 0;
    const chunks = splitForTyping(text);
    for (const chunk of chunks) {
      if (!typingIsCurrent(operation)) return;
      operation.typeController = new AbortController();
      operation.typeRequest = mod.bridgeTypeText(chunk, {
        sessionId: operation.sessionId,
        expectedAuthorizationEpoch: operation.authorizationEpoch,
        signal: operation.typeController.signal,
      });
      const res = await operation.typeRequest;
      if (!typingIsCurrent(operation)) return;
      typed += Number(res?.chars) || chunk.length;
      if (chunks.length > 1) await sleep(320);
    }
    if (!typingIsCurrent(operation)) return;
    toast(L(`已输入 ${typed} 个字符。`, `Typed ${typed} characters.`), { type: "ok" });
  } catch (err) {
    if (!typingIsCurrent(operation)) return;
    const code = err?.code || "";
    const message = code === "no-token"
      ? L("尚未连接桌面。请先双击 start_all.bat，在桌面控制页点击“一键连接桌面”。", "Desktop is not connected. Double-click start_all.bat, then click Connect desktop in one click on the Desktop page.")
      : code === "network"
        ? L("连接不到本机桥接。请双击 start_all.bat 后，在桌面控制页点击“一键连接桌面”。", "Cannot reach the bridge. Double-click start_all.bat, then click Connect desktop in one click on the Desktop page.")
        : L("输入失败：", "Typing failed: ") + (err?.message || "unknown");
    toast(message, { type: "warn", duration: 6500 });
  } finally {
    await releaseTyping(operation);
    if (typingOperation === operation && !operation.panicking) typingOperation = null;
    if (refs.typingPanic && !operation.panicking) refs.typingPanic.hidden = true;
    renderTokens();
  }
}

function flashLive(text, tone = "") {
  const live = refs.live;
  if (!live) return;
  live.className = `sign-live ${tone ? `is-${tone}` : ""}`.trim();
  live.textContent = text;
}

function drawOverlay(hands) {
  const canvas = refs.canvas;
  const video = refs.video;
  if (!canvas || !video) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = Math.round(rect.width * dpr);
  const hgt = Math.round(rect.height * dpr);
  if (canvas.width !== w || canvas.height !== hgt) {
    canvas.width = w;
    canvas.height = hgt;
  }
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, rect.width, rect.height);
  if (!hands || !hands.length) return;
  const vw = video.videoWidth || 640;
  const vh = video.videoHeight || 480;
  const scale = Math.min(rect.width / vw, rect.height / vh);
  const offX = (rect.width - vw * scale) / 2;
  const offY = (rect.height - vh * scale) / 2;
  const px = (p) => p.x * vw * scale + offX;
  const py = (p) => p.y * vh * scale + offY;
  for (const hand of hands) {
    const lm = hand.landmarks;
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = "rgba(223, 246, 241, 0.9)";
    ctx.shadowColor = "rgba(24, 178, 166, 0.8)";
    ctx.shadowBlur = 10;
    for (const [a, b] of HAND_CONNECTIONS) {
      ctx.beginPath();
      ctx.moveTo(px(lm[a]), py(lm[a]));
      ctx.lineTo(px(lm[b]), py(lm[b]));
      ctx.stroke();
    }
    ctx.shadowBlur = 0;
    for (let i = 0; i < lm.length; i += 1) {
      const tip = FINGER_TIPS.includes(i);
      ctx.beginPath();
      ctx.arc(px(lm[i]), py(lm[i]), tip ? 3.4 : 2.1, 0, Math.PI * 2);
      ctx.fillStyle = tip ? "rgba(127, 214, 201, 1)" : "rgba(251, 253, 252, 0.86)";
      ctx.fill();
    }
    const tip = lm[8];
    ctx.beginPath();
    ctx.arc(px(tip), py(tip), 12, 0, Math.PI * 2);
    ctx.strokeStyle = "rgba(127, 214, 201, 0.55)";
    ctx.lineWidth = 1.6;
    ctx.stroke();
  }
}

function updateStage({ hands, fps }) {
  const hand = hands && hands.length ? hands[0] : null;
  if (refs.fpsChip) refs.fpsChip.textContent = `${Math.round(fps || 0)} fps`;
  if (refs.handChip) {
    if (hand) setChip(refs.handChip, hand.label === "Left" ? L("左手", "Left hand") : hand.label === "Right" ? L("右手", "Right hand") : L("手部在手", "Hand in view"), "ok");
    else setChip(refs.handChip, L("等待手部", "Show your hand"), "quiet");
  }
  if (!refs.live) return;
  if (!hand) {
    refs.live.className = "sign-live";
    refs.live.textContent = L("把手抬到画面中", "Raise your hand into the frame");
    if (refs.meter) refs.meter.style.width = "0%";
    return;
  }
}

function previewState(preview) {
  if (!refs.live) return;
  if (preview.mode === "quick") {
    if (!preview.gestureId) {
      refs.live.className = "sign-live";
      refs.live.textContent = L("保持一个清晰手势", "Hold one clear shape");
      if (refs.meter) refs.meter.style.width = "0%";
      return;
    }
    const g = QUICK_GESTURES.find((x) => x.id === preview.gestureId);
    refs.live.className = "sign-live is-near";
    refs.live.textContent = isEn() ? `${g?.en || ""} → ${g?.phraseEn || ""}` : `${g?.zh || ""} → ${g?.phraseZh || ""}`;
    if (refs.meter) refs.meter.style.width = `${Math.round((preview.progress || 0) * 100)}%`;
    return;
  }
  if (!preview.wordId) {
    if (!preview.armed) {
      refs.live.className = "sign-live is-muted";
      refs.live.textContent = L("放下手，再做下一个", "Lower your hand to sign again");
    } else {
      refs.live.className = "sign-live";
      refs.live.textContent = L("做出你教过的手势", "Make a sign you taught");
    }
    if (refs.meter) refs.meter.style.width = "0%";
    return;
  }
  const word = SIGN_BY_ID[preview.wordId];
  refs.live.className = "sign-live is-near";
  refs.live.textContent = word ? (isEn() ? word.en : word.zh) : preview.wordId;
  if (refs.meter) refs.meter.style.width = `${Math.round((preview.progress || 0.5) * 100)}%`;
}

function onFrame({ hands, fps, now }) {
  if (!(teachActive && !teachRecording)) recognizer?.push(hands, now);
  if (now - lastDraw > 60) {
    lastDraw = now;
    drawOverlay(hands);
  }
  updateStage({ hands, fps });
}

function onStatus(status) {
  if (!refs.statusChip) return;
  if (status.stage === "paused") {
    stopTeach();
    recognizer?.reset();
  }
  syncSignShell();
  const map = {
    sdk: L("加载 SDK", "Loading SDK"),
    model: L("加载手部模型", "Loading model"),
    "model-download": `${L("下载模型", "Downloading")} ${status.progress ? Math.round(status.progress * 100) + "%" : ""}`,
    init: L("初始化", "Starting"),
    camera: L("等待摄像头权限", "Waiting for camera"),
    ready: L("识别中", "Tracking"),
    paused: L("已暂停", "Paused"),
    "inference-error": L("推理重试中", "Retrying"),
    "camera-ended": L("摄像头断开", "Camera stopped"),
    stopped: L("已停止", "Stopped"),
  };
  setChip(refs.statusChip, map[status.stage] || status.message || "", status.stage === "ready" ? "ok" : status.stage === "camera-ended" ? "warn" : "quiet");
  if (status.stage === "ready") {
    refs.empty.hidden = true;
    if (refs.stopBtn) refs.stopBtn.hidden = false;
  }
  if (status.stage === "camera-ended") {
    stopCamera({ silent: true });
    setChip(refs.statusChip, L("摄像头断开", "Camera stopped"), "warn");
    if (refs.startBtn) {
      refs.startBtn.hidden = false;
      clear(refs.startBtn);
      refs.startBtn.appendChild(icon("refresh", 16));
      refs.startBtn.appendChild(document.createTextNode(L("重新启动", "Restart")));
      refs.startBtn.className = "btn btn-primary sign-start";
    }
    refs.empty.hidden = false;
  }
}

let signStateLine = null;

function syncSignShell() {
  if (signStateLine) {
    const d = describeState({ route: "sign", camera: engine ? "ready" : cameraStart ? "starting" : "idle", hidden: document.hidden });
    signStateLine.dataset.tone = d.tone;
    signStateLine.querySelector("span").textContent = L(d.zh, d.en);
  }
  updateSpine({
    camera: engine ? { tone: "ok", label: L("识别中", "Tracking"), value: `${engine.fps || 0} fps` } : { tone: "quiet", label: L("未启动", "Off"), value: L("手部", "Hand") },
    calibration: { tone: "quiet", label: L("无需校准", "No calibration"), value: L("本机模型", "Local model") },
    dwell: { tone: "brand", label: L("手势保持", "Gesture hold"), value: "0.4s" },
    bridge: { tone: "quiet", label: L("句子可输入", "Sentence typing"), value: L("需确认", "Confirm required") },
    safety: { tone: "ok", label: L("点击关闭", "Clicks off"), value: L("急停可用", "Stop ready") },
  });
}

function startCamera() {
  if (engine) {
    stopCamera();
    return Promise.resolve();
  }
  if (cameraBoot) return cameraBoot;
  if (!refs.video || document.hidden) return Promise.resolve();
  const controller = new AbortController();
  cameraStart = controller;
  if (refs.startBtn) refs.startBtn.disabled = true;
  if (refs.stopBtn) refs.stopBtn.hidden = false;
  refs.empty.classList.add("is-loading");
  cameraBoot = bootCamera(controller, refs.video).finally(() => {
    if (cameraStart === controller) cameraBoot = null;
  });
  return cameraBoot;
}

async function bootCamera(controller, video) {
  const isCurrent = () => cameraStart === controller && !controller.signal.aborted && refs.video === video;
  try {
    recognizer = recognizer || new SignRecognizer({ onCommit: addToken, onPreview: previewState });
    recognizer.setMode(store.get(MODE_KEY, "quick") === "personal" ? "personal" : "quick");
    recognizer.setTemplates(templatesMap(loadSigns()));
    const handle = await startHandEngine({
      video,
      signal: controller.signal,
      onStatus: (status) => { if (isCurrent()) onStatus(status); },
      onFrame: (frame) => { if (isCurrent()) onFrame(frame); },
    });
    if (!isCurrent()) {
      handle.stop();
      return;
    }
    engine = handle;
    refs.empty.hidden = true;
    refs.empty.classList.remove("is-loading");
    if (refs.stopBtn) refs.stopBtn.hidden = false;
    if (refs.fpsChip) refs.fpsChip.hidden = false;
    if (refs.modeChip) refs.modeChip.hidden = false;
    setChip(refs.modeChip, recognizer.mode === "personal" ? L("个人手势", "Personal sign") : L("快捷手势", "Quick gesture"));
  } catch (err) {
    if (!isCurrent()) return;
    if (refs.stopBtn) refs.stopBtn.hidden = true;
    toast(err?.message || String(err), { type: "danger", duration: 5200 });
    refs.empty.classList.remove("is-loading");
    refs.empty.hidden = false;
    if (refs.startBtn) {
      refs.startBtn.disabled = false;
      refs.startBtn.hidden = false;
      clear(refs.startBtn);
      refs.startBtn.appendChild(icon("camera", 18));
      refs.startBtn.appendChild(document.createTextNode(L("重试摄像头", "Retry camera")));
    }
    onStatus({ stage: "stopped" });
  } finally {
    if (isCurrent() && refs.startBtn) refs.startBtn.disabled = false;
  }
}

function stopCamera({ silent = false } = {}) {
  cameraStart?.abort();
  cameraStart = null;
  cameraBoot = null;
  if (refs.startBtn) refs.startBtn.disabled = false;
  refs.empty?.classList.remove("is-loading");
  if (teachTimer) { clearTimeout(teachTimer); teachTimer = 0; }
  teachActive = false;
  teachRecording = false;
  refs.teach?.setAttribute("hidden", "");
  try { recognizer?.cancelEnrollment("stopped"); } catch { /* ignore */ }
  try { engine?.stop(); } catch { /* ignore */ }
  engine = null;
  if (refs.stopBtn) refs.stopBtn.hidden = true;
  if (refs.fpsChip) refs.fpsChip.hidden = true;
  if (refs.modeChip) refs.modeChip.hidden = true;
  drawOverlay([]);
  if (refs.live) {
    refs.live.textContent = "";
    refs.live.className = "sign-live";
  }
  if (refs.handChip) setChip(refs.handChip, L("等待手部", "Show your hand"), "quiet");
  if (refs.statusChip) setChip(refs.statusChip, L("摄像头未启动", "Camera off"), "quiet");
  if (!silent) {
    refs.empty?.removeAttribute("hidden");
    if (refs.startBtn) {
      clear(refs.startBtn);
      refs.startBtn.hidden = false;
      refs.startBtn.appendChild(icon("camera", 18));
      refs.startBtn.appendChild(document.createTextNode(L("启动手势识别", "Start hand tracking")));
      refs.startBtn.className = "btn btn-primary sign-start";
    }
  }
  if (refs.meter) refs.meter.style.width = "0%";
  syncSignShell();
}

function beginTeach(word) {
  if (!engine) {
    const pending = startCamera();
    const controller = cameraStart;
    pending.then(() => {
      if (!controller || cameraStart !== controller || controller.signal.aborted) return;
      if (engine) beginTeach(word);
      else toast(L("请先允许摄像头，再开始教学。", "Allow the camera before teaching."), { type: "warn" });
    });
    return;
  }
  const teach = refs.teach;
  if (!teach) return;
  if (teachTimer) { clearTimeout(teachTimer); teachTimer = 0; }
  teachActive = true;
  teachRecording = false;
  refs.live && (refs.live.textContent = "");
  clear(teach);
  const count = h("div", { class: "sign-teach-count", text: "3" });
  const bar = h("i");
  const stateLine = h("p", { class: "sign-teach-state", text: L("把手放到画面中，跟着节拍保持手势。", "Place your hand in view and hold the shape on the beat.") });
  const cancel = h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: () => stopTeach() }, L("取消", "Cancel"));
  teach.hidden = false;
  teach.appendChild(
    h("div", { class: "sign-teach-card" },
      h("span", { class: "chip chip-brand" }, icon("sparkles", 13), L("录制个人手势", "Recording a personal sign")),
      h("h3", { text: wordText(word) }),
      h("p", { class: "sign-teach-hint", text: isEn() ? word.hintEn : word.hintZh }),
      count,
      h("div", { class: "sign-teach-meter" }, bar),
      stateLine,
      cancel
    )
  );
  let n = 3;
  const tick = () => {
    if (teach.hidden) return;
    if (n > 0) {
      count.textContent = String(n);
      n -= 1;
      teachTimer = setTimeout(tick, 700);
      return;
    }
    count.textContent = L("保持", "Hold");
    bar.style.width = "0%";
    teachRecording = true;
    recognizer?.cancelEnrollment("restart");
    const job = recognizer.startEnrollment({
      wordId: word.id,
      duration: 2700,
      onProgress: ({ progress, hand }) => {
        bar.style.width = `${Math.round(progress * 100)}%`;
        stateLine.textContent = hand
          ? L("保持这个手势，直到进度走完。", "Keep the shape until the bar is full.")
          : L("看不到手：把手抬到画面中。", "No hand detected: raise it into the frame.");
      },
    });
    job.then((result) => {
      teachActive = false;
      teachRecording = false;
      const signs = loadSigns();
      signs[word.id] = {
        wordId: word.id,
        templates: result.templates.map((t) => t.map((v) => Array.from(v))),
        threshold: result.threshold,
        updatedAt: Date.now(),
      };
      saveSigns(signs);
      recognizer.setTemplates(templatesMap(signs));
      refreshWords();
      count.textContent = L("好了", "Done");
      stateLine.textContent = L("已经记住这个手势。做出它，稍等片刻就会加入句子。", "Sign saved. Make it and it will join the sentence after a short hold.");
      bar.style.width = "100%";
      toast(L(`已学会「${word.zh}」。`, `Learned “${word.en}”.`), { type: "ok" });
      teachTimer = setTimeout(() => { teach.hidden = true; }, 1400);
    }).catch((err) => {
      teachActive = false;
      teachRecording = false;
      if (err?.message === "no-hand") {
        count.textContent = "—";
        stateLine.textContent = L("没有采集到手部。请把手抬到画面中央，再点重录。", "No hand frames were captured. Raise your hand and try again.");
        toast(L("没有采集到手部，请重试。", "No hand was captured; try again."), { type: "warn" });
      }
      if (err?.message !== "restart" && err?.message !== "stopped") {
        teachTimer = setTimeout(() => { teach.hidden = true; }, 1600);
      }
    });
  };
  tick();
}

function stopTeach() {
  if (teachTimer) { clearTimeout(teachTimer); teachTimer = 0; }
  teachActive = false;
  teachRecording = false;
  try { recognizer?.cancelEnrollment("cancelled"); } catch { /* ignore */ }
  if (refs.teach) refs.teach.hidden = true;
}

export function mount(root) {
  mounted = true;
  refs = {};
  signStateLine = h("p", { class: "state-line", dataset: { tone: "idle" } }, icon("info", 16), h("span"));
  const stageParts = buildStage();
  const stage = h("section", { class: "sign-stage-card", "aria-label": L("手势识别画面", "Hand tracking view") },
    h("div", { class: "sign-stage", ref: (el) => { refs.stage = el; } },
      stageParts.video,
      stageParts.canvas,
      h("div", { class: "sign-stage-top" },
        h("span", { class: "chip chip-brand" }, icon("cpu", 13), L("本机推理", "On-device")),
        stageParts.modeChip,
        stageParts.statusChip,
        h("span", { class: "sign-stage-spacer" }),
        stageParts.handChip,
        stageParts.fpsChip,
        stageParts.stopBtn
      ),
      stageParts.empty,
      stageParts.teach,
      h("div", { class: "sign-stage-bottom" },
        stageParts.live,
        h("div", { class: "sign-meter", "aria-hidden": "true" }, stageParts.meter)
      )
    ),
    h("div", { class: "sign-stage-foot" },
      h("span", { text: L("没有录像、没有上传。模型在页面内本地运行。", "No recording, no upload. The model runs locally in this page.") }),
      h("span", { class: "chip chip-quiet" }, icon("lock", 12), L("仅本机", "Local only"))
    )
  );

  const quickPanel = h("div", {
    class: "sign-panel-body", dataset: { panel: "quick" }, id: "sign-panel-quick",
    role: "tabpanel", "aria-labelledby": "sign-mode-quick", tabindex: "0",
  },
    h("p", { class: "sign-panel-note" },
      L("点击下方卡片会直接朗读；用摄像头做出并保持手势约 0.4 秒，才会加入句子。",
        "Tap a card to speak now; hold a camera gesture for about 0.4 s to add it to the sentence.")),
    buildQuickPanel()
  );
  const personalPanel = h("div", {
    class: "sign-panel-body", dataset: { panel: "personal" }, id: "sign-panel-personal", hidden: true,
    role: "tabpanel", "aria-labelledby": "sign-mode-personal", tabindex: "-1",
  },
    h("p", { class: "sign-panel-note" },
      L("个人手势由你亲自录制，适合你习惯的表达。它只在这台浏览器里生效。",
        "Personal signs are recorded by you and stay in this browser only.")),
    buildPersonalPanel()
  );

  const setMode = (mode) => {
    const next = mode === "personal" ? "personal" : "quick";
    store.set(MODE_KEY, next);
    recognizer?.setMode(next);
    quickPanel.hidden = next !== "quick";
    personalPanel.hidden = next !== "personal";
    quickPanel.tabIndex = next === "quick" ? 0 : -1;
    personalPanel.tabIndex = next === "personal" ? 0 : -1;
    for (const btn of modeButtons.children) {
      const selected = btn.dataset.mode === next;
      btn.setAttribute("aria-selected", selected ? "true" : "false");
      btn.tabIndex = selected ? 0 : -1;
    }
    setChip(refs.modeChip, next === "personal" ? L("个人手势", "Personal sign") : L("快捷手势", "Quick gesture"));
    if (next === "personal" && !Object.keys(loadSigns()).length) {
      toast(L("先点「教我」录一个手势，再切到个人手势。", "Teach a sign first, then switch to personal signs."), { type: "info", duration: 4200 });
    }
    previewState({ mode: next, gestureId: null, wordId: null, progress: 0, armed: true });
  };

  const modeButtons = h("div", { class: "sign-mode", role: "tablist", "aria-label": L("识别模式", "Recognition mode") },
    h("button", {
      type: "button", role: "tab", id: "sign-mode-quick", dataset: { mode: "quick" },
      "aria-controls": "sign-panel-quick", "aria-selected": "true", tabindex: "0",
      onclick: () => setMode("quick"),
      onkeydown: (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const mode = event.key === "Home" ? "quick" : event.key === "End" ? "personal" : "personal";
        setMode(mode);
        modeButtons.querySelector(`[data-mode="${mode}"]`).focus();
      },
    }, icon("hand", 16), L("快捷手势", "Quick")),
    h("button", {
      type: "button", role: "tab", id: "sign-mode-personal", dataset: { mode: "personal" },
      "aria-controls": "sign-panel-personal", "aria-selected": "false", tabindex: "-1",
      onclick: () => setMode("personal"),
      onkeydown: (event) => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault();
        const mode = event.key === "Home" ? "quick" : event.key === "End" ? "personal" : "quick";
        setMode(mode);
        modeButtons.querySelector(`[data-mode="${mode}"]`).focus();
      },
    }, icon("star", 16), L("个人手势", "Personal"))
  );

  const side = h("aside", { class: "sign-side" },
    h("div", { class: "sign-side-card" },
      modeButtons,
      quickPanel,
      personalPanel
    ),
    h("div", { class: "sign-side-note" },
      icon("info", 16),
      h("p", {}, L(
        "手语不是逐字翻译。这里提供的是通用手势 + 你的个人词表，用于把高频需求变成一句话；复杂表达仍需要文字或人工翻译。",
        "Sign is not word-for-word translation. This offers universal shapes plus your own vocabulary for high-frequency needs; complex expression still needs text or a human interpreter."
      ))
    ),
    h("div", { class: "sign-side-note" },
      icon("phone", 16),
      h("p", {}, L(
        "手机浏览器也能打开这一页：识别、朗读和短语板都可用。手机不能直接点击其他手机 App，那需要原生无障碍服务；把句子输入电脑需要在本机运行桥接。",
        "This page also works on a phone browser: recognition, speech and the phrase board all run there. A phone cannot click other phone apps without a native accessibility service; typing into a computer needs the local bridge."
      ))
    )
  );

  root.appendChild(
    h("div", { class: "wrap page sign-page" },
      h("header", { class: "page-head sign-head" },
        h("div", { class: "page-head-main" },
          h("div", { class: "crumbs" }, h("a", { href: "#/", text: L("首页", "Home") }), h("span", { text: "/" }), h("span", { text: L("手语与手势", "Sign & gestures") })),
          h("span", { class: "eyebrow" }, icon("hand", 14), L("手语 · 手势", "Sign · gesture")),
          h("h1", {}, L("把手势，", "Turn a gesture "), h("em", { text: L("变成一句话。", "into a sentence.") })),
          h("p", { class: "lede", text: L(
            "面向手部活动受限、说话费力的人：用通用手势快速表达，或教它你自己的手语词。识别在本机完成，一句话可以直接朗读，也可以输入到电脑里的其他软件。",
            "For people with limited hand mobility or fatiguing speech: use universal shapes, or teach your own signs. Recognition runs on-device; a sentence can be spoken aloud or typed into another desktop app."
          ) })
        ),
        h("div", { class: "page-actions" },
          h("a", { class: "btn btn-ghost", href: "#/workspace" }, icon("mic", 16), L("用短语沟通", "Phrase board")),
          h("a", { class: "btn btn-ghost", href: "#/help" }, icon("info", 16), L("能力边界", "Limits"))
        )
      ),
      signStateLine,
      h("div", { class: "sign-layout" }, stage, side),
      buildSentence(),
      h("div", { class: "sign-footnote" },
        h("span", { class: "dot" }),
        h("p", { text: L(
          "首次使用请在有陪同的情况下测试；若摄像头像素较低或光线不足，识别会明显变慢。个人手势只保存在 oh.v2 命名空间，可在浏览器设置中清除。",
          "Test with a companion first. Low light or low-resolution cameras slow recognition noticeably. Personal signs live in the oh.v2 namespace and can be cleared in browser settings."
        ) })
      )
    )
  );

  const disposeActions = registerActions([
    { id: "sign.start-camera", zh: "启动手势识别", en: "Start hand tracking", aliases: ["camera", "摄像头"], isEnabled: () => !engine && !cameraStart, reason: () => engine ? L("已在识别", "Already tracking") : L("正在启动", "Starting"), run: () => startCamera() },
    { id: "sign.stop-camera", zh: "关闭摄像头", en: "Stop camera", isEnabled: () => !!engine || !!cameraStart, reason: () => L("摄像头未启动", "Camera is off"), run: () => stopCamera() },
    { id: "sign.speak", zh: "朗读句子", en: "Speak sentence", aliases: ["speak", "朗读"], isEnabled: () => (refs.tokens?._list || []).length > 0, reason: () => L("句子为空", "Sentence is empty"), run: () => speakSentence() },
    { id: "sign.clear", zh: "清空句子", en: "Clear sentence", isEnabled: () => (refs.tokens?._list || []).length > 0, reason: () => L("句子为空", "Sentence is empty"), run: () => clearTokens() },
  ]);
  refs.tokens._list = [];
  renderTokens();
  setMode(store.get(MODE_KEY, "quick") === "personal" ? "personal" : "quick");
  syncSignShell();

  stageObserver = new ResizeObserver(() => {
    if (engine) drawOverlay(engine.lastHands || []);
  });
  if (refs.stage) stageObserver.observe(refs.stage);

  const keyHandler = (event) => {
    if (event.key === "Escape") stopTeach();
  };
  document.addEventListener("keydown", keyHandler);
  cleanupFns.push(() => document.removeEventListener("keydown", keyHandler));
  const onPageHide = () => {
    stopCamera();
    const operation = typingOperation;
    if (operation?.armed) {
      void panicTyping();
    } else {
      void cancelTyping();
    }
  };
  const onVisibility = () => {
    if (document.hidden && cameraBoot) stopCamera();
  };
  window.addEventListener("pagehide", onPageHide);
  document.addEventListener("visibilitychange", onVisibility);
  cleanupFns.push(() => window.removeEventListener("pagehide", onPageHide));
  cleanupFns.push(() => document.removeEventListener("visibilitychange", onVisibility));

  return () => {
    mounted = false;
    void cancelTyping();
    for (const fn of cleanupFns) {
      try { fn(); } catch { /* ignore */ }
    }
    cleanupFns = [];
    disposeActions();
    stopCamera({ silent: true });
    speechOperation += 1;
    stopSpeak();
    if (stageObserver) { stageObserver.disconnect(); stageObserver = null; }
    recognizer = null;
    signStateLine = null;
    refs = {};
  };
}
