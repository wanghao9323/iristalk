/* Phrase board: built for one or two switches, a keyboard, or a mouse.
   Camera and microphone are not used on this page. */

import { h, clear, icon, toast, confirmDialog, copyText } from "../lib/dom.js";
import { L } from "../lib/i18n.js";
import { CATEGORIES, PHRASES, phrasesFor, searchPhrases } from "../data/phrases.js";
import { candidatesFor } from "../data/pinyin.js";
import { store, getFavorites, toggleFavorite, getSettings, getCalibration } from "../lib/store.js";
import { emptyUsage, recordUse, rankPhrases, resetUsage } from "../lib/usage.js";
import { speak, stopSpeak, getTtsStatus, onTtsChange, isSpeechSupported } from "../lib/tts.js";
import { describeState } from "../lib/statusText.js";
import { updateSpine } from "../lib/spine.js";
import { registerActions } from "../lib/actions.js";

const MAX = 120;
const state = {
  category: "life",
  query: "",
  favoritesOnly: false,
  showAll: false,
  tokens: [],
  mode: "py",
  buffer: "",
  message: "",
  tone: "",
};
let refs = {};
let usage = store.get("usage.phrases", emptyUsage());
let mounted = false;
let speechOperation = 0;
let sentenceRevision = 0;

function renderCommonRow() {
  if (refs.commonRow) { refs.commonRow.remove(); refs.commonRow = null; }
  const ranked = rankPhrases(PHRASES, usage, { favorites: getFavorites() });
  if (!ranked.length || !refs.statusBar) return;
  const section = h("section", { class: "common-row card" });
  section.appendChild(h("div", { class: "card-head" },
    h("span", { class: "plate-index", text: "★" }),
    h("h2", { text: L("常用", "Frequent") }),
    h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: () => { usage = resetUsage(); store.set("usage.phrases", usage); renderCommonRow(); } }, L("恢复默认顺序", "Reset order"))
  ));
  const grid = h("div", { class: "phrase-grid" });
  ranked.forEach((p, i) => grid.appendChild(phraseCell(p, i)));
  section.appendChild(grid);
  section.addEventListener("click", (e) => {
    const btn = e.target.closest(".phrase-btn");
    if (btn) { const p = PHRASES.find((x) => x.id === btn.dataset.id); if (p) addPhrase(p); return; }
    const star = e.target.closest(".phrase-star");
    if (star) { toggleFavorite(star.dataset.star); renderCommonRow(); renderBoard(); }
  });
  refs.commonRow = section;
  refs.statusBar.after(section);
}

function textOf(p) {
  return document.documentElement.lang === "en" ? p.en : p.zh;
}

function otherTextOf(p) {
  return document.documentElement.lang === "en" ? p.zh : p.en;
}

function sentenceText() {
  return state.tokens.map((t) => t.text).join("");
}

function sentenceLength() {
  return state.tokens.reduce((n, t) => n + t.text.length, 0);
}

function hasCritical() {
  return state.tokens.some((t) => t.critical);
}

function setMessage(text, tone = "") {
  state.message = text;
  state.tone = tone;
  if (refs.msg) {
    refs.msg.textContent = text;
    refs.msg.className = "hint";
    refs.msg.style.color = tone === "warn" ? "var(--amber)" : tone === "danger" ? "var(--danger)" : "";
  }
}

function invalidateSentenceSpeech() {
  sentenceRevision += 1;
  speechOperation += 1;
  stopSpeak();
  setMessage("", "");
}

function addText(text, meta = {}) {
  const clean = String(text || "");
  if (!clean) return false;
  const room = MAX - sentenceLength();
  if (room <= 0) {
    toast(L(`已达到 ${MAX} 字上限。`, `Reached the ${MAX} character limit.`), { type: "warn" });
    return false;
  }
  const clipped = clean.slice(0, room);
  const last = state.tokens[state.tokens.length - 1];
  if (meta.kind === "typed" && last && last.kind === "typed" && !meta.forceNew) {
    last.text += clipped;
  } else {
    state.tokens.push({ text: clipped, kind: meta.kind || "typed", critical: !!meta.critical, id: meta.id || "" });
  }
  invalidateSentenceSpeech();
  renderSentence();
  return true;
}

function removeToken(index) {
  state.tokens.splice(index, 1);
  invalidateSentenceSpeech();
  renderSentence();
}

function addPhrase(p) {
  if (state.tokens.some((t) => t.id === p.id)) {
    toast(L("这句已经在句子里了。", "That phrase is already in the sentence."), { type: "info" });
    return;
  }
  const critical = CATEGORIES.find((c) => c.id === p.cat)?.critical === true;
  const append = () => {
    if (addText(textOf(p), { kind: "phrase", critical, id: p.id })) {
      usage = recordUse(usage, p.id);
      store.set("usage.phrases", usage);
      renderCommonRow();
      setMessage(L("已加入句子。", "Added to the sentence."), "");
    }
  };
  if (!critical) {
    append();
    return;
  }
  confirmDialog({
    title: L("这是紧急短语", "This is an emergency phrase"),
    message: L(
      "它会在朗读前再次确认。请只在真实需要时使用；紧急情况请直接呼叫当地急救服务。",
      "It will be confirmed again before speaking. Use it only for a real emergency; call local emergency services directly when needed."
    ),
    confirmLabel: L("加入句子", "Add to sentence"),
    cancelLabel: L("取消", "Cancel"),
    tone: "danger",
  }).then((ok) => { if (ok) append(); });
}

function visiblePhrases() {
  let list;
  if (state.query) list = searchPhrases(state.query, document.documentElement.lang === "en" ? "en" : "zh");
  else if (state.category === "favorites") list = PHRASES.filter((p) => getFavorites().includes(p.id));
  else list = phrasesFor(state.category);
  if (state.favoritesOnly && state.category !== "favorites") {
    const favorites = getFavorites();
    list = list.filter((p) => favorites.includes(p.id));
  }
  return list;
}

function renderStatusBar() {
  if (!refs.statusBar) return;
  const tts = getTtsStatus();
  clear(refs.statusBar);
  refs.statusBar.appendChild(h("span", { class: "status-label" }, h("span", { class: "dot ok" }), L("本机模式", "Local mode")));
  refs.statusBar.appendChild(h("span", { class: "chip chip-quiet" }, icon("camera", 13), L("摄像头未启用", "Camera off")));
  refs.statusBar.appendChild(
    h("span", { class: `chip ${tts.supported ? "chip-ok" : "chip-warn"}`.trim() },
      icon("volume2", 13),
      tts.supported
        ? L(`本机语音 · ${tts.zhVoices.length} 个中文音色`, `Local speech · ${tts.zhVoices.length} Chinese voices`)
        : L("浏览器不支持语音", "Speech unavailable")
    )
  );
  refs.statusBar.appendChild(h("span", { class: "chip chip-quiet" }, icon("star", 13), L(`收藏 ${getFavorites().length}`, `${getFavorites().length} favourites`)));
  refs.statusBar.appendChild(h("span", { class: "status-spacer" }));
  refs.statusBar.appendChild(
    h("a", { class: "btn btn-sm btn-ghost", href: "#/desktop" }, L("需要桌面光标？", "Need the desktop cursor?"), icon("arrowRight", 15))
  );
}

function phraseCell(p, index) {
  const favorites = getFavorites();
  const isFav = favorites.includes(p.id);
  const critical = p.cat === "emergency";
  return h(
    "div",
    { class: "phrase-cell" },
    h(
      "button",
      {
        type: "button",
        class: `phrase-btn reticle ${critical ? "is-emergency" : ""}`.trim(),
        "data-id": p.id,
        "aria-label": `${textOf(p)}${critical ? L("，紧急短语，会二次确认", ", emergency phrase, double confirmation") : ""}`,
      },
      h("span", { class: "phrase-index", text: String(index + 1).padStart(2, "0") }),
      h("span", { class: "phrase-label", text: textOf(p) }),
      h("span", { class: "phrase-text", text: otherTextOf(p) })
    ),
    h(
      "button",
      {
        type: "button",
        class: "phrase-star",
        "data-star": p.id,
        "aria-pressed": isFav ? "true" : "false",
        "aria-label": isFav ? L("取消收藏", "Remove from favourites") : L("收藏", "Add to favourites"),
        title: L("收藏", "Favourite"),
      },
      icon("star", 17)
    )
  );
}

function renderBoard() {
  if (!refs.grid) return;
  const all = visiblePhrases();
  const expanded = state.showAll || !!state.query;
  const list = expanded ? all : all.slice(0, 8);
  clear(refs.grid);
  if (!list.length) {
    refs.grid.className = "";
    refs.grid.appendChild(
      h("div", { class: "empty-state", style: { gridColumn: "1 / -1" } },
        icon("search", 30),
        h("p", { text: state.query ? L("没有找到匹配的短语。换个词，或清空搜索。", "No matching phrases. Try another word or clear the search.") : L("这个分类还没有收藏。点短语右侧的星标即可收藏。", "No favourites here yet. Use the star beside a phrase.") })
      )
    );
  } else {
    refs.grid.className = "phrase-grid";
    list.forEach((p, i) => refs.grid.appendChild(phraseCell(p, i)));
  }
  const cat = CATEGORIES.find((c) => c.id === state.category);
  refs.meta.textContent = state.query
    ? L(`搜索“${state.query}” · ${list.length} 条结果`, `Search “${state.query}” · ${list.length} results`)
    : state.category === "favorites"
      ? L(`收藏 · ${list.length} 条`, `Favourites · ${list.length}`)
      : L(`${cat?.zh || ""} · ${list.length} 条`, `${cat?.en || ""} · ${list.length} phrases`);
  for (const tab of refs.tabs.querySelectorAll("[data-cat]")) {
    tab.setAttribute("aria-selected", tab.dataset.cat === state.category ? "true" : "false");
  }
  const favTabCount = refs.tabs.querySelector('[data-cat="favorites"] .tab-count');
  if (favTabCount) favTabCount.textContent = String(getFavorites().length);
  refs.favToggle.setAttribute("aria-pressed", state.favoritesOnly ? "true" : "false");
  refs.showAll.hidden = all.length <= 8;
  refs.showAll.textContent = state.showAll
    ? L("收起短语列表", "Collapse phrase list")
    : L(`显示全部 ${all.length} 条`, `Show all ${all.length}`);
  renderStatusBar();
}

function renderTabs() {
  clear(refs.tabs);
  CATEGORIES.forEach((c, i) => {
    refs.tabs.appendChild(
      h(
        "button",
        {
          type: "button",
          class: `category-tab ${c.critical ? "emergency" : ""}`.trim(),
          role: "tab",
          "data-cat": c.id,
          "aria-selected": state.category === c.id ? "true" : "false",
        },
        h("span", { class: "tab-num", text: String(i + 1).padStart(2, "0") }),
        h("span", { text: document.documentElement.lang === "en" ? c.en : c.zh }),
        h("span", { class: "tab-count", text: String(phrasesFor(c.id).length) })
      )
    );
  });
  refs.tabs.appendChild(
    h(
      "button",
      { type: "button", class: "category-tab", role: "tab", "data-cat": "favorites", "aria-selected": state.category === "favorites" ? "true" : "false" },
      h("span", { class: "tab-num", text: "★" }),
      h("span", { text: L("收藏", "Favourites") }),
      h("span", { class: "tab-count", text: String(getFavorites().length) })
    )
  );
}

function renderSentence() {
  if (!refs.sentence) return;
  clear(refs.sentence);
  if (!state.tokens.length) {
    refs.sentence.appendChild(
      h("p", { class: "sentence-empty", text: L("点左侧短语加入句子，或展开下方键盘自己打字。", "Pick a phrase on the left, or open the keyboard below to type.") })
    );
  } else {
    state.tokens.forEach((t, i) => {
      refs.sentence.appendChild(
        h(
          "span",
          { class: `sentence-token ${t.critical ? "is-emergency" : ""}`.trim() },
          h("span", { text: t.text }),
          h("button", {
            type: "button",
            "data-remove": String(i),
            "aria-label": L(`移除“${t.text}”`, `Remove “${t.text}”`),
            title: L("移除", "Remove"),
            text: "×",
          })
        )
      );
    });
  }
  refs.counter.textContent = `${sentenceLength()} / ${MAX}`;
  refs.speakBtn.disabled = !state.tokens.length;
  refs.undoBtn.disabled = !state.tokens.length;
  refs.copyBtn.disabled = !state.tokens.length;
  refs.clearBtn.disabled = !state.tokens.length;
  refs.warning.hidden = !hasCritical();
  if (refs.msg && state.message) {
    refs.msg.textContent = state.message;
    refs.msg.style.color = state.tone === "warn" ? "var(--amber)" : state.tone === "danger" ? "var(--danger)" : "";
  }
  renderStatusBar();
}

function doSpeak() {
  if (!state.tokens.length) return;
  const text = sentenceText();
  const revision = sentenceRevision;
  const operation = ++speechOperation;
  const isCurrent = () => mounted && operation === speechOperation && revision === sentenceRevision;
  const run = () => {
    if (!isCurrent()) return;
    const settings = getSettings();
    setMessage(L("正在用本机语音朗读…", "Speaking with the on-device voice…"), "");
    speak(text, {
      rate: settings.voiceRate,
      onStart: () => { if (isCurrent()) setMessage(L("正在朗读。", "Speaking."), ""); },
      onEnd: () => { if (isCurrent()) setMessage(L("朗读完成。", "Finished speaking."), ""); },
    }).then((ok) => {
      if (!ok && isCurrent() && isSpeechSupported()) setMessage(L("朗读未完成，请检查系统音色。", "Speech did not finish; check the system voices."), "warn");
    });
  };
  if (!hasCritical()) {
    run();
    return;
  }
  confirmDialog({
    title: L("确认朗读紧急内容", "Confirm the emergency phrase"),
    message: L(
      "即将在扬声器上朗读包含紧急求助的句子。请确认周围有人能听到，并且这确实是当前需要。",
      "The sentence contains an emergency request and will be spoken aloud. Confirm that someone can hear it and that it is genuinely needed."
    ),
    confirmLabel: L("确认朗读", "Speak it"),
    cancelLabel: L("取消", "Cancel"),
    tone: "danger",
  }).then((ok) => { if (ok && isCurrent()) run(); });
}

function buildSentenceCard() {
  const card = h("section", { class: "card sentence-card", "aria-label": L("句子与朗读", "Sentence and speech") });
  const head = h(
    "div",
    { class: "card-head" },
    h("div", {}, h("h3", { text: L("句子与朗读", "Sentence & speech") }), h("p", { text: L("依次加入短语；紧急短语会二次确认。", "Add phrases in order; emergency phrases get a second confirmation.") }))
  );
  card.appendChild(head);
  const display = h("div", { class: "sentence-display", "aria-live": "polite", "aria-atomic": "false" });
  card.appendChild(display);
  const warning = h(
    "div",
    { class: "note note-danger sentence-warning", hidden: true },
    icon("warn", 18),
    h("span", { text: L("句子中包含紧急求助短语。朗读前会再次确认。", "This sentence contains an emergency phrase. It will be confirmed again before speaking.") })
  );
  card.appendChild(warning);
  const actions = h(
    "div",
    { class: "sentence-actions" },
    h("button", { type: "button", class: "btn btn-primary", "data-role": "speak" }, icon("volume2", 18), L("朗读", "Speak")),
    h("button", { type: "button", class: "btn btn-sm", "data-role": "undo" }, icon("undo", 16), L("撤销一步", "Undo")),
    h("button", { type: "button", class: "btn btn-sm", "data-role": "copy" }, icon("copy", 16), L("复制", "Copy")),
    h("button", { type: "button", class: "btn btn-sm btn-ghost", "data-role": "clear" }, icon("trash", 16), L("清空", "Clear")),
    h("span", { class: "counter" })
  );
  card.appendChild(actions);
  const msg = h("p", { class: "hint", role: "status", "aria-live": "polite", style: { marginTop: "10px", minHeight: "1.4em" } });
  card.appendChild(msg);
  card.appendChild(
    h("p", { class: "hint", style: { marginTop: "6px" } },
      icon("keyboard", 14),
      L(" 键盘：Tab 聚焦短语，Enter 加入；Tab 到「朗读」后按 Enter 即可朗读。", " Keyboard: Tab to a phrase, Enter to add; Tab to Speak and press Enter to read it aloud.")
    )
  );

  display.addEventListener("click", (ev) => {
    const btn = ev.target.closest("[data-remove]");
    if (!btn) return;
    removeToken(Number(btn.dataset.remove));
  });
  actions.addEventListener("click", (ev) => {
    const btn = ev.target.closest("button[data-role]");
    if (!btn) return;
    const role = btn.dataset.role;
    if (role === "speak") doSpeak();
    else if (role === "undo") {
      state.tokens.pop();
      invalidateSentenceSpeech();
      setMessage(L("已撤销一步。", "Undid one step."));
      renderSentence();
    } else if (role === "clear") {
      if (!state.tokens.length) return;
      state.tokens = [];
      invalidateSentenceSpeech();
      setMessage(L("已清空。", "Cleared."));
      renderSentence();
    } else if (role === "copy") {
      copyText(sentenceText()).then(() => toast(L("句子已复制。", "Sentence copied."), { type: "ok" })).catch(() => toast(L("复制失败，请手动选择。", "Copy failed; select the text manually."), { type: "warn" }));
    }
  });
  refs.sentence = display;
  refs.speakBtn = actions.querySelector('[data-role="speak"]');
  refs.undoBtn = actions.querySelector('[data-role="undo"]');
  refs.clearBtn = actions.querySelector('[data-role="clear"]');
  refs.copyBtn = actions.querySelector('[data-role="copy"]');
  refs.counter = actions.querySelector(".counter");
  refs.warning = warning;
  refs.msg = msg;
  return card;
}

function buildTypingCard() {
  const details = h("details", { class: "fold-card" });
  details.appendChild(
    h(
      "summary",
      {},
      h("span", {}, icon("keyboard", 18), L(" 字母打字与拼音", " Letter & pinyin typing")),
      h("span", { class: "fold-hint" }, L("离线词库 · 不调用摄像头", "Offline dictionary · no camera"))
    )
  );
  const body = h("div", { class: "fold-body" });
  details.appendChild(body);

  const segmented = h("div", { class: "segmented", role: "group", "aria-label": L("输入方式", "Input method") });
  const pyBtn = h("button", { type: "button", "data-mode": "py", "aria-pressed": state.mode === "py" ? "true" : "false", text: L("拼音", "Pinyin") });
  const letterBtn = h("button", { type: "button", "data-mode": "letter", "aria-pressed": state.mode === "letter" ? "true" : "false", text: L("字母原文", "Plain letters") });
  segmented.appendChild(pyBtn);
  segmented.appendChild(letterBtn);
  const toolbar = h("div", { class: "typing-toolbar" }, segmented);
  body.appendChild(toolbar);

  const buffer = h("div", {
    class: "typing-buffer",
    tabindex: "0",
    role: "textbox",
    "aria-label": L("打字缓冲，可直接用键盘输入", "Typing buffer; you can type directly"),
  });
  const bufferHint = h("span", { class: "buffer-hint" });
  const bufferText = h("span", { class: "buffer-letter" });
  buffer.appendChild(bufferHint);
  buffer.appendChild(bufferText);
  body.appendChild(buffer);

  const candidates = h("div", { class: "candidates", role: "group", "aria-label": L("候选词", "Candidates") });
  body.appendChild(candidates);

  const keys = h("div", { class: "key-grid" });
  const mkKey = (label, ch, cls = "") =>
    h("button", { type: "button", class: `key ${cls}`.trim(), "data-ch": ch, text: label });
  for (const c of "0123456789") keys.appendChild(mkKey(c, c));
  for (const c of "abcdefghijklmnopqrstuvwxyz") keys.appendChild(mkKey(c.toUpperCase(), c));
  for (const c of ["，", "。", "？", "！", "、", ",", ".", "?", "!"]) keys.appendChild(mkKey(c, c));
  keys.appendChild(h("button", { type: "button", class: "key key-wide", "data-fn": "space", text: L("空格", "Space") }));
  keys.appendChild(h("button", { type: "button", class: "key key-wide", "data-fn": "back", text: L("退格", "Back") }));
  keys.appendChild(h("button", { type: "button", class: "key key-accent", "data-fn": "commit", text: L("加入句子", "Add to sentence") }));
  body.appendChild(keys);
  body.appendChild(
    h("p", { class: "hint", style: { marginTop: "10px" } },
      icon("info", 14),
      L(" 拼音词库很小，只覆盖高频沟通词；冷僻字请用“字母原文”或直接复制。", " The pinyin dictionary is intentionally small; use plain letters for rare words.")
    )
  );

  function renderTyping() {
    pyBtn.setAttribute("aria-pressed", state.mode === "py" ? "true" : "false");
    letterBtn.setAttribute("aria-pressed", state.mode === "letter" ? "true" : "false");
    bufferText.textContent = state.buffer;
    bufferHint.textContent = state.buffer
      ? L("点候选词加入，或点“加入句子”保留字母", "Pick a candidate, or add the letters as-is")
      : state.mode === "py"
        ? L("输入拼音，例如 nihao", "Type pinyin, e.g. nihao")
        : L("直接输入字母、数字或标点", "Type letters, digits or punctuation");
    clear(candidates);
    if (state.mode === "py" && state.buffer) {
      const list = candidatesFor(state.buffer);
      for (const word of list) {
        candidates.appendChild(h("button", { type: "button", class: "candidate", "data-word": word, text: word }));
      }
      if (!list.length) {
        candidates.appendChild(
          h("button", { type: "button", class: "candidate", "data-fn": "commit", text: L("词库无匹配，按原字母加入：", "No match — add letters: ") + state.buffer })
        );
      }
    }
  }

  function typeChar(ch) {
    if (state.mode === "py" && /^[a-z]$/i.test(ch)) {
      state.buffer += ch.toLowerCase();
      renderTyping();
      return;
    }
    addText(ch, { kind: "typed" });
  }

  function commitBuffer() {
    if (!state.buffer) {
      setMessage(L("缓冲里还没有字母。", "The buffer is empty."), "");
      return;
    }
    addText(state.buffer, { kind: "typed", forceNew: true });
    state.buffer = "";
    renderTyping();
  }

  function backspace() {
    if (state.buffer) {
      state.buffer = state.buffer.slice(0, -1);
      renderTyping();
      return;
    }
    const last = state.tokens[state.tokens.length - 1];
    if (!last) return;
    if (last.text.length > 1) {
      last.text = last.text.slice(0, -1);
    } else {
      state.tokens.pop();
    }
    invalidateSentenceSpeech();
    renderSentence();
  }

  pyBtn.addEventListener("click", () => { state.mode = "py"; renderTyping(); });
  letterBtn.addEventListener("click", () => { state.mode = "letter"; renderTyping(); });

  keys.addEventListener("click", (ev) => {
    const btn = ev.target.closest("button");
    if (!btn) return;
    if (btn.dataset.ch !== undefined) typeChar(btn.dataset.ch);
    else if (btn.dataset.fn === "space") {
      if (state.buffer) commitBuffer();
      else addText(" ", { kind: "typed" });
    } else if (btn.dataset.fn === "back") backspace();
    else if (btn.dataset.fn === "commit") commitBuffer();
  });

  candidates.addEventListener("click", (ev) => {
    const btn = ev.target.closest("button");
    if (!btn) return;
    if (btn.dataset.word) {
      addText(btn.dataset.word, { kind: "typed", forceNew: true });
      state.buffer = "";
      renderTyping();
    } else if (btn.dataset.fn === "commit") commitBuffer();
  });

  buffer.addEventListener("keydown", (ev) => {
    if (ev.key === " " || ev.key === "Spacebar") {
      ev.preventDefault();
      if (state.buffer) commitBuffer();
      else addText(" ", { kind: "typed" });
    } else if (ev.key === "Backspace") {
      ev.preventDefault();
      backspace();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      commitBuffer();
    } else if (ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (/^[a-z0-9]$/i.test(ev.key) || /[，。？！、,.?!]/.test(ev.key)) {
        ev.preventDefault();
        typeChar(ev.key);
      }
    }
  });

  renderTyping();
  return details;
}

function buildBoardCard() {
  const card = h("section", { class: "card", "aria-label": L("短语面板", "Phrase board") });
  const search = h(
    "div",
    { class: "search-field" },
    icon("search", 18),
    h("input", {
      class: "input",
      type: "search",
      placeholder: L("搜索短语，例如“水”或“help”", "Search phrases, e.g. “water” or “帮”"),
      "aria-label": L("搜索短语", "Search phrases"),
      value: state.query,
      oninput: (ev) => { state.query = ev.target.value.trim(); state.showAll = false; renderBoard(); },
    })
  );
  const favToggle = h(
    "button",
    {
      type: "button",
      class: "filter-toggle",
      "aria-pressed": state.favoritesOnly ? "true" : "false",
      onclick: () => { state.favoritesOnly = !state.favoritesOnly; state.showAll = false; renderBoard(); },
    },
    icon("star", 16),
    L("只看收藏", "Favourites only")
  );
  card.appendChild(h("div", { class: "board-toolbar" }, search, favToggle));
  const tabs = h("div", { class: "category-tabs", role: "tablist", "aria-label": L("短语分类", "Phrase categories") });
  card.appendChild(tabs);
  const meta = h("p", { class: "board-meta" });
  card.appendChild(meta);
  const showAll = h("button", { type: "button", class: "btn btn-outline btn-wide" }, L("显示全部", "Show all"));
  showAll.addEventListener("click", () => {
    state.showAll = !state.showAll;
    renderBoard();
    if (!state.showAll) showAll.focus({ preventScroll: true });
  });
  card.appendChild(showAll);
  const grid = h("div", { class: "phrase-grid" });
  card.appendChild(grid);
  card.appendChild(
    h("div", { class: "board-foot" },
      h("span", { class: "hint" }, icon("star", 14), L(" 星标收藏；“紧急求助”分类会二次确认。", " Star to favourite; the Emergency category asks twice.")),
      h("span", { class: "mono tiny", text: `${PHRASES.length} phrases` })
    )
  );

  tabs.addEventListener("click", (ev) => {
    const tab = ev.target.closest("[data-cat]");
    if (!tab) return;
    state.category = tab.dataset.cat;
    state.showAll = false;
    renderTabs();
    renderBoard();
  });
  grid.addEventListener("click", (ev) => {
    const star = ev.target.closest("[data-star]");
    if (star) {
      ev.stopPropagation();
      toggleFavorite(star.dataset.star);
      renderTabs();
      renderBoard();
      return;
    }
    const btn = ev.target.closest(".phrase-btn");
    if (!btn) return;
    const id = btn.dataset.id;
    const phrase = PHRASES.find((p) => p.id === id);
    if (phrase) addPhrase(phrase);
  });

  refs.tabs = tabs;
  refs.meta = meta;
  refs.showAll = showAll;
  refs.grid = grid;
  refs.favToggle = favToggle;
  refs.search = search.querySelector("input");
  return card;
}

function buildAside() {
  const side = h("aside", { class: "workspace-aside" });
  const statusCard = h(
    "section",
    { class: "card aside-card" },
    h("h3", { text: L("本机状态", "On this device") }),
    h(
      "ul",
      { class: "aside-status" },
      h("li", {}, h("span", { text: L("摄像头", "Camera") }), h("strong", { text: L("未启用", "Not used") })),
      h("li", {}, h("span", { text: L("语音", "Speech") }), h("strong", { text: L("系统本机音色", "System local voices") })),
      h("li", {}, h("span", { text: L("收藏", "Favourites") }), h("strong", { "data-fav-count": "", text: String(getFavorites().length) })),
      h("li", {}, h("span", { text: L("桌面校准", "Desktop calibration") }), h("strong", { text: getCalibration() ? L("已保存", "Saved") : L("尚未校准", "Not calibrated") })),
      h("li", {}, h("span", { text: L("画面上传", "Frame upload") }), h("strong", { text: L("无此路径", "None") }))
    ),
    h("a", { class: "btn btn-outline btn-wide btn-sm", href: "#/desktop" }, icon("crosshair", 16), L("去校准桌面控制", "Calibrate desktop control"))
  );
  side.appendChild(statusCard);
  side.appendChild(
    h(
      "section",
      { class: "card aside-card" },
      h("h3", { text: L("常用入口", "Shortcuts") }),
      h(
        "div",
        { class: "aside-links", style: { marginTop: "14px" } },
        h("a", { class: "aside-link", href: "#/desktop" }, h("span", { class: "aside-icon" }, icon("desktop", 18)), h("span", {}, L("桌面光标控制", "Desktop cursor"), h("span", { class: "sub", text: L("需要本机桥接", "Needs the local bridge") }))),
        h("a", { class: "aside-link", href: "#/help" }, h("span", { class: "aside-icon" }, icon("shield", 18)), h("span", {}, L("安全与急停", "Safety & stop"), h("span", { class: "sub", text: L("键盘始终可用", "Keyboard always works") }))),
        h("a", { class: "aside-link", href: "#/" }, h("span", { class: "aside-icon" }, icon("info", 18)), h("span", {}, L("产品能力边界", "Product limits"), h("span", { class: "sub", text: L("不是医疗器械", "Not a medical device") })))
      )
    )
  );
  side.appendChild(
    h(
      "section",
      { class: "card aside-card tip-card" },
      h("h4", {}, icon("warn", 16), L("照护者提示", "For carers")),
      h("ul", {},
        h("li", { text: L("先确认对方能看见并理解句子，再朗读。", "Make sure the person can see and understand the sentence before speaking.") }),
        h("li", { text: L("紧急短语只在真实需要时使用。", "Use emergency phrases only when genuinely needed.") }),
        h("li", { text: L("不要用本页代替紧急呼叫系统。", "Do not use this page instead of an emergency call system.") })
      )
    )
  );
  return side;
}

export function mount(root) {
  mounted = true;
  speechOperation += 1;
  refs = {};
  const page = h("div", { class: "wrap" });
  const head = h(
    "div",
    { class: "page-head" },
    h(
      "div",
      { class: "page-head-main" },
      h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }, h("a", { href: "#/", text: L("首页", "Home") }), h("span", { text: "/" }), h("span", { text: L("短语沟通", "Phrases") })),
      h("h1", { text: L("短语沟通", "Phrase board") }),
      h("p", { class: "lede", text: L("不需要摄像头。用鼠标、键盘、开关或视线选择短语，组成一句话，再交给本机语音读出。", "No camera required. Choose phrases with a mouse, keyboard, switch or gaze, build a sentence, and let the on-device voice speak it.") })
    ),
    h("div", { class: "page-actions" },
      h("a", { class: "btn btn-outline", href: "#/help" }, icon("info", 16), L("使用说明", "Setup guide")),
      h("a", { class: "btn btn-primary", href: "#/desktop" }, icon("crosshair", 16), L("桌面控制", "Desktop control"))
    )
  );
  page.appendChild(head);
  const stateLine = h("p", { class: "state-line", dataset: { tone: "idle" } }, icon("info", 16), h("span"));
  page.appendChild(stateLine);
  const paintState = () => {
    const d = describeState({ route: "workspace", camera: "idle" });
    stateLine.dataset.tone = d.tone;
    stateLine.querySelector("span").textContent = L(d.zh, d.en);
  };
  paintState();
  const statusBar = h("div", { class: "status-bar", role: "status", "aria-label": L("本机状态", "Local status") });
  page.appendChild(statusBar);
  refs.statusBar = statusBar;

  updateSpine({
    camera: { tone: "quiet", label: L("本页不需要", "Not needed"), value: L("无摄像头", "No camera") },
    calibration: { tone: "quiet", label: L("本页不需要", "Not needed"), value: L("短语", "Phrases") },
    dwell: { tone: "quiet", label: L("视线控制", "Gaze control"), value: L("桌面页", "Desktop page") },
    bridge: { tone: "quiet", label: L("本页不控制", "Not controlling"), value: L("只朗读", "Speak only") },
    safety: { tone: "ok", label: L("点击关闭", "Clicks off"), value: L("无桌面权限", "No desktop access") },
  });
  const disposeActions = registerActions([
    { id: "workspace.speak", zh: "朗读句子", en: "Speak sentence", aliases: ["speak", "朗读"], isEnabled: () => state.tokens.length > 0, reason: () => L("句子为空", "Sentence is empty"), run: () => doSpeak() },
    { id: "workspace.undo", zh: "撤销最后一个词", en: "Undo last word", isEnabled: () => state.tokens.length > 0, reason: () => L("句子为空", "Sentence is empty"), run: () => removeToken(state.tokens.length - 1) },
    { id: "workspace.clear", zh: "清空句子", en: "Clear sentence", isEnabled: () => state.tokens.length > 0, reason: () => L("句子为空", "Sentence is empty"), run: () => { state.tokens = []; invalidateSentenceSpeech(); renderSentence(); } },
  ]);

  const layout = h("div", { class: "workspace-layout" });
  const main = h("div", { class: "workspace-main" });
  main.appendChild(buildBoardCard());
  main.appendChild(buildSentenceCard());
  main.appendChild(buildTypingCard());
  layout.appendChild(main);
  layout.appendChild(buildAside());
  page.appendChild(layout);
  page.appendChild(
    h("div", { class: "note note-warn", style: { marginTop: "20px" } },
      icon("warn", 18),
      h("span", { text: L("本页不读取摄像头，也不控制桌面。语音由操作系统合成；如果系统没有中文音色，朗读可能退回默认音色或无声。短语内容仅供参考，不构成医疗建议。", "This page uses no camera and does not control the desktop. Speech is synthesized by the operating system; without a Chinese voice it may fall back or stay silent. Phrase content is not medical advice.") })
    )
  );
  root.appendChild(page);

  renderTabs();
  renderBoard();
  renderSentence();
  renderStatusBar();
  renderCommonRow();

  const offTts = onTtsChange(() => renderStatusBar());
  const favTick = setInterval(() => {
    const count = getFavorites().length;
    const favNode = page.querySelector("[data-fav-count]");
    if (favNode && favNode.textContent !== String(count)) {
      favNode.textContent = String(count);
      renderStatusBar();
    }
  }, 1200);

  return () => {
    mounted = false;
    speechOperation += 1;
    offTts();
    clearInterval(favTick);
    disposeActions();
    stopSpeak();
  };
}