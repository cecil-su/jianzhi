// Offline experiment only. The ranker never sees case IDs, answers, grant
// metadata or other questions. No vocabulary is learned from the test batch.
import { normalize } from "@jianzhi/protocol";

const equivalents = [
  [/上班|通勤/g, "通勤"], [/下厨|做菜|做饭/g, "做饭"], [/单车|自行车/g, "自行车"],
  [/公交车|公共汽车|公交/g, "公交"], [/地铁|地下铁/g, "地铁"],
  [/午餐|午饭/g, "午饭"], [/晚餐|晚饭/g, "晚饭"], [/早餐|早饭/g, "早饭"],
  [/偏好|喜欢|习惯/g, "偏好"], [/储存|收纳|存放/g, "存放"], [/购入|购买|买下/g, "购买"],
  [/预订|预定|预约/g, "预订"], [/更换|替换|换成/g, "更换"], [/浇水|补水/g, "浇水"],
];

function fold(text, expand) {
  let value = normalize(text);
  if (expand) for (const [pattern, term] of equivalents) value = value.replace(pattern, term);
  return value;
}

const intent = /翻译|翻成|译成|改写|造句|拼音|几个字|怎么读|什么意思|是什么意[思义]|有什么关系|科普|定义|原理|一般来说/;
const fictional = /虚构|虚拟|假设|假想|示例|小说里|角色设定/;
const contexts = [
  /家里|在家|我家|家中|家用/, /公司|单位|办公[室楼]|工位|工作用/,
  /社区|工坊|社团/, /项目|团队|小组/, /学校|教室|校内/, /旅行|旅游|出差/,
];
const people = [
  /妈妈|母亲|我妈/, /爸爸|父亲|我爸/, /孩子/, /女儿/, /儿子/, /同事/, /朋友|好友/,
  /室友|舍友/, /姐姐|我姐/, /妹妹|我妹/, /哥哥|我哥/, /弟弟|我弟/,
];
const oneOff = [
  /今天|今日|今晚|今早/, /明天|明日|明早|明晚/, /昨天|昨日|昨晚/,
  /上周|上星期/, /这周|本周|这星期/, /下周|下星期/, /本月|这个月/, /下月|下个月/,
  /上次|上回/, /这次|这回|本次/, /临时|仅限|只限/,
];
const periods = [...oneOff, /工作日/, /周末|双休日/];
const former = /以前|之前|原先|曾经|过去|上次|上回|去年|上周|昨天|上个?月/;
const habitual = /平常|平时|一般|通常|惯例|每周|每次|日常|常规/;
const weekdays = text => text.match(/(?:周|星期|礼拜)([一二三四五六日天])/)?.[1].replace("天", "日");

function compatible(query, text) {
  if (intent.test(query) || fictional.test(text)) return false;
  if (contexts.some(pattern => pattern.test(query) && !pattern.test(text))) return false;
  if (people.some(pattern => pattern.test(query) !== pattern.test(text))) return false;
  if (former.test(query) !== former.test(text)) return false;
  if (periods.some(pattern => pattern.test(query) && !pattern.test(text))) return false;
  if (habitual.test(query) && oneOff.some(pattern => pattern.test(text))) return false;
  if (/现在|目前/.test(query) && /明天|下周|下个月|下月/.test(text)) return false;
  if (!former.test(query) && /已归还|还了|已取消|已结束|已过期|不再|作废/.test(text)) return false;
  const day = weekdays(query);
  return !day || day === weekdays(text);
}

// Split before making bigrams so removing a particle cannot manufacture
// adjacency. Keep a short literal query such as “周末” usable on its own.
function terms(query) {
  const parts = query.split(/什么时候|啥时候|什么|为什么|为啥|怎么|如何|哪里|在哪|哪[个边天里儿种次]|哪|几点|多少|多[大久长远]|来着|记得|请问|帮我|告诉我|平时|通常|现在|目前|今天|这周|我家|家里|我的|自己|方式|地点|时间|位置|[我你他她这那的了是在把给该要吗呢啊呀]|[^\p{L}\p{N}]+/u);
  const pairs = new Set();
  for (const part of parts) {
    const chars = [...part];
    for (let i = 1; i < chars.length; i++) pairs.add(chars[i - 1] + chars[i]);
  }
  return pairs;
}

function choose(query, passages, expand, check) {
  const raw = normalize(query);
  const q = fold(query, expand);
  const pairs = terms(q);
  const threshold = Math.max(1, Math.ceil(pairs.size / 3));
  let best = 0, choice = null;
  for (const { text, evidence } of passages) {
    if (check && !compatible(raw, normalize(text))) continue;
    const body = fold(text, expand);
    const count = [...pairs].filter(term => body.includes(term)).length;
    const score = body.includes(q) ? pairs.size + 1 : count;
    if (score < threshold || score < best) continue;
    const bytes = Buffer.byteLength(text);
    choice = score === best || bytes > 4096 ? null : { evidence, bytes };
    best = score;
  }
  return choice;
}

export function rank(query, passages) {
  return {
    ranked: choose(query, passages, true, false),
    checked: choose(query, passages, false, true),
    combined: choose(query, passages, true, true),
  };
}
