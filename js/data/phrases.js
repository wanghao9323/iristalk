/* Phrase catalogue: 7 categories × 16 phrases, rebuilt from the original product
   content. ids stay stable so favourites survive upgrades. */

export const CATEGORIES = [
  {
    id: "life",
    zh: "生活需求",
    en: "Daily needs",
    icon: "hand",
    zhDesc: "吃饭、喝水、休息这类每天都会用到的表达。",
    enDesc: "Everyday requests such as eating, drinking, resting.",
  },
  {
    id: "feeling",
    zh: "感受表达",
    en: "Feelings",
    icon: "heart",
    zhDesc: "让照护者知道你现在的感觉，而不必先解释。",
    enDesc: "Tell the people around you how you feel, without explaining first.",
  },
  {
    id: "social",
    zh: "社交回应",
    en: "Social",
    icon: "hand",
    zhDesc: "打招呼、道谢、拒绝，维持体面的日常互动。",
    enDesc: "Greetings, thanks and boundaries for everyday interaction.",
  },
  {
    id: "daily",
    zh: "日常对话",
    en: "Conversation",
    icon: "mic",
    zhDesc: "高频的短句，覆盖看护、访客与家庭的对话。",
    enDesc: "High-frequency lines for carers, visitors and family.",
  },
  {
    id: "body",
    zh: "身体状态",
    en: "Body",
    icon: "activity",
    zhDesc: "疼痛、冷热、麻木等需要被准确描述的身体信号。",
    enDesc: "Pain, temperature and numbness that need precise words.",
  },
  {
    id: "emergency",
    zh: "紧急求助",
    en: "Emergency",
    icon: "danger",
    zhDesc: "只在真实需要时使用；朗读前会再次确认。",
    enDesc: "For real emergencies only; requires confirmation before speaking.",
    critical: true,
  },
  {
    id: "study-work",
    zh: "学习工作",
    en: "Study & work",
    icon: "sparkles",
    zhDesc: "线上会议、课堂与协作场景中的表达。",
    enDesc: "Phrases for online meetings, classes and collaboration.",
  },
];

export const PHRASES = [
  // life
  { id: "life-water", cat: "life", zh: "我想喝水", en: "I would like some water." },
  { id: "life-food", cat: "life", zh: "我想吃饭", en: "I would like to eat." },
  { id: "life-toilet", cat: "life", zh: "我想去洗手间", en: "I need the restroom." },
  { id: "life-rest", cat: "life", zh: "我想休息一会儿", en: "I need to rest for a while." },
  { id: "life-bed", cat: "life", zh: "我想躺下", en: "I would like to lie down." },
  { id: "life-sit", cat: "life", zh: "请帮我调整坐姿", en: "Please help me adjust my posture." },
  { id: "life-blanket", cat: "life", zh: "请帮我拿一条毯子", en: "Please bring me a blanket." },
  { id: "life-light", cat: "life", zh: "请把灯调暗一点", en: "Please dim the light." },
  { id: "life-window", cat: "life", zh: "请打开窗户", en: "Please open the window." },
  { id: "life-phone", cat: "life", zh: "请把手机递给我", en: "Please hand me my phone." },
  { id: "life-charge", cat: "life", zh: "请帮我充电", en: "Please help me charge this." },
  { id: "life-medicine", cat: "life", zh: "该吃药了吗", en: "Is it time for my medicine?" },
  { id: "life-bath", cat: "life", zh: "我想洗漱", en: "I would like to wash up." },
  { id: "life-clothes", cat: "life", zh: "请帮我换件衣服", en: "Please help me change clothes." },
  { id: "life-clean", cat: "life", zh: "请帮我清理一下", en: "Please help me clean up." },
  { id: "life-alone", cat: "life", zh: "我想一个人待一会儿", en: "I would like some time alone." },

  // feeling
  { id: "feel-good", cat: "feeling", zh: "我现在感觉很好", en: "I feel good right now." },
  { id: "feel-bad", cat: "feeling", zh: "我现在不太舒服", en: "I am not feeling well." },
  { id: "feel-tired", cat: "feeling", zh: "我有点累", en: "I am a little tired." },
  { id: "feel-sleepy", cat: "feeling", zh: "我困了", en: "I am sleepy." },
  { id: "feel-anxious", cat: "feeling", zh: "我有点焦虑", en: "I feel anxious." },
  { id: "feel-sad", cat: "feeling", zh: "我有点难过", en: "I feel sad." },
  { id: "feel-calm", cat: "feeling", zh: "我现在很平静", en: "I feel calm." },
  { id: "feel-angry", cat: "feeling", zh: "我有点生气", en: "I am a little angry." },
  { id: "feel-scared", cat: "feeling", zh: "我有点害怕", en: "I feel scared." },
  { id: "feel-grateful", cat: "feeling", zh: "我很感激", en: "I am grateful." },
  { id: "feel-lonely", cat: "feeling", zh: "我有点孤单", en: "I feel lonely." },
  { id: "feel-hopeful", cat: "feeling", zh: "我对今天有期待", en: "I am looking forward to today." },
  { id: "feel-overwhelmed", cat: "feeling", zh: "信息太多，我需要慢一点", en: "Too much is happening; I need to slow down." },
  { id: "feel-heard", cat: "feeling", zh: "谢谢你听我说", en: "Thank you for listening." },
  { id: "feel-unsure", cat: "feeling", zh: "我还不确定", en: "I am not sure yet." },
  { id: "feel-better", cat: "feeling", zh: "我感觉好一些了", en: "I feel a bit better now." },

  // social
  { id: "social-hello", cat: "social", zh: "你好", en: "Hello." },
  { id: "social-thanks", cat: "social", zh: "谢谢", en: "Thank you." },
  { id: "social-please", cat: "social", zh: "请", en: "Please." },
  { id: "social-sorry", cat: "social", zh: "不好意思", en: "Excuse me / sorry." },
  { id: "social-yes", cat: "social", zh: "好的", en: "All right." },
  { id: "social-no", cat: "social", zh: "不用了，谢谢", en: "No, thank you." },
  { id: "social-wait", cat: "social", zh: "请稍等一下", en: "Just a moment, please." },
  { id: "social-again", cat: "social", zh: "请再说一遍", en: "Please say that again." },
  { id: "social-slow", cat: "social", zh: "请说慢一点", en: "Please speak more slowly." },
  { id: "social-understand", cat: "social", zh: "我明白了", en: "I understand." },
  { id: "social-not-understand", cat: "social", zh: "我没听清", en: "I did not catch that." },
  { id: "social-welcome", cat: "social", zh: "不客气", en: "You're welcome." },
  { id: "social-goodbye", cat: "social", zh: "再见", en: "Goodbye." },
  { id: "social-name", cat: "social", zh: "请告诉我你的名字", en: "Please tell me your name." },
  { id: "social-introduce", cat: "social", zh: "我想介绍一下自己", en: "I would like to introduce myself." },
  { id: "social-privacy", cat: "social", zh: "这件事我想私下说", en: "I would like to discuss this privately." },

  // daily
  { id: "daily-how", cat: "daily", zh: "今天怎么样", en: "How is today going?" },
  { id: "daily-help", cat: "daily", zh: "可以帮我一下吗", en: "Could you help me for a moment?" },
  { id: "daily-time", cat: "daily", zh: "现在几点了", en: "What time is it?" },
  { id: "daily-date", cat: "daily", zh: "今天几号", en: "What is today's date?" },
  { id: "daily-weather", cat: "daily", zh: "外面天气怎么样", en: "What is the weather like outside?" },
  { id: "daily-visitor", cat: "daily", zh: "有人在吗", en: "Is anyone there?" },
  { id: "daily-call", cat: "daily", zh: "请帮我打个电话", en: "Please help me make a call." },
  { id: "daily-message", cat: "daily", zh: "请帮我回个消息", en: "Please help me reply to a message." },
  { id: "daily-door", cat: "daily", zh: "请关上门", en: "Please close the door." },
  { id: "daily-quiet", cat: "daily", zh: "请安静一点", en: "Please keep it down." },
  { id: "daily-tv", cat: "daily", zh: "请把电视声音调小", en: "Please turn the TV down." },
  { id: "daily-music", cat: "daily", zh: "我想听点音乐", en: "I would like to listen to some music." },
  { id: "daily-family", cat: "daily", zh: "家人什么时候来", en: "When is my family coming?" },
  { id: "daily-doctor", cat: "daily", zh: "医生什么时候来", en: "When is the doctor coming?" },
  { id: "daily-plan", cat: "daily", zh: "我们今天的安排是什么", en: "What is the plan for today?" },
  { id: "daily-nothing", cat: "daily", zh: "暂时没有别的事", en: "Nothing else for now." },

  // body
  { id: "body-pain", cat: "body", zh: "我身上疼", en: "I am in pain." },
  { id: "body-headache", cat: "body", zh: "我头疼", en: "I have a headache." },
  { id: "body-chest", cat: "body", zh: "我胸口不舒服", en: "My chest feels uncomfortable." },
  { id: "body-breath", cat: "body", zh: "我有点喘不上气", en: "I am short of breath." },
  { id: "body-dizzy", cat: "body", zh: "我头晕", en: "I feel dizzy." },
  { id: "body-nausea", cat: "body", zh: "我有点恶心", en: "I feel nauseous." },
  { id: "body-cold", cat: "body", zh: "我有点冷", en: "I am cold." },
  { id: "body-hot", cat: "body", zh: "我有点热", en: "I am hot." },
  { id: "body-numb", cat: "body", zh: "我的手脚发麻", en: "My hands and feet feel numb." },
  { id: "body-itch", cat: "body", zh: "我身上痒", en: "I feel itchy." },
  { id: "body-thirsty", cat: "body", zh: "我口渴", en: "I am thirsty." },
  { id: "body-hungry", cat: "body", zh: "我饿了", en: "I am hungry." },
  { id: "body-sleep", cat: "body", zh: "我昨晚没睡好", en: "I did not sleep well last night." },
  { id: "body-eye", cat: "body", zh: "我眼睛不舒服", en: "My eyes feel uncomfortable." },
  { id: "body-pressure", cat: "body", zh: "请帮我翻个身", en: "Please help me change position." },
  { id: "body-better", cat: "body", zh: "疼痛缓解了一些", en: "The pain has eased a little." },

  // emergency
  { id: "emg-help", cat: "emergency", zh: "请立即来人帮我", en: "I need someone here right now." },
  { id: "emg-breath", cat: "emergency", zh: "我呼吸困难", en: "I am having trouble breathing." },
  { id: "emg-fall", cat: "emergency", zh: "我摔倒了，请扶我起来", en: "I have fallen; please help me up." },
  { id: "emg-chest", cat: "emergency", zh: "我胸口剧痛", en: "I have severe chest pain." },
  { id: "emg-bleed", cat: "emergency", zh: "我在流血", en: "I am bleeding." },
  { id: "emg-allergy", cat: "emergency", zh: "我可能过敏了", en: "I may be having an allergic reaction." },
  { id: "emg-medicine", cat: "emergency", zh: "我需要马上吃药", en: "I need my medicine immediately." },
  { id: "emg-call", cat: "emergency", zh: "请帮我叫救护车", en: "Please call an ambulance." },
  { id: "emg-family", cat: "emergency", zh: "请马上联系我的家人", en: "Please contact my family now." },
  { id: "emg-unwell", cat: "emergency", zh: "我感觉非常不舒服", en: "I feel very unwell." },
  { id: "emg-faint", cat: "emergency", zh: "我快要晕倒了", en: "I am about to faint." },
  { id: "emg-choke", cat: "emergency", zh: "我噎住了", en: "I am choking." },
  { id: "emg-lost", cat: "emergency", zh: "我迷路了", en: "I am lost." },
  { id: "emg-danger", cat: "emergency", zh: "这里有危险", en: "There is danger here." },
  { id: "emg-water", cat: "emergency", zh: "请给我一点水", en: "Please give me some water." },
  { id: "emg-thanks", cat: "emergency", zh: "我已经安全了，谢谢", en: "I am safe now, thank you." },

  // study-work
  { id: "work-late", cat: "study-work", zh: "我来晚了，抱歉", en: "Sorry I am late." },
  { id: "work-mute", cat: "study-work", zh: "请帮我打开麦克风", en: "Please help me unmute." },
  { id: "work-speak", cat: "study-work", zh: "我想发言", en: "I would like to speak." },
  { id: "work-repeat", cat: "study-work", zh: "请再说一次", en: "Could you repeat that?" },
  { id: "work-slide", cat: "study-work", zh: "请翻到下一页", en: "Please go to the next slide." },
  { id: "work-note", cat: "study-work", zh: "请帮我记一下", en: "Please take a note for me." },
  { id: "work-question", cat: "study-work", zh: "我有一个问题", en: "I have a question." },
  { id: "work-break", cat: "study-work", zh: "可以休息一下吗", en: "Could we take a short break?" },
  { id: "work-time", cat: "study-work", zh: "时间还够吗", en: "Do we have enough time?" },
  { id: "work-task", cat: "study-work", zh: "我的任务是什么", en: "What is my task?" },
  { id: "work-done", cat: "study-work", zh: "我完成了", en: "I have finished." },
  { id: "work-help", cat: "study-work", zh: "我需要一点帮助", en: "I need a little help." },
  { id: "work-slow", cat: "study-work", zh: "请放慢一点", en: "Please slow down." },
  { id: "work-email", cat: "study-work", zh: "请帮我发一封邮件", en: "Please help me send an email." },
  { id: "work-file", cat: "study-work", zh: "文件在哪里", en: "Where is the file?" },
  { id: "work-thanks", cat: "study-work", zh: "谢谢大家的配合", en: "Thank you all for your help." },
];

export function phraseById(id) {
  return PHRASES.find((p) => p.id === id) || null;
}

export function phrasesFor(category) {
  return PHRASES.filter((p) => p.cat === category);
}

export function searchPhrases(query, lang = "zh") {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return PHRASES;
  return PHRASES.filter((p) =>
    p.zh.toLowerCase().includes(q) ||
    p.en.toLowerCase().includes(q) ||
    p.id.includes(q)
  );
}

export function phraseText(p, lang) {
  return lang === "en" ? p.en : p.zh;
}