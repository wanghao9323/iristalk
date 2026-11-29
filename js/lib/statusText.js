/* Plain-language state explanation. Pure; no storage, no DOM. */

export function describeState({ route = "home", camera = "idle", calibration = "none", bridge = "offline", safety = "off", hidden = false } = {}) {
  if (hidden) return { tone: "warn", zh: "页面不可见，摄像头与动画已暂停。回到本页即恢复。", en: "Page hidden; camera and animation are paused. Return to resume." };
  if (camera === "error") return { tone: "danger", zh: "摄像头启动失败。请检查权限或是否被其他程序占用，然后重试。", en: "Camera failed. Check permission or another app using it, then retry." };
  if (camera === "ended") return { tone: "warn", zh: "摄像头连接已断开。请重新启动摄像头。", en: "Camera disconnected. Start it again." };
  if (camera === "starting" || camera === "busy") return { tone: "busy", zh: "摄像头正在启动，请稍候。", en: "Camera is starting; please wait." };
  if (route === "desktop" && camera === "ready" && calibration === "none") return { tone: "warn", zh: "摄像头就绪，尚未校准。下一步：全屏校准。", en: "Camera ready, not calibrated. Next: fullscreen calibration." };
  if (route === "desktop" && calibration === "drift") return { tone: "warn", zh: "校准可能已漂移。建议重新校准，或先做 5 点精度测试。", en: "Calibration may have drifted. Recalibrate or run the 5-point test." };
  if (route === "sign" && camera === "ready") return { tone: "ok", zh: "手部识别就绪。做出通用手势，或先教一个自己的词。", en: "Hand tracking ready. Make a universal gesture or teach your own sign." };
  if (camera === "ready" && bridge === "control" && safety === "armed") return { tone: "warn", zh: "桥接控制中，点击已解锁。请确认目标后再停留。", en: "Bridge control active, clicks armed. Confirm the target before dwelling." };
  if (camera === "ready") return { tone: "ok", zh: "画面就绪。看准目标并停留即可选择。", en: "Signal ready. Look at a target and dwell to select." };
  if (route === "workspace") return { tone: "idle", zh: "本页不需要摄像头。选短语组成一句话，再交给本机语音读出。", en: "No camera needed here. Build a sentence from phrases and let the on-device voice speak it." };
  if (route === "demo") return { tone: "idle", zh: "这是鼠标替身演示，跑的是同一套停留逻辑。停住 0.9 秒即完成一次选择。", en: "This is a mouse surrogate running the same dwell logic. Hold for 0.9s to select." };
  return { tone: "idle", zh: "尚未启动摄像头。先跑 60 秒体验，或打开短语沟通。", en: "Camera is off. Try the 60-second demo or open the phrase board." };
}