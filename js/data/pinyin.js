/* Offline pinyin → phrase lookup. Small, curated, zero network.
   This is deliberately not a full IME: rare words belong in letter mode. */

export const PINYIN = {
  nihao: ["你好"], nihaoma: ["你好吗"], xiexie: ["谢谢"], xiexiele: ["谢谢了"],
  zai: ["在", "再"], zaijian: ["再见"], qing: ["请"], qingwen: ["请问"],
  bang: ["帮", "帮忙"], bangmang: ["帮忙"], bangwo: ["帮我"], qingbang: ["请帮"],
  qingbangwo: ["请帮我"], qinggei: ["请给"], gei: ["给"],
  wo: ["我", "我们"], women: ["我们"], ni: ["你"], nin: ["您"], ta: ["他", "她", "它"],
  heshui: ["喝水"], wohe: ["我喝"], woxianghe: ["我想喝"], xianghe: ["想喝"],
  xiang: ["想"], yao: ["要", "药"], chi: ["吃"], fan: ["饭"], chifan: ["吃饭"],
  woxiangchi: ["我想吃"], woxiang: ["我想"], e: ["饿"], ke: ["渴", "可"], kouke: ["口渴"],
  leng: ["冷"], re: ["热"], teng: ["疼"], bu: ["不", "不舒服"], hao: ["好"],
  buhao: ["不好"], keyi: ["可以"], bukeyi: ["不可以"], dui: ["对"], cuo: ["错"],
  shide: ["是的"], bushi: ["不是"], haode: ["好的"], xing: ["行"], buxing: ["不行"],
  mama: ["妈妈"], baba: ["爸爸"], yisheng: ["医生"], jiaren: ["家人"], pengyou: ["朋友"],
  hushi: ["护士"], jingcha: ["警察"], jiuhuche: ["救护车"], dianhua: ["电话"],
  xinku: ["辛苦"], xin: ["心"], juede: ["觉得"], shufu: ["舒服"], bushufu: ["不舒服"],
  gaoxing: ["高兴"], nanguo: ["难过"], haipa: ["害怕"], jiaolv: ["焦虑"],
  lei: ["累"], kui: ["困"], shuijiao: ["睡觉"], shui: ["水", "睡"], qichuang: ["起床"],
  xizao: ["洗澡"], cesuo: ["厕所"], xishoujian: ["洗手间"], yiyuan: ["医院"],
  xuexiao: ["学校"], jia: ["家"], gongzuo: ["工作"], xuexi: ["学习"],
  xiangqu: ["想去"], xianghui: ["想回"], qu: ["去"], hui: ["回", "会"], lai: ["来"],
  jin: ["今天", "进"], ming: ["明天", "名"], mingtian: ["明天"], zuotian: ["昨天"],
  xianzai: ["现在"], yihui: ["一会儿"], deng: ["等", "灯"], dengyixia: ["等一下"],
  hen: ["很"], feichang: ["非常"], tai: ["太"], youdian: ["有点"],
  ting: ["听", "停"], shuo: ["说"], kan: ["看"], zou: ["走"], zuo: ["坐", "做"],
  qingzuo: ["请坐"], zhidao: ["知道"], buzhidao: ["不知道"], mingbai: ["明白"],
  zhen: ["真"], de: ["的"], le: ["了"], ma: ["吗"], ne: ["呢"], ba: ["吧"], a: ["啊"],
  meiguanxi: ["没关系"], duibuqi: ["对不起"], buhaoyisi: ["不好意思"],
  qingman: ["请慢"], qingshuo: ["请说"], qingzai: ["请再"], zaijiang: ["再讲"],
  man: ["慢"], yidian: ["一点"], dian: ["点"], kuai: ["快"],
  maifan: ["买饭"], kai: ["开", "打开"], guan: ["关", "关闭"],
  dakai: ["打开"], guanbi: ["关闭"], chuanghu: ["窗户"], diannao: ["电脑"],
  shouji: ["手机"], shu: ["书"], yifu: ["衣服"], maozi: ["帽子"], beizi: ["被子"],
  tanzi: ["毯子"], chiyao: ["吃药"], kou: ["口"],
  xiangshui: ["想睡"], xiangshang: ["想上"], fanshen: ["翻身"],
  touteng: ["头疼"], fashao: ["发烧"], kesou: ["咳嗽"],
  chuan: ["喘"], qichuan: ["气喘"], exin: ["恶心"], yun: ["晕"],
  shuai: ["摔"], daole: ["倒了"], liuxue: ["流血"], guomin: ["过敏"],
  jiu: ["救", "就"], jiujiu: ["救救"], jiujiuwo: ["救救我"],
  mang: ["忙", "帮"],
  zhongwen: ["中文"], yingwen: ["英文"], dazi: ["打字"], zimu: ["字母"],
  qingchongfu: ["请重复"], zaishuo: ["再说"], yi: ["一", "已"], ci: ["次"],
  chuqu: ["出去"], jinlai: ["进来"], zuoxia: ["坐下"], zhanqi: ["站起"],
  kunnan: ["困难"], xuyao: ["需要"], bangzhu: ["帮助"], qingbangzhu: ["请帮助"],
  mei: ["没", "每"], you: ["有", "又"], meiwen: ["没问题"], meishi: ["没事"],
  zhidaole: ["知道了"], mingbaile: ["明白了"],
};

const CONTEXT_SUFFIXES = ["", "wo", "de", "le", "ma"];

function uniq(list) {
  return [...new Set(list)];
}

/** Candidates for a pinyin buffer. Exact hits first, then prefixes (max 8). */
export function candidatesFor(buffer) {
  const q = String(buffer || "").toLowerCase().replace(/[^a-z]/g, "");
  if (!q) return [];
  const exact = PINYIN[q] || [];
  const prefixed = [];
  for (const key of Object.keys(PINYIN)) {
    if (key !== q && key.startsWith(q)) {
      for (const word of PINYIN[key]) prefixed.push(word);
    }
  }
  const fuzzy = [];
  if (!exact.length && prefixed.length === 0) {
    for (const suffix of CONTEXT_SUFFIXES) {
      const key = q + suffix;
      if (PINYIN[key]) fuzzy.push(...PINYIN[key]);
    }
  }
  return uniq([...exact, ...prefixed, ...fuzzy]).slice(0, 8);
}

export const PINYIN_KEY_HINT = "a b c d e f g h i j k l m n o p q r s t u v w x y z";