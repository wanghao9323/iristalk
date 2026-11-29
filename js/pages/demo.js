/* 60-second judge demo.
   The point is the interaction contract, not the eye tracker: dwell selects,
   holding Space simulates a blink and clears progress, and every action is a
   normal button so keyboard and mouse users can finish the same three tasks.
   The mouse is labelled as a stand-in for gaze — never presented as tracking. */

import { h, icon, toast } from "../lib/dom.js";
import { L } from "../lib/i18n.js";
import { setSetting } from "../lib/store.js";
import { speak } from "../lib/tts.js";
import { describeState } from "../lib/statusText.js";
import { updateSpine } from "../lib/spine.js";
import { registerActions } from "../lib/actions.js";

const DWELL_MS = 900;
const ROUND_MS = 60000;

const TASKS = [
  {
    key: "help",
    iconName: "heart",
    zh: "我需要帮助",
    en: "I need help",
    zhSub: "停留 0.9 秒，把这句话说出来",
    enSub: "Dwell 0.9 s to speak this out",
    zhSay: "我需要帮助，请帮我把椅子调高一点。",
    enSay: "I need help. Please raise my chair a little.",
    zhResult: "句子已送进本机语音队列。真实产品里，这句话也可以存成常用短语。",
    enResult: "The sentence went to the local speech queue. In the full product it can be saved as a phrase.",
  },
  {
    key: "message",
    iconName: "mic",
    zh: "报个平安",
    en: "Send an update",
    zhSub: "停留 0.9 秒，完成一次选择",
    enSub: "Dwell 0.9 s to make a choice",
    zhSay: "我到家了，一切正常。",
    enSay: "I am home and everything is fine.",
    zhResult: "选择已确认。整个过程中没有用手，也没有把画面发给任何服务器。",
    enResult: "Choice confirmed. No hands, and no frame sent to any server.",
  },
  {
    key: "book",
    iconName: "play",
    zh: "打开有声书",
    en: "Start an audiobook",
    zhSub: "停留 0.9 秒，切换一个状态",
    enSub: "Dwell 0.9 s to switch a state",
    zhResult: "播放状态已切换。真实桌面里，这一步就是移动系统光标并单击。",
    enResult: "Playback toggled. On a real desktop this step moves the system cursor and clicks.",
  },
];

function menuMode() {
  const cameraCta = () => {
    setSetting("screenMode", "web");
    location.hash = "#/desktop";
    toast(L("已切到“本页练习”。先允许摄像头，再完成 9 点校准。", "Switched to in-page practice. Allow the camera, then complete the 9-point calibration."), { type: "info", duration: 5200 });
  };
  return h(
    "div",
    { class: "wrap demo-page" },
    h(
      "nav",
      { class: "crumbs", "aria-label": "Breadcrumb" },
      h("a", { href: "#/", text: L("首页", "Home") }),
      h("span", { text: "/" }),
      h("span", { text: L("60 秒体验", "60-second demo") })
    ),
    h(
      "header",
      { class: "demo-head" },
      h("div", { class: "demo-kicker" }, h("span", { class: "chip chip-brand", text: L("评委通道", "Judge path") }), h("span", { class: "chip chip-quiet", text: L("免安装", "No install") })),
      h("h1", { text: L("60 秒，用“看”完成三件事。", "Three everyday tasks in 60 seconds, using only a look.") }),
      h("p", {
        class: "lede",
        text: L(
          "这套交互的核心不是炫技，而是把“移动”和“点击”拆开：视线停留够久才算选择，眨眼会立刻清零。下面用鼠标代替视线，完整跑一遍同一套停留逻辑。",
          "The core interaction is not a trick: movement and clicking are separate. A choice needs a sustained dwell, and a blink clears it instantly. Below, the mouse stands in for gaze so you can run the exact same dwell logic."
        ),
      })
    ),
    h("p", { class: "state-line", dataset: { tone: "idle" } }, icon("info", 16), h("span", { text: L(describeState({ route: "demo" }).zh, describeState({ route: "demo" }).en) })),
    h(
      "div",
      { class: "demo-choice-grid" },
      h(
        "article",
        { class: "demo-choice primary" },
        h("div", { class: "demo-choice-top" }, h("span", { class: "chip chip-ok", text: L("推荐", "Recommended") }), icon("mouse", 24)),
        h("h2", { text: L("用鼠标代替视线", "Use the mouse as gaze") }),
        h("p", { text: L("不需要摄像头，不需要 Python。移动鼠标就是移动视线；按住空格等于眨眼。大约 60 秒完成三个任务。", "No camera, no Python. Moving the mouse moves the gaze; holding Space is a blink. Three tasks in about 60 seconds.") }),
        h(
          "div",
          { class: "demo-choice-actions" },
          h("button", { type: "button", class: "btn btn-primary btn-lg demo-start", onclick: () => startSim() }, icon("play", 18), L("立即开始", "Start now")),
          h("button", { type: "button", class: "btn btn-outline btn-lg demo-auto", onclick: () => startSim({ auto: true }) }, icon("sparkles", 18), L("自动演示", "Auto demo"))
        ),
        h("p", { class: "hint", text: L("想先看一遍？选自动演示，动一下鼠标即可接管。点击目标也可直接完成，方便键盘和触控用户。", "Want to watch first? Pick auto demo; move the mouse to take over. Clicking a target also works for keyboard and touch users.") }),
        h("p", { class: "hint", text: L("这是演示替身，不是眼动追踪；真实摄像头流程在右侧。", "This is a stand-in, not eye tracking. The real camera flow is on the right.") })
      ),
      h(
        "article",
        { class: "demo-choice" },
        h("div", { class: "demo-choice-top" }, h("span", { class: "chip chip-quiet", text: L("本机处理", "On device") }), icon("camera", 24)),
        h("h2", { text: L("用我的摄像头", "Use my camera") }),
        h("p", { text: L("进入本页练习：允许摄像头、9 点校准、5 点精度测试，然后才解锁点击。画面只在本机推理。", "Enter in-page practice: camera permission, 9-point calibration, 5-point precision test, then clicks. Frames are inferred locally.") }),
        h("button", { type: "button", class: "btn btn-outline btn-lg demo-start", onclick: cameraCta }, icon("camera", 18), L("进入摄像头流程", "Open the camera flow")),
        h("p", { class: "hint", text: L("约 2–3 分钟。光线差或戴眼镜时建议改用“头部控制”。", "About 2–3 minutes. With glasses or low light, switch to head control.") })
      )
    ),
    h(
      "section",
      { class: "demo-why" },
      h("h2", { text: L("这 60 秒在验证什么", "What these 60 seconds verify") }),
      h(
        "div",
        { class: "demo-why-grid" },
        h("div", {}, icon("target", 20), h("h3", { text: L("停留，而不是误触", "Dwell, not accidental clicks") }),
          h("p", { text: L("光标扫过按钮不会触发；必须停住 0.9 秒。真实产品里这个阈值是 1.15 秒，且可调。", "Passing over a button does nothing; you must hold for 0.9 s. In the product the default is 1.15 s and adjustable.") })),
        h("div", {}, icon("eye", 20), h("h3", { text: L("眨眼是刹车", "A blink is a brake") }),
          h("p", { text: L("按住空格模拟眨眼，进度立刻清零。真实产品用面部 blendshape 判断，眨眼期间光标冻结。", "Hold Space to simulate a blink; progress clears at once. The product uses face blendshapes and freezes the pointer during a blink.") })),
        h("div", {}, icon("shield", 20), h("h3", { text: L("点击默认关闭", "Clicks are off by default") }),
          h("p", { text: L("演示里的停留只做“选择”。真实桌面控制还需要精度测试、单独解锁、3 分钟租约和全局急停。", "Here dwell only makes a selection. Real desktop control also needs a precision test, separate arming, a 3-minute lease and a global stop.") }))
      )
    ),
    h(
      "div",
      { class: "demo-footer-cta" },
      h("a", { class: "btn btn-outline", href: "#/workspace" }, icon("mic", 16), L("看看短语沟通", "See the phrase board")),
      h("a", { class: "btn btn-outline", href: "#/help" }, icon("shield", 16), L("安全与能力边界", "Safety and limits"))
    )
  );
}

let sim = null;

function startSim({ auto = false } = {}) {
  if (sim) return;
  const layer = h("div", { class: "demo-stage", role: "dialog", "aria-modal": "true", "aria-label": L("60 秒视线挑战", "60-second gaze challenge"), tabindex: "-1" });
  document.body.appendChild(layer);
  document.body.style.overflow = "hidden";

  const startedAt = performance.now();
  const state = {
    completed: new Set(),
    targetKey: null,
    progress: 0,
    lastFrame: startedAt,
    blinking: false,
    finished: false,
    overtime: false,
    auto,
    pointer: { x: window.innerWidth / 2, y: window.innerHeight / 2 },
    firedAt: 0,
  };

  const autoTimers = new Set();
  const autoWaiters = new Set();
  let autoCancelled = false;
  let modeChip = null;
  let hintEl = null;

  const cancelAuto = () => {
    autoCancelled = true;
    for (const timer of autoTimers) clearTimeout(timer);
    autoTimers.clear();
    for (const resolve of autoWaiters) resolve();
    autoWaiters.clear();
  };

  const wait = (ms) => new Promise((resolve) => {
    if (autoCancelled) { resolve(); return; }
    const done = () => {
      autoTimers.delete(timer);
      autoWaiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    autoTimers.add(timer);
    autoWaiters.add(done);
  });

  const takeOver = () => {
    if (!state.auto) return;
    state.auto = false;
    cancelAuto();
    state.targetKey = null;
    state.progress = 0;
    state.blinking = false;
    for (const card of cards.values()) card.classList.remove("is-near");
    ghost.classList.remove("is-frozen");
    layer.classList.remove("is-auto");
    if (modeChip) modeChip.hidden = true;
    if (hintEl) hintEl.textContent = L("已切回手动：停在目标上 0.9 秒，或直接点击目标。", "Manual mode: hold on a target 0.9 s, or click it.");
    setStatus(L("已接管。停在目标上 0.9 秒。", "You have control. Hold on a target for 0.9 s."));
  };

  const exitBtn = h("button", { type: "button", class: "btn btn-sm demo-exit", onclick: () => stopSim() }, icon("arrowLeft", 16), L("退出体验", "Exit"));
  const timerEl = h("strong", { class: "demo-timer", text: "60" });
  const timerUnit = h("span", { text: "s" });
  const progressEl = h("span", { class: "demo-count", text: L("0 / 3", "0 / 3") });
  const statusEl = h("span", { class: "demo-live", role: "status", "aria-live": "polite", text: L("移动鼠标，停在目标上", "Move the mouse and hold on a target") });
  const meterFill = h("span", { class: "demo-meter-fill" });
  const meter = h("div", { class: "demo-meter", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": "100", "aria-valuenow": "0" }, meterFill);
  const result = h("div", { class: "demo-result", hidden: true, "aria-live": "polite" });
  const ghost = h("div", { class: "demo-ghost", "aria-hidden": "true" },
    h("span", { class: "demo-ghost-ring" }),
    h("span", { class: "demo-ghost-dot" })
  );
  const flash = h("div", { class: "demo-flash", "aria-hidden": "true" });

  const grid = h("div", { class: "demo-target-grid" });
  const cards = new Map();
  TASKS.forEach((task) => {
    const card = h(
      "button",
      {
        type: "button",
        class: "demo-target reticle",
        "data-demo-target": task.key,
        "data-demo-key": task.key,
        title: L("停留 0.9 秒完成；也可以直接点击。", "Dwell 0.9 s, or click directly."),
        onclick: () => {
          takeOver();
          fireTask(task, "keyboard");
        },
      },
      h("span", { class: "demo-target-icon" }, icon(task.iconName, 30)),
      h("strong", { text: L(task.zh, task.en) }),
      h("span", { class: "demo-target-sub", text: L(task.zhSub, task.enSub) }),
      h("span", { class: "demo-target-check" }, icon("check", 18))
    );
    cards.set(task.key, card);
    grid.appendChild(card);
  });

  modeChip = h("span", { class: "chip chip-brand", text: L("自动演示", "Auto demo"), hidden: !auto });
  hintEl = h("span", {
    class: "hint",
    text: auto
      ? L("自动演示会按同一套停留逻辑完成三个目标；动一下鼠标即可接管。", "The auto demo runs the same dwell logic through all three targets; move the mouse to take over.")
      : L("停在目标上 0.9 秒；按住空格 = 眨眼，停留清零。点击目标也行。", "Hold on a target 0.9 s; hold Space to blink and reset. Clicking a target also works."),
  });

  layer.append(
    h("div", { class: "demo-stage-top" },
      exitBtn,
      h("div", { class: "demo-stage-title" }, h("strong", { text: L("60 秒挑战", "60-second challenge") }), progressEl),
      h("div", { class: "demo-stage-timer" }, icon("clock", 16), timerEl, timerUnit)
    ),
    h("div", { class: "demo-stage-body" },
      h("div", { class: "demo-stage-head" },
        modeChip,
        h("span", { class: "chip chip-warn", text: L("鼠标模拟视线", "Mouse simulates gaze") }),
        hintEl
      ),
      grid,
      h("div", { class: "demo-stage-foot" }, statusEl, meter),
      result
    ),
    ghost,
    flash
  );

  ghost.style.transform = `translate3d(${state.pointer.x}px, ${state.pointer.y}px, 0)`;

  const setStatus = (text, tone = "") => {
    statusEl.textContent = text;
    statusEl.className = `demo-live ${tone}`.trim();
  };

  const onPointerMove = (event) => {
    takeOver();
    state.pointer.x = event.clientX;
    state.pointer.y = event.clientY;
    ghost.style.transform = `translate3d(${event.clientX}px, ${event.clientY}px, 0)`;
    const hit = document.elementFromPoint(event.clientX, event.clientY)?.closest?.("[data-demo-target]");
    const key = hit?.dataset.demoKey || null;
    if (key !== state.targetKey) {
      state.targetKey = key;
      state.progress = 0;
      for (const [k, card] of cards) card.classList.toggle("is-near", k === key);
      if (key) {
        const task = TASKS.find((t) => t.key === key);
        setStatus(L(`已对准“${task.zh}”，保持不动`, `Aimed at “${task.en}” — keep still`));
      } else if (!state.blinking) {
        setStatus(L("移动鼠标，停在目标上", "Move the mouse and hold on a target"));
      }
    }
  };

  const onPointerLeave = () => {
    state.targetKey = null;
    state.progress = 0;
    for (const card of cards.values()) card.classList.remove("is-near");
  };

  const onKeyDown = (event) => {
    if (event.target?.closest?.(".palette-overlay, .overlay, .modal")) return;
    if (event.code === "Escape") {
      event.preventDefault();
      stopSim();
      return;
    }
    if (event.code !== "Space" || event.repeat) return;
    if (event.target?.closest?.("button")) return;
    event.preventDefault();
    takeOver();
    state.blinking = true;
    state.progress = 0;
    ghost.classList.add("is-frozen");
    setStatus(L("模拟眨眼：光标冻结，停留清零", "Blink simulated: pointer frozen, dwell reset"), "warn");
  };

  const onKeyUp = (event) => {
    if (event.code !== "Space") return;
    state.blinking = false;
    ghost.classList.remove("is-frozen");
    setStatus(L("已恢复。继续停在目标上。", "Resumed. Hold on a target again."));
  };

  function fireTask(task, source) {
    if (state.finished || state.completed.has(task.key)) return;
    state.completed.add(task.key);
    state.firedAt = performance.now();
    const card = cards.get(task.key);
    card.classList.add("is-done");
    card.classList.remove("is-near");
    flash.classList.remove("is-on");
    void flash.offsetWidth;
    flash.classList.add("is-on");
    if (source === "dwell") {
      ghost.classList.add("is-fire");
      setTimeout(() => ghost.classList.remove("is-fire"), 380);
      if (navigator.vibrate) navigator.vibrate(20);
    }
    if (task.zhSay) {
      // Speech is a bonus; the visible bubble below is the real feedback.
      speak(L(task.zhSay, task.enSay), { rate: 1 }).catch?.(() => {});
    }
    const bubble = h("div", { class: "demo-bubble" },
      h("span", { class: "demo-bubble-icon" }, icon(task.iconName, 18)),
      h("div", {}, h("strong", { text: L(task.zhSay || task.zh, task.enSay || task.en) }), h("p", { text: L(task.zhResult, task.enResult) }))
    );
    result.hidden = false;
    result.replaceChildren(bubble);
    clearTimeout(fireTask.timer);
    fireTask.timer = setTimeout(() => { if (result.firstChild === bubble) result.hidden = true; }, 4200);
    progressEl.textContent = `${state.completed.size} / ${TASKS.length}`;
    state.progress = 0;
    state.targetKey = null;
    if (state.completed.size === TASKS.length) {
      finish();
    } else {
      setStatus(L("完成一项。继续看下一个目标。", "One done. Look at the next target."), "ok");
    }
  }

  function finish() {
    if (state.finished) return;
    state.finished = true;
    state.auto = false;
    cancelAuto();
    for (const card of cards.values()) card.classList.remove("is-near");
    if (modeChip) modeChip.hidden = true;
    if (hintEl) hintEl.hidden = true;
    const elapsed = Math.max(0, performance.now() - startedAt) / 1000;
    const elapsedText = elapsed.toFixed(1);
    const done = state.completed.size;
    const all = done === TASKS.length;
    const again = h("button", { type: "button", class: "btn btn-primary", onclick: () => { stopSim(); startSim(); } }, icon("refresh", 16), L("再来一次", "Run again"));
    result.hidden = false;
    result.replaceChildren(
      h("div", { class: "demo-final" },
        h("span", { class: "demo-final-icon" }, icon(all ? "check" : "clock", 26)),
        h("div", {},
          h("strong", {
            text: all
              ? L(`3 / 3，用时 ${elapsedText} 秒`, `3 / 3 in ${elapsedText} seconds`)
              : L(`完成 ${done} / ${TASKS.length}，用时 ${elapsedText} 秒`, `${done} / ${TASKS.length} in ${elapsedText} seconds`),
          }),
          h("p", {
            text: all
              ? L("你刚刚只做了两件事：把视线停住，让一次选择发生。真实产品在这个信号之上，再加上精度测试、点击解锁、限速、眨眼冻结和急停。", "You did two things: held a look, and let a choice happen. The real product builds on that signal with a precision test, click arming, speed limits, blink freeze and an emergency stop.")
              : L("这次没有完成全部三个目标。可以再来一次，或先看自动演示。", "You did not finish all three targets. Run it again, or watch the auto demo first."),
          })
        )
      ),
      h("div", { class: "demo-final-actions" },
        again,
        h("button", { type: "button", class: "btn btn-outline", onclick: () => { stopSim(); startSim({ auto: true }); } }, icon("sparkles", 16), L("自动演示", "Auto demo")),
        h("a", { class: "btn btn-outline", href: "#/workspace" }, icon("mic", 16), L("去短语沟通", "Open phrases")),
        h("a", { class: "btn btn-outline", href: "#/desktop" }, icon("crosshair", 16), L("看真实控制", "See real control"))
      )
    );
    layer.classList.toggle("is-finished", all);
    if (all) {
      setStatus(L("3 / 3 完成。可以用键盘或鼠标继续。", "3 / 3 done. Keyboard and mouse both work."), "ok");
    } else {
      setStatus(L("演示结束。可以再来一次，或看自动演示。", "Demo ended. Run it again, or watch the auto demo."), "warn");
    }
    again.focus({ preventScroll: true });
  }

  const frame = (now) => {
    if (!sim) return;
    sim.raf = requestAnimationFrame(frame);
    const dt = Math.min(90, now - state.lastFrame);
    state.lastFrame = now;
    if (state.finished) {
      meterFill.style.transform = "scaleX(0)";
      return;
    }
    const left = Math.max(0, ROUND_MS - (now - startedAt));
    if (left > 0) {
      timerEl.textContent = String(Math.ceil(left / 1000));
    } else if (!state.overtime) {
      state.overtime = true;
      timerEl.textContent = "60+";
      timerUnit.hidden = true;
      layer.classList.add("is-overtime");
      setStatus(L("已超过 60 秒目标，仍可继续完成。", "Past the 60-second goal — keep going."), "warn");
    }
    if (state.targetKey && !state.blinking) {
      state.progress = Math.min(1, state.progress + dt / DWELL_MS);
      if (state.progress >= 1) {
        const task = TASKS.find((t) => t.key === state.targetKey);
        if (task) fireTask(task, "dwell");
      }
    } else if (!state.blinking) {
      state.progress = Math.max(0, state.progress - dt / 220);
    }
    const pct = Math.round(state.progress * 100);
    meterFill.style.transform = `scaleX(${state.progress})`;
    meter.setAttribute("aria-valuenow", String(pct));
    ghost.style.setProperty("--p", String(state.progress));
    ghost.classList.toggle("is-charging", state.progress > 0.02 && !state.blinking);
  };

  async function runAuto() {
    if (!state.auto) return;
    layer.classList.add("is-auto");
    setStatus(L("自动演示：同一套停留逻辑，自动完成三个目标。", "Auto demo: the same dwell logic, completing all three targets."));
    await wait(650);
    for (const task of TASKS) {
      if (!sim || autoCancelled || !state.auto) return;
      if (state.completed.has(task.key)) continue;
      const card = cards.get(task.key);
      card.scrollIntoView({ block: "nearest" });
      await wait(80);
      if (!sim || autoCancelled || !state.auto) return;
      const rect = card.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      state.pointer.x = x;
      state.pointer.y = y;
      ghost.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      state.targetKey = task.key;
      state.progress = 0;
      for (const [key, item] of cards) item.classList.toggle("is-near", key === task.key);
      setStatus(L(`自动演示：对准“${task.zh}”，停留中…`, `Auto demo: aiming at “${task.en}”…`));
      await wait(DWELL_MS + 220);
      if (!sim || autoCancelled || !state.auto) return;
      fireTask(task, "dwell");
      if (state.finished) return;
      await wait(850);
      if (!sim || autoCancelled || !state.auto) return;
      if (task.key === "help") {
        state.blinking = true;
        state.progress = 0;
        ghost.classList.add("is-frozen");
        setStatus(L("自动演示：模拟一次眨眼，停留清零。", "Auto demo: simulating a blink; dwell resets."), "warn");
        await wait(680);
        if (!sim || autoCancelled || !state.auto) return;
        state.blinking = false;
        ghost.classList.remove("is-frozen");
      }
    }
    if (!state.finished) finish();
  }

  const onResize = () => {
    state.pointer.x = Math.min(state.pointer.x, window.innerWidth - 1);
    state.pointer.y = Math.min(state.pointer.y, window.innerHeight - 1);
  };

  const onPointerDown = () => {
    takeOver();
    state.firedAt = performance.now();
  };

  layer.addEventListener("pointermove", onPointerMove);
  layer.addEventListener("pointerleave", onPointerLeave);
  layer.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("keydown", onKeyDown);
  window.addEventListener("keyup", onKeyUp);
  window.addEventListener("resize", onResize);
  sim = {
    layer,
    startedAt,
    state,
    raf: requestAnimationFrame(frame),
    timers: [],
    cleanup() {
      state.auto = false;
      cancelAuto();
      cancelAnimationFrame(sim.raf);
      layer.removeEventListener("pointermove", onPointerMove);
      layer.removeEventListener("pointerleave", onPointerLeave);
      layer.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("resize", onResize);
      clearTimeout(fireTask.timer);
      layer.remove();
      document.body.style.overflow = "";
    },
  };
  layer.focus({ preventScroll: true });
  if (auto) runAuto();
}

function stopSim() {
  if (!sim) return;
  sim.cleanup();
  sim = null;
}

export function mount(root) {
  updateSpine({
    camera: { tone: "quiet", label: L("替身", "Surrogate"), value: L("鼠标", "Mouse") },
    calibration: { tone: "quiet", label: L("不适用", "N/A"), value: L("演示", "Demo") },
    dwell: { tone: "brand", label: L("固定", "Fixed"), value: "0.9s" },
    bridge: { tone: "quiet", label: L("不适用", "N/A"), value: L("不控制", "No control") },
    safety: { tone: "ok", label: L("点击关闭", "Clicks off"), value: L("只选择", "Select only") },
  });
  const disposeActions = registerActions([
    { id: "demo.start", zh: "开始 60 秒演示", en: "Start 60-second demo", aliases: ["demo", "演示"], run: () => startSim({ auto: false }) },
    { id: "demo.auto", zh: "自动演示", en: "Auto demo", aliases: ["auto", "自动"], run: () => startSim({ auto: true }) },
  ]);
  root.appendChild(menuMode());
  return () => {
    disposeActions();
    if (sim) {
      sim.cleanup();
      sim = null;
    }
  };
}
