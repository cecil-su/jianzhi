// Second paired experiment. Keep the first ranker frozen. Each arm changes
// only the passages it may see, before ranking and tie handling.
import { normalize } from "@jianzhi/protocol";
import { rank } from "./retrieval-rank.mjs";

// Require an observable cue for explicitly requested fields. Neither a cue
// nor its absence proves the passage answers the question.
const attributes = [
  [/几[点时]|什么时刻/, /[0-9零一二两三四五六七八九十]+[点时:]|正午|午夜/],
  [/哪天|星期几|周几|几号|几月|日期|截止到|最晚什么时候/,
    /(?:周|星期|礼拜)[一二三四五六日天末]|[\d一二三四五六七八九十]+[年月号日天]|[今明昨前后]天|月底|月初|工作日/],
  [/多久|多长时间|几分钟|几小时/, /秒|分钟|小时|刻钟|半天|天|星期|周|个月|年/],
  [/多少钱|多少元|价格|价钱|花费|费用|多贵/, /元|块钱|[\d十百千]块|免费|￥|¥/],
  [/多少[个张本袋件次份只支颗瓶盒条]|几[个张本袋件次份只支颗瓶盒条]/, /[\d零一二两三四五六七八九十百千万半单双对]/],
  [/多长(?!时间)|多宽|多高|多远|长度|宽度/, /米|尺|寸|公里|[\d ](?:cm|mm|km|m)\b/],
  [/多重|重量|几斤|多少克/, /斤|克|磅|吨|[\d ]k?g\b/],
  [/什么色|什么颜色|啥颜色|哪种颜色/, /色|红|黄|绿|蓝|青|紫|白|黑|灰|棕|橙|粉/],
  [/为什么|为啥|什么原因|怎么会/, /因为|为了|所以|导致|以免|由于|怕|才|不想|担心|免得|原因/],
  [/在哪[里儿]?|放哪|搁哪|什么地方|位置|地点/, /[在到进放挂装搁收存摆贴寄藏住]|[里旁侧边层楼室厅柜架箱门站馆]/],
];

function supports(query, text) {
  return attributes.every(([question, cue]) => !question.test(query) || cue.test(text));
}

// Subject and recipient must be in the same clause. A mere mention of a
// person's name elsewhere in the note cannot reverse a transfer.
function direction(text) {
  const roles = new Set();
  for (const clause of text.split(/[，,。！？!?；;\n]/u)) {
    if (!/借|还|交|送|寄|收|递|转|发|赠|传|推荐|带|买|给/.test(clause)) continue;
    if (/给了?我|我(?:从|向|找|跟).{1,10}(?:借|收|拿|要)|我收到|我借入|我收下/.test(clause)) {
      roles.add("in");
    } else if (/我(?:把|将)?[^的]{0,18}(?:借出|送出|寄出|给)|我把.{1,20}给|我(?:向|往).{1,10}(?:寄|发|送)/.test(clause)) {
      roles.add("out");
    }
  }
  if (roles.size > 1) return "mixed";
  return roles.values().next().value;
}

export function refine(query, passages) {
  const q = normalize(query);
  const role = direction(q);
  const relevant = passages.filter(p => supports(q, normalize(p.text)));
  const aligned = p => !role || (role !== "mixed" && direction(normalize(p.text)) === role);
  const select = options => rank(query, options).combined;
  return {
    attribute: select(relevant),
    direction: select(passages.filter(aligned)),
    refined: select(relevant.filter(aligned)),
  };
}
