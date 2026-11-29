/* App shell: header, routing, theme/language, page lifecycle. */

import { h, clear, icon, toast, closeModal } from "./lib/dom.js";
import { mountSpine, unmountSpine } from "./lib/spine.js";
import { registerActions, openPalette, togglePalette, closePalette } from "./lib/actions.js";
import { L, currentLang, setLang, onLangChange, applyLangToDocument } from "./lib/i18n.js";
import { getPrefs, setPref } from "./lib/store.js";
import { initTts, stopSpeak } from "./lib/tts.js";
import * as homePage from "./pages/home.js";
import * as demoPage from "./pages/demo.js";
import * as workspacePage from "./pages/workspace.js";
import * as signPage from "./pages/sign.js";
import * as desktopPage from "./pages/desktop.js";
import * as browserPage from "./pages/browser.js";
import * as helpPage from "./pages/help.js";

const routes = {
  home: {
    mod: homePage,
    title: () => L("瞳语 IrisTalk · 注视即语言", "IrisTalk · gaze into words"),
  },
  demo: {
    mod: demoPage,
    title: () => L("60 秒体验 · 瞳语 IrisTalk", "60-second demo · IrisTalk"),
  },
  workspace: {
    mod: workspacePage,
    title: () => L("短语沟通 · 瞳语 IrisTalk", "Phrase board · IrisTalk"),
  },
  sign: {
    mod: signPage,
    title: () => L("手语与手势 · 瞳语 IrisTalk", "Sign & gestures · IrisTalk"),
  },
  desktop: {
    mod: desktopPage,
    title: () => L("桌面控制 · 瞳语 IrisTalk", "Desktop control · IrisTalk"),
  },
  browser: {
    mod: browserPage,
    title: () => L("控制浏览器与网页 · 瞳语 IrisTalk", "Control browsers & pages · IrisTalk"),
  },
  help: {
    mod: helpPage,
    title: () => L("使用与安全 · 瞳语 IrisTalk", "Setup & safety · IrisTalk"),
  },
};

const NAV = [
  { key: "home", hash: "#/", zh: "首页", en: "Home" },
  { key: "demo", hash: "#/demo", zh: "体验", en: "Demo" },
  { key: "communicate", hash: "#/workspace", zh: "沟通", en: "Communicate" },
  { key: "desktop", hash: "#/desktop", zh: "控制", en: "Control" },
  { key: "help", hash: "#/help", zh: "安全", en: "Safety" },
];

const header = document.getElementById("site-header");
const main = document.getElementById("main");
const footer = document.getElementById("site-footer");
let cleanup = null;
let currentRoute = "home";
let revealObserver = null;
let menuOpen = false;

/* One alias table drives both routing and the unknown-link toast, so a valid
   alias can never render its page yet still claim the link was unknown. */
const ROUTE_ALIASES = new Map([
  ["", "home"], ["index", "home"],
  ["demo", "demo"], ["try", "demo"], ["experience", "demo"],
  ["phrases", "workspace"], ["workspace", "workspace"],
  ["sign", "sign"], ["signs", "sign"], ["gesture", "sign"], ["hands", "sign"],
  ["desktop", "desktop"], ["gaze", "desktop"], ["control", "desktop"],
  ["browser", "browser"], ["browse", "browser"], ["web", "browser"],
  ["help", "help"], ["setup", "help"], ["safety", "help"],
]);

function routeSegment() {
  return (location.hash || "").replace(/^#\/?/, "").replace(/[?#].*$/, "").split("/")[0].toLowerCase();
}

function parseRoute() {
  return ROUTE_ALIASES.get(routeSegment()) || "home";
}

function applyTheme(theme, { persist = false } = {}) {
  const next = theme === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = next;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", next === "dark" ? "#0A1012" : "#EFEBE2");
  if (persist) setPref("theme", next);
}

function effectiveTheme() {
  const pref = getPrefs().theme;
  if (pref === "dark" || pref === "light") return pref;
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

function buildHeader() {
  const lang = currentLang();
  clear(header);
  const nav = h(
    "nav",
    { class: "nav", id: "site-nav", "aria-label": L("主导航", "Main navigation") },
    ...NAV.map((item) =>
      h(
        "a",
        {
          href: item.hash,
          "aria-current": currentRoute === item.key || (item.key === "communicate" && ["workspace", "sign"].includes(currentRoute)) || (item.key === "desktop" && ["desktop", "browser"].includes(currentRoute)) ? "page" : null,
          onclick: () => { menuOpen = false; },
        },
        lang === "zh" ? item.zh : item.en
      )
    )
  );

  const themeBtn = h(
    "button",
    {
      class: "icon-btn",
      type: "button",
      "aria-label": L("切换深浅色主题", "Toggle light and dark theme"),
      title: L("切换主题", "Toggle theme"),
      onclick: () => {
        applyTheme(effectiveTheme() === "dark" ? "light" : "dark", { persist: true });
        buildHeader();
      },
    },
    icon(effectiveTheme() === "dark" ? "sun" : "moon", 18)
  );

  const langBtn = h(
    "div",
    {
      class: "lang-toggle",
      role: "group",
      "aria-label": L("界面语言，一键切换", "Interface language, one-click switch"),
    },
    ...[
      { code: "zh", label: "中", title: L("切换到中文", "Switch to Chinese") },
      { code: "en", label: "EN", title: L("Switch to English", "切换到英文") },
    ].map((opt) =>
      h("button", {
        type: "button",
        class: lang === opt.code ? "is-active" : null,
        "aria-pressed": lang === opt.code ? "true" : "false",
        title: opt.title,
        onclick: () => { if (currentLang() !== opt.code) setLang(opt.code); },
        text: opt.label,
      })
    )
  );

  const menuBtn = h(
    "button",
    {
      class: "icon-btn menu-toggle",
      type: "button",
      "aria-label": L("打开菜单", "Open menu"),
      "aria-expanded": menuOpen ? "true" : "false",
      onclick: () => {
        menuOpen = !menuOpen;
        nav.classList.toggle("is-open", menuOpen);
        menuBtn.setAttribute("aria-expanded", menuOpen ? "true" : "false");
      },
    },
    icon("menu", 18)
  );

  header.appendChild(
    h(
      "div",
      { class: "wrap header-inner" },
      h(
        "a",
        { class: "brand", href: "#/", "aria-label": L("瞳语 IrisTalk 首页", "IrisTalk home") },
        h("img", { class: "brand-mark", src: "./assets/mark.svg", alt: "", width: "38", height: "38" }),
        h("span", { class: "brand-word" }, h("strong", { text: L("瞳语 IrisTalk", "IrisTalk 瞳语") }), h("span", { text: L("注视即语言", "Gaze into words") }))
      ),
      nav,
      h("div", { class: "header-actions" },
        h("button", {
          class: "icon-btn palette-btn",
          type: "button",
          "aria-label": L("动作面板 (Ctrl+K)", "Action palette (Ctrl+K)"),
          title: L("动作", "Actions"),
          onclick: () => openPalette(),
        }, icon("command", 18)),
        themeBtn, langBtn, menuBtn)
    )
  );
  nav.classList.toggle("is-open", menuOpen);
}

function buildFooter() {
  clear(footer);
  footer.appendChild(
    h(
      "div",
      { class: "wrap" },
      h(
        "div",
        { class: "footer-top" },
        h(
          "div",
          { class: "footer-brand" },
          h(
            "a",
            { class: "brand", href: "#/" },
            h("img", { class: "brand-mark", src: "./assets/mark.svg", alt: "", width: "38", height: "38" }),
            h("span", { class: "brand-word" }, h("strong", { text: L("瞳语 IrisTalk", "IrisTalk 瞳语") }), h("span", { text: L("注视即语言", "Gaze into words") }))
          ),
          h("p", {
            text: L(
              "用普通摄像头做本机的视线与头部输入，配短语沟通和本机语音。画面不上传，不收集账号，不提供云端识别。",
              "Local gaze and head input from an ordinary webcam, with phrase communication and on-device speech. No frames uploaded, no accounts, no cloud recognition."
            ),
          }),
          h("div", { class: "row", style: { marginTop: "16px" } },
            h("span", { class: "footer-badge" }, icon("lock", 14), L("仅本机处理", "Local only")),
            h("span", { class: "footer-badge" }, icon("cloudOff", 14), L("零外部请求", "No external calls"))
          )
        ),
        h(
          "div",
          { class: "footer-col" },
          h("h4", { text: L("产品", "Product") }),
          h("a", { href: "#/workspace", text: L("短语沟通", "Phrase board") }),
          h("a", { href: "#/sign", text: L("手语与手势", "Sign & gestures") }),
          h("a", { href: "#/desktop", text: L("桌面控制", "Desktop control") }),
          h("a", { href: "#/help", text: L("使用与安全", "Setup & safety") })
        ),
        h(
          "div",
          { class: "footer-col" },
          h("h4", { text: L("安全", "Safety") }),
          h("a", { href: "#/help", text: L("急停与看门狗", "Stop & watchdog") }),
          h("a", { href: "#/help", text: L("隐私说明", "Privacy") }),
          h("a", { href: "#/desktop", text: L("下载本地桥接", "Download local bridge") })
        ),
        h(
          "div",
          { class: "footer-col" },
          h("h4", { text: L("关于", "About") }),
          h("a", { href: "#/", text: L("设计原则", "Design principles") }),
          h("a", { href: "#/help", text: L("能力边界", "Limitations") }),
          h("a", { href: "./download/iristalk-bridge.zip", text: L("桥接源码包", "Bridge source zip"), download: "iristalk-bridge.zip" })
        )
      ),
      h(
        "div",
        { class: "footer-bottom" },
        h("p", {
          text: L(
            "瞳语 IrisTalk 不是医疗器械，不用于诊断、治疗或紧急救援；紧急情况请直接联系当地急救服务。视线精度受摄像头、光线、眼镜与个体差异影响，首次使用请在有陪同的情况下校准。",
            "IrisTalk is not a medical device and is not for diagnosis, treatment or emergency response. In an emergency, contact local emergency services. Gaze accuracy depends on camera, light, glasses and individual differences; calibrate with a companion present the first time."
          ),
        }),
        h("span", { class: "footer-badge" }, "v2.0 · 2026")
      )
    )
  );
}

function ensureObserver() {
  if (revealObserver) revealObserver.disconnect();
  revealObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add("is-in");
        revealObserver.unobserve(entry.target);
      }
    },
    { rootMargin: "0px 0px -8% 0px", threshold: 0.08 }
  );
  for (const el of main.querySelectorAll(".reveal")) revealObserver.observe(el);
}

function teardown() {
  if (cleanup) {
    try { cleanup(); } catch (err) { console.error("page cleanup failed", err); }
    cleanup = null;
  }
  closeModal();
  closePalette();
  stopSpeak();
  if (revealObserver) { revealObserver.disconnect(); revealObserver = null; }
  for (const node of document.querySelectorAll(".control-hud, .gaze-ghost, .calib-layer, .precision-layer, .demo-stage")) node.remove();
  document.body.style.overflow = "";
}

function renderRoute({ focus = true } = {}) {
  teardown();
  currentRoute = parseRoute();
  document.body.dataset.route = currentRoute;
  document.body.classList.toggle("tool-route", currentRoute !== "home");
  unmountSpine();
  buildHeader();
  const route = routes[currentRoute] || routes.home;
  document.title = route.title();
  clear(main);
  main.className = "";
  const page = h("div", { class: currentRoute === "home" ? "page-shell" : "page-shell has-spine" });
  const live = h("p", { class: "sr-only", role: "status", "aria-live": "polite", text: document.title });
  page.appendChild(live);
  if (currentRoute !== "home") page.appendChild(mountSpine());
  if (["workspace", "sign"].includes(currentRoute)) {
    page.appendChild(h("nav", { class: "subnav", "aria-label": L("沟通方式", "Communication mode") },
      h("a", { href: "#/workspace", "aria-current": currentRoute === "workspace" ? "page" : null, text: L("短语", "Phrases") }),
      h("a", { href: "#/sign", "aria-current": currentRoute === "sign" ? "page" : null, text: L("手语", "Sign") })
    ));
  }
  const content = h("div", { class: "page-content" });
  page.appendChild(content);
  main.appendChild(page);
  try {
    cleanup = route.mod.mount(content, {
      route: currentRoute,
      navigate(hash) { location.hash = hash; },
    }) || null;
  } catch (err) {
    console.error(err);
    content.appendChild(
      h("div", { class: "wrap section-sm" },
        h("div", { class: "card" },
          h("h2", { text: L("页面加载失败", "This page failed to load") }),
          h("p", { class: "muted", text: String(err?.message || err) })
        )
      )
    );
  }
  if (focus) {
    window.scrollTo({ top: 0, behavior: "auto" });
    try { main.focus({ preventScroll: true }); } catch { /* ignore */ }
  }
  requestAnimationFrame(ensureObserver);
  buildDock();
}

function buildDock() {
  const lang = currentLang();
  let dock = document.querySelector(".mobile-dock");
  if (!dock) {
    dock = h("nav", { class: "mobile-dock", "aria-label": L("移动导航", "Mobile navigation") });
    document.body.appendChild(dock);
  }
  clear(dock);
  for (const item of NAV) {
    const active = currentRoute === item.key || (item.key === "communicate" && ["workspace", "sign"].includes(currentRoute)) || (item.key === "desktop" && ["desktop", "browser"].includes(currentRoute));
    dock.appendChild(h("a", { href: item.hash, "aria-current": active ? "page" : null, text: lang === "zh" ? item.zh : item.en }));
  }
}

window.addEventListener("hashchange", () => renderRoute());
window.addEventListener("click", (event) => {
  const link = event.target.closest?.('a[href^="#"]');
  if (!link || event.defaultPrevented) return;
  const href = link.getAttribute("href");
  if (!href || href.startsWith("#/") || href === "#") return;
  const id = decodeURIComponent(href.slice(1));
  const target = id ? document.getElementById(id) : null;
  if (!target) return;
  event.preventDefault();
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ block: "start", behavior: reduce ? "auto" : "smooth" });
  if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
  target.focus({ preventScroll: true });
});
onLangChange(() => {
  applyLangToDocument();
  renderRoute({ focus: false });
});
window.addEventListener("scroll", () => {
  header.classList.toggle("is-stuck", window.scrollY > 6);
}, { passive: true });
window.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  if (menuOpen) {
    menuOpen = false;
    buildHeader();
  }
});
window.addEventListener("keydown", (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    togglePalette();
  }
});
window.addEventListener("storage", (event) => {
  if (event.key === "oh.v2.prefs" && event.newValue) {
    try {
      const prefs = JSON.parse(event.newValue);
      if (prefs.theme === "dark" || prefs.theme === "light") applyTheme(prefs.theme);
      const nextLang = prefs.lang === "en" ? "en" : "zh";
      const shownLang = document.documentElement.lang === "en" ? "en" : "zh";
      if (nextLang !== shownLang) {
        applyLangToDocument();
        renderRoute({ focus: false });
      }
    } catch { /* ignore */ }
  }
});

function boot() {
  registerActions([
    { id: "go.demo", zh: "打开 60 秒体验", en: "Open 60-second demo", aliases: ["demo", "体验"], run: () => { location.hash = "#/demo"; } },
    { id: "go.workspace", zh: "打开短语沟通", en: "Open phrase board", aliases: ["phrases", "短语"], run: () => { location.hash = "#/workspace"; } },
    { id: "go.sign", zh: "打开手语手势", en: "Open sign & gestures", aliases: ["sign", "手语"], run: () => { location.hash = "#/sign"; } },
    { id: "go.desktop", zh: "打开桌面控制", en: "Open desktop control", aliases: ["gaze", "控制"], run: () => { location.hash = "#/desktop"; } },
    { id: "go.browser", zh: "打开浏览器控制", en: "Open browser control", aliases: ["浏览器", "browser"], run: () => { location.hash = "#/browser"; } },
    { id: "go.help", zh: "打开使用与安全", en: "Open setup & safety", aliases: ["help", "安全"], run: () => { location.hash = "#/help"; } },
    { id: "theme.toggle", zh: "切换深浅色", en: "Toggle light/dark", aliases: ["theme", "主题"], run: () => { applyTheme(effectiveTheme() === "dark" ? "light" : "dark", { persist: true }); buildHeader(); } },
    { id: "lang.toggle", zh: "切换中英文", en: "Switch Chinese/English", aliases: ["lang", "语言"], run: () => { setLang(currentLang() === "zh" ? "en" : "zh"); } },
  ]);
  applyLangToDocument();
  applyTheme(effectiveTheme());
  initTts();
  renderRoute();
  header.classList.toggle("is-stuck", window.scrollY > 6);
  // Warm the page chunks so the first desktop visit does not pay for imports.
  setTimeout(() => { import("./vision/face.js").catch(() => {}); }, 2200);
  if (location.hash && !ROUTE_ALIASES.has(routeSegment())) {
    toast(L("链接已回到首页。", "Unknown link; showing the home page."));
  }
}

boot();