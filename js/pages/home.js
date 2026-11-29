/* Landing page: the product story, the safety story, and honest limits. */

import { h, clear, icon } from "../lib/dom.js";
import { L } from "../lib/i18n.js";
import { store, getConsent, getCalibrationModel, getBridgeToken, getSettings } from "../lib/store.js";
import { shouldShow, choose, ctaOrder } from "../lib/onboarding.js";

let heroEl = null;
let slotEl = null;

const CTA_DEFS = {
  demo: () => h("a", { class: "btn btn-lg", href: "#/demo" }, icon("play", 18), L("先体验 60 秒", "Try the 60-second demo")),
  workspace: () => h("a", { class: "btn btn-lg", href: "#/workspace" }, icon("mic", 18), L("打开短语沟通", "Open phrase board")),
  desktop: () => h("a", { class: "btn btn-lg", href: "#/desktop" }, icon("crosshair", 18), L("真实桌面控制", "Real desktop control")),
};

function heroCtas() {
  const order = ctaOrder(store.get("onboarding")?.choice);
  return h("div", { class: "hero-ctas" }, ...order.map((k, i) => {
    const el = CTA_DEFS[k]();
    el.className = `btn btn-lg ${i === 0 ? "btn-primary" : "btn-outline"}`;
    return el;
  }));
}

function choiceLabel(c) {
  return { eye: L("眼睛", "Eyes"), hand: L("手", "Hands"), both: L("两者", "Both"), skip: L("先看看", "Just looking") }[c] || c;
}

function renderOnboarding() {
  if (!slotEl) return;
  clear(slotEl);
  const profile = store.get("onboarding");
  if (shouldShow(profile)) {
    slotEl.appendChild(h("div", { class: "onboarding-card card" },
      h("h2", { text: L("你主要用哪种方式？", "How will you mainly use it?") }),
      h("div", { class: "onboarding-options" },
        ...["eye", "hand", "both", "skip"].map((c) => h("button", { type: "button", class: "btn btn-outline", "data-onboarding": c, onclick: () => pickChoice(c) }, choiceLabel(c)))
      )
    ));
  } else {
    slotEl.appendChild(h("p", { class: "onboarding-done hint" },
      icon("check", 14),
      L(`已选择：${choiceLabel(profile.choice)}。`, `Selected: ${choiceLabel(profile.choice)}. `),
      h("button", { type: "button", class: "btn btn-sm btn-ghost", onclick: () => { store.remove("onboarding"); renderOnboarding(); } }, L("更改", "Change"))
    ));
  }
}

function pickChoice(c) {
  store.set("onboarding", choose(store.get("onboarding"), c));
  const next = hero();
  next.querySelectorAll(".reveal").forEach((el) => el.classList.add("is-in"));
  heroEl.replaceWith(next);
  heroEl = next;
  renderOnboarding();
}

function chip(text, tone = "", iconName = "") {
  return h("span", { class: `chip ${tone}`.trim() }, iconName ? icon(iconName, 14) : null, text);
}

function hero() {
  return h(
    "section",
    { class: "hero" },
    h(
      "div",
      { class: "wrap hero-grid" },
      h(
        "div",
        { class: "hero-copy reveal" },
        h(
          "div",
          { class: "hero-badge-row" },
          chip(L("v3 · 本机优先", "v3 · local first"), "chip-brand", "shield"),
          chip(L("一次注视完成选择", "One look, one choice"), "chip-quiet", "eye"),
          chip(L("免安装 60 秒体验", "60-second demo"), "chip-quiet", "play")
        ),
        h(
          "h1",
          {},
          h("span", { class: "line", text: L("让不能用手的人，", "For people who cannot use their hands,") }),
          h("span", { class: "line" }, h("em", { text: L("用眼睛使用电脑。", "a computer that follows the eyes.") }))
        ),
        h("p", {
          class: "hero-lede",
          text: L(
            "对渐冻症、脊髓损伤、脑卒中后遗症等重度肢体障碍者，打字、点开一段视频、喊人帮忙，常常都要等别人有空。瞳语 IrisTalk 用一台普通摄像头，在本机把一次注视变成移动与选择；再配一块短语板和本机语音，让求助不必等到有人经过。",
            "For people with ALS, spinal cord injury or severe motor impairment after a stroke, typing, starting a video or asking for help often waits on someone else. IrisTalk turns one look into movement and choice using an ordinary webcam, entirely on this device — with a phrase board and on-device speech so asking for help does not have to wait."
          ),
        }),
        heroCtas(),
        h(
          "div",
          { class: "hero-meta" },
          h("span", { class: "hero-meta-item" }, icon("lock", 16), L("画面", "Frames"), h("strong", { text: L("不上传", "never uploaded") })),
          h("span", { class: "hero-meta-item" }, icon("stop", 16), L("点击", "Clicks"), h("strong", { text: L("默认关闭", "off by default") })),
          h("span", { class: "hero-meta-item" }, icon("keyboard", 16), L("键盘", "Keyboard"), h("strong", { text: L("始终可用", "always works") }))
        )
      ),
      h(
        "div",
        { class: "hero-visual reveal reveal-delay-1" },
        h("figure", { class: "hero-chart" },
          h("img", {
            src: "./assets/hero-chart.svg",
            alt: L("信号脊柱—目标—停留环示意", "Signal spine to target to dwell diagram"),
            width: "760",
            height: "520",
            fetchpriority: "high",
          })
        )
      )
    )
  );
}

function statusCard() {
  const model = getCalibrationModel("viewport");
  const rows = [
    { icon: "camera", zh: "摄像头", en: "Camera", value: getConsent() ? L("已授权", "Consented") : L("未启动", "Off") },
    { icon: "calibration", zh: "校准", en: "Calibration", value: model ? L("已校准", "Calibrated") : L("未校准", "Not calibrated") },
    { icon: "bridge", zh: "桥接", en: "Bridge", value: getBridgeToken() ? L("已配对", "Paired") : L("未配对", "Not paired") },
    { icon: "dwell", zh: "停留", en: "Dwell", value: `${(getSettings().dwellMs / 1000).toFixed(2)}s` },
  ];
  return h("section", { class: "wrap section-sm" },
    h("div", { class: "status-card" },
      h("div", { class: "card-head" }, h("span", { class: "plate-index", text: "00" }), h("h2", { text: L("当前状态", "Current state") })),
      ...rows.map((r) => h("div", { class: "status-row" },
        icon(r.icon, 16),
        h("span", { class: "status-row-label", text: L(r.zh, r.en) }),
        h("strong", { class: "mono", text: r.value })
      )),
      h("a", { class: "btn btn-outline", href: "#/desktop" }, icon("crosshair", 16), L("去校准桌面控制", "Calibrate desktop control"))
    )
  );
}

function judgePath() {
  const step = (num, title, body) =>
    h(
      "li",
      {},
      h("span", { class: "judge-num", text: num }),
      h("div", {}, h("strong", { text: title }), h("span", { text: body }))
    );
  return h(
    "section",
    { class: "judge-band" },
    h(
      "div",
      { class: "wrap judge-inner reveal" },
      h(
        "div",
        { class: "judge-head" },
        h("span", { class: "eyebrow", text: L("评委通道", "Judge path") }),
        h("h2", { text: L("不用安装，先跑一遍。", "No install. Run it first.") }),
        h("p", {
          text: L(
            "鼠标替身跑的是同一套停留逻辑；自动演示、点击和键盘都能完成三个目标。看完再决定要不要碰真实桌面控制。",
            "The mouse stand-in runs the same dwell logic; auto demo, clicks and keyboard all complete the three targets. Decide about real desktop control after that."
          ),
        }),
        h(
          "div",
          { class: "judge-actions" },
          h("a", { class: "btn btn-outline", href: "#/demo" }, icon("play", 16), L("进入 60 秒演示", "Open the demo")),
          h("a", { class: "btn btn-outline", href: "#/desktop" }, icon("crosshair", 16), L("看真实控制", "See real control"))
        )
      ),
      h(
        "ol",
        { class: "judge-steps" },
        step("01", L("打开 60 秒演示", "Open the 60-second demo"), L("无需摄像头、无需 Python", "No camera, no Python")),
        step("02", L("停在目标上 0.9 秒", "Hold on a target for 0.9 s"), L("或点自动演示，动鼠标即可接管", "Or run auto demo and take over with the mouse")),
        step("03", L("再看真实控制", "Then see real control"), L("摄像头、校准、点击解锁与急停", "Camera, calibration, click arming and stop"))
      )
    )
  );
}

function who() {
  const card = (iconName, title, body, tag) =>
    h(
      "article",
      { class: "who-card" },
      h("div", { class: "who-card-top" }, h("span", { class: "who-icon" }, icon(iconName, 20)), h("span", { class: "chip chip-quiet", text: tag })),
      h("h3", { text: title }),
      h("p", { text: body })
    );
  return h(
    "section",
    { class: "section-sm" },
    h(
      "div",
      { class: "wrap" },
      h(
        "div",
        { class: "who-band reveal" },
        h(
          "div",
          { class: "who-copy" },
          h("span", { class: "eyebrow", text: L("为谁而做", "Who it is for") }),
          h("h2", { text: L("当手不是可用的输入设备。", "When hands are not a usable input device.") }),
          h("p", {
            text: L(
              "眼动仪很成熟，但价格、验配和维修门槛都很高。很多家庭真正需要的，是一套能先用起来、能被照护者看懂、能在出了问题立刻停下的方案。瞳语把这条路径压缩到「一台普通摄像头 + 一个本机网页」。",
              "Eye trackers are mature, but cost, fitting and repair are high barriers. Many families need something they can start with, that a caregiver can understand, and that can be stopped the moment something goes wrong. IrisTalk reduces that path to an ordinary webcam and a local web page."
            ),
          }),
          h("div", { class: "who-note" }, icon("info", 17), h("span", {
            text: L(
              "这不是医疗器械，也不替代专业辅助技术评估。它是一套可自行部署、可审计的低成本补充方案。",
              "This is not a medical device and does not replace an assistive-technology assessment. It is a low-cost, self-hosted, auditable supplement."
            ),
          }))
        ),
        h(
          "div",
          { class: "who-grid" },
          card("activity", L("渐冻症等运动神经元疾病", "ALS and other motor neurone conditions"),
            L("肌肉控制逐步减退，但眼睛与认知通常保留。需要的不是复杂手势，而是低学习成本、可随时被照护者停止的输入。", "Muscle control declines while eyes and cognition often remain. What helps is not a complex gesture, but input that is easy to learn and can be stopped by a caregiver."),
            L("输入", "Input")),
          card("hand", L("脊髓损伤与脑卒中后遗症", "Spinal cord injury and stroke"),
            L("手部精细动作受限，头部与视线仍可控制。停留选择绕开了“必须精确点击”的门槛。", "Fine hand movement is limited while head and gaze still work. Dwell selection removes the requirement for a precise click."),
            L("控制", "Control")),
          card("heart", L("照护者与家人", "Caregivers and family"),
            L("需要看得懂状态、接管失败、在紧急时一键停。安全不能藏在说明书里，要在界面上看得见。", "They need to read the state, take over when it fails, and stop everything in an emergency. Safety must be visible, not buried in a manual."),
            L("安全", "Safety"))
        )
      )
    )
  );
}

function signBand() {
  const shapes = [
    ["hand", L("张开手掌", "Open palm"), L("你好", "Hello")],
    ["shield", L("握拳", "Fist"), L("我需要帮助", "I need help")],
    ["arrowRight", L("食指指向", "Point"), L("请看这边", "Look here")],
    ["check", L("竖起拇指", "Thumb"), L("好的，谢谢", "Yes, thanks")],
    ["sparkles", L("OK 手势", "OK"), L("我同意", "I agree")],
    ["star", L("伸出两指", "Two fingers"), L("再见", "Goodbye")],
  ];
  return h(
    "section",
    { class: "section-sm" },
    h(
      "div",
      { class: "wrap" },
      h(
        "div",
        { class: "sign-teaser reveal" },
        h(
          "div",
          { class: "sign-teaser-copy" },
          h("span", { class: "eyebrow" }, icon("hand", 14), L("手语 · 手势", "Sign · gesture")),
          h("h2", { text: L("手不方便，也能组出一句话。", "When hands are limited, still build a sentence.") }),
          h("p", {
            class: "lede",
            text: L(
              "六个通用手势不用教学，做出后保持约半秒就会加入句子；常用需求还可以亲自录三次，变成只属于你的手语词。识别在本机完成，句子既能朗读，也能输入到电脑里的其他软件。",
              "Six universal shapes work without setup — hold one for about half a second and it joins the sentence. You can also record a word three times to make it your own sign. Recognition stays on-device, and a sentence can be spoken or typed into another desktop app."
            ),
          }),
          h(
            "div",
            { class: "sign-teaser-actions" },
            h("a", { class: "btn btn-outline", href: "#/sign" }, icon("hand", 16), L("打开手势页", "Open gesture page")),
            h("a", { class: "btn btn-ghost", href: "#/help" }, L("能力边界", "Limits"))
          ),
          h("p", {
            class: "sign-teaser-note",
            text: L(
              "不是完整的中文手语翻译；这里提供通用手势与个人词表，复杂表达仍需文字或人工翻译。",
              "Not a full CSL translator: this offers universal shapes plus a personal vocabulary; complex expression still needs text or a human interpreter."
            ),
          })
        ),
        h(
          "div",
          { class: "sign-teaser-visual" },
          h(
            "div",
            { class: "sign-teaser-shapes", "aria-hidden": "true" },
            ...shapes.map(([iconName, gesture, phrase]) =>
              h("div", { class: "sign-shape" },
                h("span", { class: "sign-shape-icon" }, icon(iconName, 18)),
                h("span", { class: "sign-shape-label", text: gesture }),
                h("strong", { text: phrase })
              )
            )
          ),
          h(
            "div",
            { class: "sign-teaser-flow" },
            h("span", {}, icon("hand", 14), L("手势", "Gesture")),
            icon("arrowRight", 14),
            h("span", {}, icon("sparkles", 14), L("句子", "Sentence")),
            icon("arrowRight", 14),
            h("span", {}, icon("volume2", 14), L("朗读 / 输入电脑", "Speak / type on PC"))
          )
        )
      )
    )
  );
}

function flow() {
  const node = (iconName, title, body, tag, local = false) =>
    h(
      "div",
      { class: `flow-node ${local ? "local" : ""}`.trim() },
      h("div", { class: "flow-node-icon" }, icon(iconName, 22)),
      h("div", {}, h("strong", { text: title }), h("p", { text: body })),
      h("span", { class: "node-tag", text: tag })
    );

  return h(
    "section",
    { class: "flow-section" },
    h(
      "div",
      { class: "wrap flow-grid" },
      h(
        "div",
        { class: "flow-copy reveal" },
        h("span", { class: "eyebrow", text: L("数据怎么走", "How the data moves") }),
        h("h2", { text: L("画面停在浏览器，输入按闸出门。", "Frames stay local; input leaves only through gates.") }),
        h("p", {
          class: "lede",
          text: L(
            "摄像头帧只交给本机的 MediaPipe 推理。校准模型存在浏览器 localStorage 里；桌面桥接收归一化坐标、点击事件，以及你单独确认后才启用的短文字租约，从不接收图像。",
            "Camera frames go only to on-device MediaPipe inference. Calibration stays in browser localStorage; the desktop bridge receives normalized coordinates, click events, and a short text lease only after separate confirmation — never images."
          ),
        }),
        h(
          "div",
          { class: "flow-steps" },
          h("div", { class: "flow-step" }, h("span", { class: "step-num", text: "01" }), h("div", {}, h("h4", { text: L("全屏校准", "Fullscreen calibration") }), h("p", { text: L("目标点铺满整块显示器，而不是只铺浏览器窗口。", "Targets span the whole display, not just the browser window.") }))),
          h("div", { class: "flow-step" }, h("span", { class: "step-num", text: "02" }), h("div", {}, h("h4", { text: L("安全管线", "Safety pipeline") }), h("p", { text: L("冻结、拒绝跳变、限速、停留锁定，缺一不可。", "Freeze, jump rejection, speed limit and dwell latching — all required.") }))),
          h("div", { class: "flow-step" }, h("span", { class: "step-num", text: "03" }), h("div", {}, h("h4", { text: L("本地桥接", "Local bridge") }), h("p", { text: L("只监听 127.0.0.1，配对码、来源白名单、看门狗与急停各自独立。", "Loopback only, with a pairing code, origin allowlist, watchdog and independent emergency stop.") })))
        )
      ),
      h(
        "div",
        { class: "flow-panel reveal reveal-delay-1" },
        h(
          "div",
          { class: "flow-panel-head" },
          h("span", { class: "mono", text: "pipeline / v3" }),
          h("span", { class: "chip" }, icon("cpu", 14), L("本机推理", "On-device"))
        ),
        h(
          "div",
          { class: "flow-diagram" },
          node("camera", L("摄像头", "Camera"), L("640×480，约 30 fps，一次只处理一张脸。", "640×480 at ~30 fps, one face at a time."), "getUserMedia"),
          node("activity", L("特征提取", "Feature extraction"), L("虹膜位置、头部偏航/俯仰、脸部中心、睁眼度。", "Iris position, head yaw/pitch, face center, openness."), "MediaPipe"),
          node("target", L("校准与预测", "Calibrate & predict"), L("岭回归 + 标准化 + 留一误差，输出 0–1 屏幕坐标。", "Ridge regression with standardization and leave-one-out error, outputting 0–1 screen coordinates."), "local model"),
          node("link", L("本地桥接", "Local bridge"), L("只接受白名单来源与配对码，独立限速。", "Allowlisted origin and pairing code, independently rate-limited."), "127.0.0.1:8898"),
          node("mouse", L("系统输入", "System input"), L("移动默认开启；单击与文字输入各自解锁并过期。", "Movement starts by default; clicks and typing have separate, expiring leases."), "SendInput", true)
        ),
        h(
          "div",
          { class: "flow-foot" },
          icon("shield", 16),
          h("span", {
            text: L(
              "桥接可移动光标、发送已解锁的左键单击，或在你独立确认后按短文字租约模拟键盘输入；不读取屏幕、不联网。看门狗约 1.9 秒释放指针控制，文字输入在租约到期或桥接失联时停止。",
              "The bridge moves the cursor, sends armed left clicks, or simulates typing only after separate confirmation under a short text lease. It reads no screen content and makes no outbound calls. The watchdog releases pointer control in about 1.9 s; typing stops when its lease expires or the bridge disconnects."
            ),
          })
        )
      )
    )
  );
}

function safety() {
  const cards = [
    {
      iconName: "eye",
      title: L("眨眼冻结", "Blink freeze"),
      body: L("检测到闭眼即冻结光标，避免眨眼时把指针甩到屏幕另一端。", "The cursor freezes on a blink so it cannot fling across the screen."),
      meta: L("阈值随校准自适应", "Adaptive threshold"),
      meter: "ok",
    },
    {
      iconName: "target",
      title: L("越界漂移锁", "Drift lock"),
      body: L("特征跑出校准时包络 0.5 秒，停止输出并要求重新校准。", "If features leave the calibrated envelope for 0.5 s, output stops and recalibration is requested."),
      meta: L("带 0.45 秒恢复判定", "0.45 s recovery check"),
      meter: "warn",
    },
    {
      iconName: "speed",
      title: L("双重限速", "Double speed limit"),
      body: L("网页与桥接各算一次速度上限；任何一侧配置错误，另一侧仍能兜底。", "The page and the bridge each enforce a speed ceiling, so one misconfiguration cannot remove both."),
      meta: "≤ 6000 px/s",
      meter: "ok",
    },
    {
      iconName: "mouse",
      title: L("停留点击门槛", "Dwell gate"),
      body: L("指针需在半径内稳定停留约 1.15 秒，且两次点击至少间隔 0.85 秒。", "The pointer must stay within a small radius for about 1.15 s; clicks are at least 0.85 s apart."),
      meta: L("每分钟最多 8 次", "Max 8 per minute"),
      meter: "warn",
    },
    {
      iconName: "stop",
      title: L("全局急停", "Global stop"),
      body: L("Ctrl+Alt+Q 直接通知桥接暂停，不需要网页配对码；Ctrl+Alt+F9 作为备用组合。", "Ctrl+Alt+Q tells the bridge to pause without needing the page token; Ctrl+Alt+F9 is the fallback chord."),
      meta: "Ctrl+Alt+Q",
      meter: "ok",
    },
    {
      iconName: "clock",
      title: L("心跳看门狗", "Heartbeat watchdog"),
      body: L("页面每 0.6 秒发一次心跳；超过 1.9 秒未收到，桥接自行停止移动。", "The page sends a heartbeat every 0.6 s; after 1.9 s without one, the bridge stops moving."),
      meta: "1.9 s",
      meter: "ok",
    },
  ];
  return h(
    "section",
    { class: "safety-section" },
    h(
      "div",
      { class: "wrap" },
      h(
        "div",
        { class: "section-head reveal" },
        h(
          "div",
          {},
          h("span", { class: "eyebrow", text: L("安全不是一句免责声明", "Safety is not a disclaimer") }),
          h("h2", { text: L("六道闸，默认站在“不动”这一侧。", "Six gates, defaulting to “do not move”.") }),
          h("p", {
            class: "lede",
            text: L(
              "这些机制不是装饰：任意一条触发，光标都会停住。我们宁可让控制显得“迟钝”，也不让它变成不可预测的输入设备。",
              "These are not decorations: if any one triggers, the cursor stops. We would rather feel sluggish than become an unpredictable input device."
            ),
          })
        )
      ),
      h(
        "div",
        { class: "safety-grid" },
        ...cards.map((c, i) =>
          h(
            "article",
            { class: `safety-card reveal reveal-delay-${(i % 3) + 1}` },
            h("div", { class: "safety-top" }, h("span", { class: "dot brand" }), icon(c.iconName, 20)),
            h("h3", { text: c.title }),
            h("p", { text: c.body }),
            h("div", { class: `meter ${c.meter}` }, h("span", { style: { width: "100%" } })),
            h("div", { class: "mono", text: c.meta })
          )
        )
      )
    )
  );
}

export function mount(root) {
  const page = h("div", { class: "home-page" });
  heroEl = hero();
  page.appendChild(heroEl);
  slotEl = h("div", { id: "onboarding-slot", class: "wrap" });
  page.appendChild(slotEl);
  renderOnboarding();
  page.appendChild(statusCard());
  const details = h("details", { class: "fold-card home-details", "data-disclosure": "home-details" },
    h("summary", {}, L("技术与安全详情", "Technical and safety details"), h("span", { class: "fold-hint" }, icon("info", 16), L("按需展开", "Expand when needed"))),
    h("div", { class: "fold-body" }, judgePath(), who(), flow(), safety(), signBand())
  );
  page.appendChild(details);
  root.appendChild(page);
  return () => {};
}