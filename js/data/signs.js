/* Sign content.

   Two honest layers:
   1. QUICK_GESTURES — universal hand shapes recognised by rules, no teaching.
   2. SIGN_WORDS — a personal vocabulary. The app ships suggested Chinese
      Sign Language words and their descriptions, but every template is
      recorded by the user: sign languages vary by region, school and person.
   This is not a full CSL translator and does not claim to be one. */

export const QUICK_GESTURES = [
  {
    id: "open",
    rule: "open",
    zh: "张开手掌",
    en: "Open palm",
    phraseZh: "你好",
    phraseEn: "Hello.",
    howZh: "五指自然张开，掌心朝向镜头。",
    howEn: "Open all five fingers, palm towards the camera.",
    icon: "hand",
  },
  {
    id: "fist",
    rule: "fist",
    zh: "握拳",
    en: "Fist",
    phraseZh: "我需要帮助",
    phraseEn: "I need help.",
    howZh: "四指握起，拇指贴住食指。",
    howEn: "Curl the fingers in; thumb against the index finger.",
    icon: "help",
  },
  {
    id: "point",
    rule: "point",
    zh: "食指指出",
    en: "Point",
    phraseZh: "请看一下这边",
    phraseEn: "Please look over here.",
    howZh: "只伸出食指，其余三指握起。",
    howEn: "Extend the index finger only; curl the rest.",
    icon: "arrow",
  },
  {
    id: "thumb",
    rule: "thumb",
    zh: "竖大拇指",
    en: "Thumbs up",
    phraseZh: "好的，谢谢",
    phraseEn: "Okay, thank you.",
    howZh: "拇指竖起，其余四指握起。",
    howEn: "Thumb up; the other four fingers curled.",
    icon: "check",
  },
  {
    id: "ok",
    rule: "ok",
    zh: "OK 手势",
    en: "OK sign",
    phraseZh: "我同意",
    phraseEn: "I agree.",
    howZh: "拇指和食指相触成圈，其余三指伸出。",
    howEn: "Thumb and index form a circle; the other three fingers extend.",
    icon: "sparkles",
  },
  {
    id: "victory",
    rule: "victory",
    zh: "伸出两指",
    en: "Two fingers",
    phraseZh: "再见",
    phraseEn: "Goodbye.",
    howZh: "食指和中指伸出，其余两指握起。",
    howEn: "Index and middle fingers up; the other two curled.",
    icon: "wave",
  },
];

export const QUICK_BY_ID = Object.fromEntries(QUICK_GESTURES.map((g) => [g.id, g]));

export const SIGN_WORDS = [
  { id: "sign-water", zh: "喝水", en: "Water", cat: "life", hintZh: "手握杯状，抬到嘴边；保持约 1 秒。", hintEn: "Shape a cup and bring it to your mouth; hold for about a second." },
  { id: "sign-food", zh: "吃饭", en: "Food", cat: "life", hintZh: "手指并拢，手心向上，靠近嘴边。", hintEn: "Fingers together, palm up, near your mouth." },
  { id: "sign-rest", zh: "休息", en: "Rest", cat: "life", hintZh: "双手交叠或一手放在胸口，放松。", hintEn: "Hands stacked, or one hand on your chest, relaxed." },
  { id: "sign-toilet", zh: "洗手间", en: "Restroom", cat: "life", hintZh: "食指与中指并拢伸出，轻摆一下。", hintEn: "Two fingers together, small side-to-side movement." },
  { id: "sign-medicine", zh: "吃药", en: "Medicine", cat: "body", hintZh: "指尖捏起，像取药放进嘴里。", hintEn: "Pinch fingers as if taking a pill to your mouth." },
  { id: "sign-pain", zh: "疼痛", en: "Pain", cat: "body", hintZh: "食指指向不舒服的位置，眉头收紧。", hintEn: "Point at the painful spot, brow tightened." },
  { id: "sign-cold", zh: "冷", en: "Cold", cat: "body", hintZh: "双臂或双手抱紧自己。", hintEn: "Hug yourself with both arms or hands." },
  { id: "sign-hot", zh: "热", en: "Hot", cat: "body", hintZh: "手掌在脸侧扇动。", hintEn: "Fan your palm beside your face." },
  { id: "sign-tired", zh: "累了", en: "Tired", cat: "body", hintZh: "手背贴近额头或肩膀下垂。", hintEn: "Back of the hand to your forehead, or shoulders dropped." },
  { id: "sign-help", zh: "帮助", en: "Help", cat: "social", hintZh: "一手握拳，另一手托住并向上抬。", hintEn: "One fist supported by the other palm, lifted." },
  { id: "sign-thanks", zh: "谢谢", en: "Thank you", cat: "social", hintZh: "拇指竖起，放在胸前或下巴前。", hintEn: "Thumb up at your chest or chin." },
  { id: "sign-no", zh: "不要", en: "No", cat: "social", hintZh: "食指左右摆动，或掌心朝外推开。", hintEn: "Index finger wags, or palm pushes outward." },
  { id: "sign-wait", zh: "等一下", en: "Wait", cat: "social", hintZh: "手掌抬起，掌心朝前。", hintEn: "Raise a palm, facing forward." },
  { id: "sign-family", zh: "家人", en: "Family", cat: "social", hintZh: "双手在胸前围成一个圈。", hintEn: "Both hands form a circle at your chest." },
  { id: "sign-phone", zh: "手机", en: "Phone", cat: "daily", hintZh: "拇指和小指伸出，贴近耳边。", hintEn: "Thumb and pinky out, hand by your ear." },
  { id: "sign-sleep", zh: "睡觉", en: "Sleep", cat: "daily", hintZh: "双手合十贴在脸侧，头微微倾斜。", hintEn: "Palms together by your cheek, head tilted." },
  { id: "sign-home", zh: "回家", en: "Home", cat: "daily", hintZh: "双手指尖相触，形成屋顶形状。", hintEn: "Fingertips meet to form a roof." },
  { id: "sign-doctor", zh: "医生", en: "Doctor", cat: "emergency", hintZh: "食指和中指轻按另一手腕。", hintEn: "Two fingers press the inside of the other wrist." },
];

export const SIGN_BY_ID = Object.fromEntries(SIGN_WORDS.map((w) => [w.id, w]));
