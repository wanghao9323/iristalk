/* Setup, safety and honest limitations. This page is the contract. */

import { h, icon } from "../lib/dom.js";
import { L } from "../lib/i18n.js";
import { storageSummary, clearCalibration, setBridgeToken } from "../lib/store.js";
import { toast, confirmDialog } from "../lib/dom.js";
import { isSpeechSupported, getTtsStatus } from "../lib/tts.js";
import { updateSpine } from "../lib/spine.js";

const SECTIONS = [
  { id: "quick", zh: "快速开始", en: "Quick start" },
  { id: "camera", zh: "摄像头与校准", en: "Camera & calibration" },
  { id: "desktop", zh: "桌面桥接", en: "Desktop bridge" },
  { id: "safety", zh: "安全与急停", en: "Safety & stop" },
  { id: "privacy", zh: "隐私", en: "Privacy" },
  { id: "trouble", zh: "故障排查", en: "Troubleshooting" },
  { id: "limits", zh: "能力边界", en: "Limitations" },
  { id: "keyboard", zh: "键盘与无障碍", en: "Keyboard & accessibility" },
];

function section(id, title, ...children) {
  return h(
    "section",
    { class: "help-section", id: `help-${id}` },
    h("h2", { text: title }),
    ...children
  );
}

function note(iconName, text, tone = "") {
  return h("div", { class: `note ${tone}`.trim() }, icon(iconName, 18), h("span", { text }));
}

function step(num, title, body) {
  return h(
    "div",
    { class: "step-card" },
    h(
      "div",
      { class: "step-head" },
      h("span", { class: "step-num", text: String(num).padStart(2, "0") }),
      h("div", { class: "step-head-copy" }, h("h3", { text: title }), h("p", { text: body }))
    )
  );
}

export function mount(root) {
  const page = h("div", { class: "wrap" });
  page.appendChild(
    h(
      "div",
      { class: "page-head" },
      h(
        "div",
        { class: "page-head-main" },
        h("nav", { class: "crumbs", "aria-label": "Breadcrumb" }, h("a", { href: "#/", text: L("首页", "Home") }), h("span", { text: "/" }), h("span", { text: L("使用与安全", "Setup & safety") })),
        h("h1", { text: L("使用与安全", "Setup & safety") }),
        h("p", {
          class: "lede",
          text: L(
            "先让网页模式跑通，再考虑桌面桥接。这里写清楚每一步、每个安全闸，以及这套工具做不到什么。",
            "Get web mode working first, then consider the desktop bridge. This page spells out every step, every safety gate, and what this tool cannot do."
          ),
        })
      ),
      h("div", { class: "page-actions" },
        h("a", { class: "btn btn-outline", href: "#/workspace" }, icon("mic", 16), L("短语沟通", "Phrases")),
        h("a", { class: "btn btn-primary", href: "#/desktop" }, icon("crosshair", 16), L("桌面控制", "Desktop control"))
      )
    )
  );
  page.appendChild(h("p", { class: "state-line", dataset: { tone: "ok" } }, icon("shield", 16), h("span", { text: L("安全契约：点击默认关闭、急停与看门狗始终可用；本页不读取摄像头。", "Safety contract: clicks off by default, stop and watchdog always available; this page reads no camera.") })));
  updateSpine({
    camera: { tone: "quiet", label: L("不读取", "Not read"), value: L("文档", "Docs") },
    calibration: { tone: "quiet", label: L("见桌面页", "See desktop"), value: L("9/16 点", "9/16-pt") },
    dwell: { tone: "quiet", label: L("见桌面页", "See desktop"), value: L("可调", "Adjustable") },
    bridge: { tone: "quiet", label: L("仅本机", "Local only"), value: "127.0.0.1" },
    safety: { tone: "ok", label: L("急停可用", "Stop ready"), value: "Ctrl+Alt+Q" },
  });

  const layout = h("div", { class: "help-layout" });
  const toc = h("nav", { class: "help-toc", "aria-label": L("本页目录", "On this page") });
  toc.appendChild(h("h3", { text: L("本页目录", "On this page") }));
  for (const item of SECTIONS) {
    toc.appendChild(
      h("a", {
        href: `#help-${item.id}`,
        text: document.documentElement.lang === "en" ? item.en : item.zh,
      })
    );
  }
  layout.appendChild(toc);

  const content = h("div", { class: "help-content" });

  content.appendChild(
    section(
      "quick",
      L("五分钟内跑通网页模式", "Web mode in five minutes"),
      h("p", { class: "muted", text: L("网页模式不需要 Python，也不需要桌面权限。它只在本页移动“视线幽灵”和选择短语。", "Web mode needs no Python and no desktop permissions. It moves a gaze ghost inside this page and selects phrases.") }),
      h(
        "div",
        { class: "help-step-list" },
        step(1, L("用本机地址打开", "Open from a local address"), L("运行 start_site.bat，或执行 python serve.py，然后访问 http://127.0.0.1:8899。不要用 file://。", "Run start_site.bat, or python serve.py, then open http://127.0.0.1:8899. Do not use file://.")),
        step(2, L("允许摄像头", "Allow the camera"), L("只有点击“启动摄像头”后才会请求权限。画面只在浏览器内推理，不上传。", "Permission is requested only after you press Start camera. Frames are inferred in the browser and never uploaded.")),
        step(3, L("选择输入方式", "Choose an input mode"), L("优先试“瞳孔 + 头部”。如果戴眼镜或光线不足，改用“头部控制”。", "Try Pupil + head first. With glasses or low light, switch to Head control.")),
        step(4, L("全屏校准", "Calibrate in fullscreen"), L("桌面模式必须全屏校准整块显示器。网页模式只需校准浏览器窗口。", "Desktop mode requires fullscreen calibration of the whole display. Web mode only needs the browser viewport.")),
        step(5, L("先移动，后点击", "Move first, click later"), L("先保持“只移动”，确认光标跟随稳定；再单独解锁点击，并设置较短租约。", "Stay in move-only until the pointer is stable. Then arm clicks separately with a short lease."))
      ),
      note("warn", L("不要在校准时眯眼或转头看屏幕边缘——请用平常的坐姿和自然的视线，这样模型学到的才是真实使用状态。", "Do not squint or turn your head toward the edges during calibration. Use your normal posture and natural gaze so the model learns how you actually sit."), "note-warn")
    )
  );

  content.appendChild(
    section(
      "camera",
      L("摄像头、光线与校准", "Camera, light and calibration"),
      h("p", { text: L("校准用监督式岭回归，并给出留一交叉验证误差。这个分数是当次会话的估计，不是长期保证。", "Calibration uses supervised ridge regression and reports leave-one-out error. That score estimates this session; it is not a long-term guarantee.") }),
      h(
        "div",
        { class: "grid-2" },
        h("div", { class: "help-card" },
          h("h3", {}, icon("camera", 18), L("摆放", "Placement")),
          h("ul", {},
            h("li", { text: L("摄像头与眼睛齐平，距离约 50–70 厘米。", "Camera level with your eyes, about 50–70 cm away.") }),
            h("li", { text: L("光源在脸前，不要背对窗户。", "Light in front of your face; avoid sitting with a window behind you.") }),
            h("li", { text: L("画面中只保留一张脸，避免旁人走动。", "Keep one face in frame; avoid people walking behind you.") })
          )
        ),
        h("div", { class: "help-card" },
          h("h3", {}, icon("target", 18), L("校准", "Calibration")),
          h("ul", {},
            h("li", { text: L("9 点用于快速试用，16 点用于长时间使用。", "9 points for a quick trial; 16 points for longer sessions.") }),
            h("li", { text: L("每个点保持自然注视，不要刻意瞪大或眯眼。", "Hold a natural gaze at each point; do not stare wide-eyed or squint.") }),
            h("li", { text: L("校准后先做精度测试，再决定是否启用点击。", "Run the precision test before enabling clicks.") })
          )
        )
      ),
      note("info", L("评分“可用”只代表当次留一误差较小。姿势、距离、眼镜或光线变化后，请重新校准；页面在特征持续越界时会主动锁定并要求校准。", "A “Usable” grade only means the leave-one-out error was small for that session. Recalibrate after changes in posture, distance, glasses or lighting. The page locks itself and asks for recalibration if features stay outside the envelope."))
    )
  );

  content.appendChild(
    section(
      "desktop",
      L("桌面桥接（Windows）", "Desktop bridge (Windows)"),
      h("p", { text: L("桥接是一个仅用 Python 标准库的小程序，只监听 127.0.0.1:8898。它移动系统光标、发送左键单击，并在你单独确认后通过短文字租约向当前聚焦窗口模拟键盘输入；不读取屏幕内容。", "The bridge is a small Python standard-library program listening only on 127.0.0.1:8898. It moves the system cursor, sends left clicks, and can simulate typing into the focused window only after separate confirmation under a short text lease. It reads no screen content.") }),
      h(
        "div",
        { class: "grid-2" },
        h("div", { class: "help-card" },
          h("h3", {}, icon("download", 18), L("安装", "Install")),
          h("ol", {},
            h("li", { text: L("下载 iristalk-bridge.zip 并解压到一个固定目录；完整项目可直接使用根目录的 start_all.bat。", "Download iristalk-bridge.zip and extract it to a stable folder; the full project includes start_all.bat in its root.") }),
            h("li", { text: L("确认已安装 Python 3.8+。", "Make sure Python 3.8+ is installed.") }),
            h("li", { text: L("双击 start_all.bat。启动器会等待桥接就绪，并自动打开桌面控制台。", "Double-click start_all.bat. The launcher waits for the bridge and opens the desktop console.") }),
            h("li", { text: L("点击“一键连接桌面”。页面会自动配对并准备点击、文字均关闭的安全会话。", "Click Connect desktop in one click. The page pairs automatically and prepares a safe session with clicks and typing off.") }),
            h("li", { text: L("只有在自动配对不可用时，才展开“手动配对”作为高级回退。", "Open Manual pairing as an advanced fallback only when automatic pairing is unavailable.") })
          ),
          h("a", { class: "btn btn-outline", href: "./download/iristalk-bridge.zip", download: "iristalk-bridge.zip" }, icon("download", 16), L("下载桥接包", "Download bridge"))
        ),
        h("div", { class: "help-card" },
          h("h3", {}, icon("shield", 18), L("它拒绝什么", "What it refuses")),
          h("ul", {},
            h("li", { text: L("非白名单 Origin（默认只允许 127.0.0.1:8899 / localhost:8899）。", "Non-allowlisted origins (by default only 127.0.0.1:8899 / localhost:8899).") }),
            h("li", { text: L("没有配对码的移动与点击请求。", "Move and click requests without the pairing code.") }),
            h("li", { text: L("未确认、未解锁、没有全局热键时的点击。", "Clicks without confirmation, arming, and a working global hotkey.") }),
            h("li", { text: L("超过速度上限、点击冷却或频率上限的请求。", "Requests beyond the speed cap, click cooldown or rate limit.") }),
            h("li", { text: L("任何未单独解锁的文字输入，以及滚动、右键或拖拽注入。", "Typing without its separate lease, or any scroll, right-click or drag injection.") })
          )
        )
      ),
      note("warn", L("HTTPS 页面不能访问 http://127.0.0.1 的桥接，这是浏览器的混合内容与私有网络访问限制。桌面控制只在本机 http://127.0.0.1:8899 可用；部署到公网后，请只使用短语、本机语音和网页内视线。", "An HTTPS page cannot call the http://127.0.0.1 bridge; browsers enforce mixed content and Private Network Access rules. Desktop control works only from http://127.0.0.1:8899 on this machine. On a public deployment, use phrases, on-device speech and in-page gaze only."), "note-warn")
    )
  );

  content.appendChild(
    section(
      "safety",
      L("安全闸与急停", "Safety gates and emergency stop"),
      h("table", { class: "shortcut-table" },
        h("thead", {}, h("tr", {}, h("th", { text: L("机制", "Mechanism") }), h("th", { text: L("行为", "Behaviour") }), h("th", { text: L("默认", "Default") }))),
        h(
          "tbody",
          {},
          h("tr", {}, h("td", { text: L("点击", "Clicks") }), h("td", { text: L("移动可以默认开启；单击必须单独解锁，租约约 3 分钟。", "Movement can start immediately; clicks must be armed separately with a ~3 minute lease.") }), h("td", { class: "mono", text: "OFF" })),
          h("tr", {}, h("td", { text: L("文字输入", "Typing") }), h("td", { text: L("需单独确认、活动会话与 45 秒租约；只发送可打印字符与换行。", "Requires separate confirmation, an active session and a 45-second lease; sends printable characters and newlines only.") }), h("td", { class: "mono", text: "OFF" })),
          h("tr", {}, h("td", { text: L("眨眼 / 失去人脸", "Blink / face lost") }), h("td", { text: L("立即冻结，不累积停留；恢复后重新计时。", "Freeze immediately; dwell does not accumulate; restart after recovery.") }), h("td", { class: "mono", text: "ON" })),
          h("tr", {}, h("td", { text: L("特征越界", "Feature drift") }), h("td", { text: L("持续越界 0.5 秒即锁定，要求重新校准。", "Lock after 0.5 s outside the envelope and request recalibration.") }), h("td", { class: "mono", text: "ON" })),
          h("tr", {}, h("td", { text: L("速度上限", "Speed cap") }), h("td", { text: L("页面与桥接各自限速，桥接上限 6000 px/s。", "The page and bridge each cap speed; the bridge cap is 6000 px/s.") }), h("td", { class: "mono", text: "ON" })),
          h("tr", {}, h("td", { text: L("心跳", "Heartbeat") }), h("td", { text: L("页面每 0.6 秒一次；1.9 秒没有心跳，桥接停止移动。", "Every 0.6 s from the page; after 1.9 s without one the bridge stops.") }), h("td", { class: "mono", text: "ON" })),
          h("tr", {}, h("td", { text: L("全局急停", "Global stop") }), h("td", { text: L("Ctrl+Alt+Q；备用 Ctrl+Alt+F9。急停不需要页面配对码。", "Ctrl+Alt+Q; fallback Ctrl+Alt+F9. It does not need the page pairing code.") }), h("td", { class: "mono", text: "HOTKEY" }))
        )
      ),
      note("danger", L("如果光标失控：先按 Ctrl+Alt+Q，或点击页面上的“立即停止”。仍无效时直接关闭桥接窗口或注销系统。不要靠反复点击页面来“抢回”控制。", "If the cursor runs away: press Ctrl+Alt+Q or the page's Stop now button. If that fails, close the bridge window or sign out. Do not try to win control back by clicking repeatedly."), "note-danger")
    )
  );

  content.appendChild(
    section(
      "privacy",
      L("隐私说明", "Privacy"),
      h("p", { text: L("页面没有账号、没有分析脚本、没有远程模型。摄像头帧只在浏览器内存中交给本地 MediaPipe 推理；校准模型保存在 localStorage。", "The page has no accounts, no analytics and no remote models. Camera frames are passed to local MediaPipe inference in browser memory; calibration is stored in localStorage.") }),
      h(
        "ul",
        {},
        h("li", { text: L("本地存储键：oh.v2.*。可在下方一键清除校准与配对码。", "Local storage keys: oh.v2.*. You can clear calibration and the pairing code below.") }),
        h("li", { text: L("桥接接收归一化坐标、点击事件与单独授权的短文字租约，不接收图像或关键点。", "The bridge receives normalized coordinates, click events and a separately authorized short text lease, never images or landmarks.") }),
        h("li", { text: L("语音由操作系统合成，不请求在线音色。", "Speech is synthesized by the operating system; no online voices are requested.") }),
        h("li", { text: L("本页没有“匿名上传”或“改进模型”之类的数据通道。", "There is no “anonymous upload” or “model improvement” data path.") })
      ),
      (() => {
        const summary = storageSummary();
        const card = h(
          "div",
          { class: "help-card" },
          h("h3", {}, icon("lock", 18), L("本机数据", "Local data")),
          h("p", { class: "small muted", text: L(`持久化存储：${summary.persistent ? "可用" : "不可用（仅本会话）"} · 收藏 ${summary.favorites} 条 · 校准：${summary.calibration ? "已保存" : "无"} · 配对码：${summary.bridgeToken ? "已保存" : "无"}`, `Persistent storage: ${summary.persistent ? "available" : "unavailable (session only)"} · ${summary.favorites} favourites · calibration: ${summary.calibration ? "saved" : "none"} · pairing code: ${summary.bridgeToken ? "saved" : "none"}`) }),
          h(
            "div",
            { class: "row", style: { marginTop: "12px" } },
            h("button", {
              type: "button",
              class: "btn btn-sm btn-danger",
              onclick: () => {
                confirmDialog({
                  title: L("清除校准与配对码？", "Clear calibration and pairing code?"),
                  message: L("收藏和偏好会保留。清除后需要重新校准、重新配对。", "Favourites and preferences stay. You will need to recalibrate and re-pair."),
                  confirmLabel: L("清除", "Clear"),
                  tone: "danger",
                }).then((ok) => {
                  if (!ok) return;
                  clearCalibration();
                  setBridgeToken("");
                  toast(L("校准与配对码已清除。", "Calibration and pairing code cleared."), { type: "ok" });
                });
              },
            }, icon("trash", 16), L("清除校准与配对码", "Clear calibration & code")),
            h("span", { class: "hint", text: L("收藏与主题偏好不受影响。", "Favourites and theme preferences are unaffected.") })
          )
        );
        return card;
      })()
    )
  );

  content.appendChild(
    section(
      "trouble",
      L("故障排查", "Troubleshooting"),
      h(
        "div",
        { class: "faq-mini" },
        ...[
          {
            q: L("摄像头打不开 / 黑屏", "Camera will not open / black frame"),
            a: L("关闭会议软件、相机应用和浏览器其他标签页；检查 Windows 隐私设置中的摄像头权限；刷新页面后重试。如果仍失败，换一个 USB 端口或换摄像头。", "Close meeting apps, camera apps and other browser tabs. Check camera permission in Windows privacy settings, refresh, and retry. If it still fails, try another USB port or camera."),
          },
          {
            q: L("页面提示无法连接桥接", "Cannot reach the bridge"),
            a: L("确认桥接窗口仍在运行，端口 8898 未被占用，页面地址是 http://127.0.0.1:8899（不是 HTTPS、不是其他端口）。桥接默认只允许该来源。", "Confirm the bridge window is still running, port 8898 is free, and the page is http://127.0.0.1:8899 (not HTTPS, not another port). The bridge allows only that origin by default."),
          },
          {
            q: L("配对码在哪里？", "Where is the pairing code?"),
            a: L("正常使用不需要查看配对码：双击 start_all.bat，在桌面控制页点击“一键连接桌面”即可自动配对。只有自动配对失败时，才在“手动配对”中查看桥接目录下的 .bridge-token；不要截图分享，配对码相当于控制权限。", "You normally do not need the code: double-click start_all.bat and click Connect desktop in one click to pair automatically. Only if that fails, find .bridge-token in the bridge folder under Manual pairing. Never share a screenshot; the code grants control."),
          },
          {
            q: L("光标抖动或总是漂向边缘", "The pointer jitters or drifts to an edge"),
            a: L("先停下控制，重新校准。确认坐姿与校准时一致、摄像头没有移动、光线稳定。戴眼镜时可改用头部模式。校准评分“精度不足”时不要启用点击。", "Stop control and recalibrate. Keep the same posture, camera position and lighting. Try head mode with glasses. Do not enable clicks when the grade is “Not precise enough”."),
          },
          {
            q: L("没有中文语音", "No Chinese voice"),
            a: L("Windows 设置 → 时间和语言 → 语音，安装中文语音包；或在浏览器/系统里选择本地中文音色。页面只使用系统音色，不会下载在线语音。", "Windows Settings → Time & Language → Speech, install a Chinese voice pack, or choose a local Chinese voice in the system/browser. The page uses system voices only."),
          },
          {
            q: L("热键没有反应", "The hotkey does nothing"),
            a: L("检查 Ctrl+Alt+Q 是否被其他程序占用；桥接会尝试 Ctrl+Alt+F9。没有可用全局热键时，桥接会拒绝启用点击，这是故意的失败安全设计。", "Check whether another app owns Ctrl+Alt+Q; the bridge tries Ctrl+Alt+F9. Without a working global hotkey it refuses to enable clicks — that is intentional fail-safe behaviour."),
          },
        ].map((item) =>
          h("details", { class: "faq-item" }, h("summary", { text: item.q }), h("div", { class: "faq-body" }, h("p", { text: item.a })))
        )
      )
    )
  );

  content.appendChild(
    section(
      "limits",
      L("能力边界", "What this cannot do"),
      h("p", { text: L("我们宁愿在宣传页上显得保守，也不愿让使用者在真实场景里被误导。", "We would rather look conservative here than mislead someone in a real situation.") }),
      h(
        "ul",
        { class: "limit-list" },
        h("li", { text: L("不是医疗器械，不用于诊断、治疗、生命支持或急救分诊。", "Not a medical device; not for diagnosis, treatment, life support or triage.") }),
        h("li", { text: L("不能替代专用眼动仪。消费级摄像头的精度、延迟、漂移和抗遮挡能力都有限。", "Not a replacement for a dedicated eye tracker. Consumer cameras have limited accuracy, latency, drift and occlusion tolerance.") }),
        h("li", { text: L("不能保证对所有用户可用。眼球震颤、斜视、眼睑下垂、严重干眼、面部遮挡或某些药物影响都可能降低效果。", "Not guaranteed to work for every user. Nystagmus, strabismus, ptosis, severe dry eye, face coverings or some medications can reduce effectiveness.") }),
        h("li", { text: L("不能用于需要精确落点的任务，例如绘图、精细表格或手术界面。", "Not for tasks needing precise targeting, such as drawing, dense spreadsheets or surgical interfaces.") }),
        h("li", { text: L("桌面桥接目前仅支持 Windows，且必须从本机 HTTP 页面启动。", "The desktop bridge is Windows-only and must be started from a local HTTP page.") }),
        h("li", { text: L("没有云端同步、远程看护、自动紧急呼叫或医疗记录功能。", "No cloud sync, remote caregiving, automatic emergency calling or medical records.") })
      )
    )
  );

  content.appendChild(
    section(
      "keyboard",
      L("键盘与无障碍", "Keyboard & accessibility"),
      h("p", { text: L("所有功能都有非视线路径。页面支持 Tab 导航、可见焦点、Esc 关闭对话框，并尊重“减少动态效果”的系统设置。", "Every feature has a non-gaze path. The page supports Tab navigation, visible focus, Escape to close dialogs, and respects reduced-motion settings.") }),
      h(
        "div",
        { class: "grid-2" },
        h("div", { class: "help-card" },
          h("h3", {}, icon("keyboard", 18), L("常用操作", "Common actions")),
          h("table", { class: "shortcut-table" },
            h("tbody", {},
              h("tr", {}, h("td", { class: "mono", text: "Tab / Shift+Tab" }), h("td", { text: L("移动焦点", "Move focus") })),
              h("tr", {}, h("td", { class: "mono", text: "Enter / Space" }), h("td", { text: L("激活按钮或加入短语", "Activate a button or add a phrase") })),
              h("tr", {}, h("td", { class: "mono", text: "Esc" }), h("td", { text: L("关闭对话框或菜单", "Close a dialog or the menu") })),
              h("tr", {}, h("td", { class: "mono", text: "Ctrl+Alt+Q" }), h("td", { text: L("桥接级急停（全局）", "Bridge-level stop (global)") }))
            )
          )
        ),
        h("div", { class: "help-card" },
          h("h3", {}, icon("volume2", 18), L("语音状态", "Speech status")),
          h("p", { class: "small muted", text: isSpeechSupported() ? L(`系统语音可用，检测到 ${getTtsStatus().zhVoices.length} 个中文音色。`, `System speech is available; ${getTtsStatus().zhVoices.length} Chinese voices detected.`) : L("当前浏览器不支持语音合成，所有短语仍可复制到其他沟通工具。", "This browser lacks speech synthesis; phrases can still be copied into other communication tools.") }),
          h("p", { class: "small muted", text: L("语音、短语和视线是三条独立的路径：任何一条失效，都不应让使用者失去表达或停止控制的能力。", "Speech, phrases and gaze are three independent paths: failure in one should never remove the ability to express or to stop.") })
        )
      )
    )
  );

  layout.appendChild(content);
  page.appendChild(layout);
  root.appendChild(page);
  return () => {};
}