// 「青番」规则库（RAG 的检索源）
//
// 为什么不用向量库：规则条目是产品规则，量小、更新频繁、措辞固定，
// 用「中文 bigram + 标签命中」的轻量检索就够，云函数内零依赖、零延迟、零成本，
// 检索结果直接拼进 system prompt，让模型按青番的真实规则回答，
// 避免它用通用的番茄工作法说法覆盖掉产品既定规则（例如「连续天数」的口径）。

const RULES = [
  {
    id: "focus.rhythm",
    title: "番茄节奏",
    tags: ["番茄", "专注", "计时", "休息"],
    text: "单个番茄默认 25 分钟，专注页可切换 15/25/45/60 分钟；每个番茄后短休 5 分钟，连续 4 个番茄后长休 15–20 分钟。",
  },
  {
    id: "focus.slot",
    title: "专注时段分析口径",
    tags: ["时段", "高效", "规律", "什么时候", "几点"],
    text: "分析高效时段只依据用户真实专注记录（近 30 天，按开始小时聚合，连续 2 小时窗口累计时长排序）；样本不足 1 个番茄时直说样本不足，不给出编造的时间点；回答需说明统计区间与占比。",
  },
  {
    id: "task.order",
    title: "待办排序",
    tags: ["排序", "待办", "优先级", "难易"],
    text: "待办按「难 → 中 → 易」排序，同一状态下先做最费脑的任务；只有用户明确要求排序时才调整顺序。",
  },
  {
    id: "challenge.daily",
    title: "今日挑战",
    tags: ["挑战", "目标", "今日"],
    text: "首页「今日挑战」展示当日目标与完成进度，目标可在首页调整；完成挑战与徽章 b4 相关。",
  },
  {
    id: "checkin.streak",
    title: "签到与连续天数",
    tags: ["签到", "连续", "打卡"],
    text: "每天 0 点刷新签到状态；当天签到且专注 ≥10 分钟才计为「连续一天」；连续天数影响徽章 b1（连续 7 天）。",
  },
  {
    id: "garden.tree",
    title: "番茄园",
    tags: ["番茄园", "树", "枯萎", "收获"],
    text: "每累计 10 个番茄收获 1 棵树；清除枯萎树需要消耗 2 个专注番茄。",
  },
  {
    id: "level.exp",
    title: "等级与经验",
    tags: ["等级", "经验", "称号"],
    text: "升到下一级所需经验 = 200 + (当前等级-1)×100；称号由低到高：萌新叶 / 成长苗 / 繁茂枝 / 参天木 / 森林守护 / 传说之森。",
  },
  {
    id: "badge.rule",
    title: "徽章规则",
    tags: ["徽章", "成就", "解锁"],
    text: "b1 连续 7 天；b2 累计番茄 ≥10；b3 累计专注 ≥100 小时；b4 当日完成挑战目标。稀有度：未解锁 / 青铜 / 白银 / 黄金 / 钻石。",
  },
  {
    id: "focus.interrupt",
    title: "打断与复盘",
    tags: ["打断", "复盘", "效率", "免打扰"],
    text: "专注结束时记录打断原因（消息通知、临时有事、想刷手机等）；建议专注时开启免打扰，连续 4 个番茄后安排长休。",
  },
  {
    id: "room.rule",
    title: "自习室规则",
    tags: ["自习室", "房间", "加入码", "许愿墙", "结算"],
    text: "房间对外是 6 位房间号，另有 8 位加入码；一人一室；房主可设每日最低专注分钟，未达标次日结算移出；许愿墙留言需当日达标；房主可长按移出成员，解散需 10 秒二次确认。",
  },
  {
    id: "ai.scope",
    title: "AI 能力边界",
    tags: ["AI", "能力", "功能", "边界"],
    text: "AI 可以排待办、制定计划（自动写入待办）、看专注统计、给改进建议、报障生成工单；不做医疗/法律等专业判断；绝不编造用户没提供的数据。",
  },
  {
    id: "ai.quota",
    title: "AI 使用配额",
    tags: ["次数", "配额", "限制", "限流"],
    text: "每人每日调用次数上限（默认 50 次），两次请求最小间隔（默认 8 秒）；超限时提示用户稍后再试，不要承诺「马上恢复」。",
  },
  {
    id: "data.privacy",
    title: "数据与隐私",
    tags: ["数据", "隐私", "账号", "存储"],
    text: "待办/统计/成长数据在本地按账号隔离存储；账号、自习室、留言走云函数三端互通；AI 只发送当前数据摘要，不包含任何密钥。",
  },
  {
    id: "plan.format",
    title: "计划输出规范",
    tags: ["计划", "安排", "排期"],
    text: "制定计划时给 2–6 条具体可执行的小任务，单条时长取 15/25/45/60 分钟，按难易排先后，避免一次塞满一天。",
  },
  {
    id: "card.rule",
    title: "卡片使用规范",
    tags: ["工单", "活动", "通知", "卡片"],
    text: "报障/反馈生成工单卡；活动/挑战/打卡用活动卡；规则变更/系统提醒用通知卡；普通问答用文字回答，不要滥用卡片。",
  },
  {
    id: "notify.rule",
    title: "通知与免打扰",
    tags: ["通知", "提醒", "免打扰"],
    text: "专注完成通知可在「通知」页开关；免打扰时段默认 22:00–08:00；专注中实况窗需要系统权益，未开通会降级为普通通知。",
  },
];

function normalize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[\s，。、；：！？,.!?;:（）()【】\[\]{}"'`~《》|/\\\-]/g, "");
}

// 中文没有空格，用 bigram 作为检索单元
function grams(text) {
  const s = normalize(text);
  const set = new Set();
  if (!s) return set;
  if (s.length === 1) {
    set.add(s);
    return set;
  }
  for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
  return set;
}

function scoreOf(rule, gs) {
  const head = normalize(rule.title + rule.tags.join(""));
  const body = normalize(rule.text);
  let score = 0;
  gs.forEach((g) => {
    if (head.indexOf(g) >= 0) score += 3;
    else if (body.indexOf(g) >= 0) score += 1;
  });
  rule.tags.forEach((tag) => {
    if (gs.has(normalize(tag))) score += 2;
  });
  return score;
}

// 返回命中的规则（按相关度倒序），最多 limit 条
function retrieve(query, limit) {
  const gs = grams(query);
  if (!gs.size) return [];
  const scored = [];
  RULES.forEach((rule) => {
    const score = scoreOf(rule, gs);
    if (score >= 2) scored.push({ rule, score });
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit || 3).map((x) => x.rule);
}

function rulesPrompt(rules) {
  if (!rules || !rules.length) return "";
  const lines = rules.map((r, i) => i + 1 + ". " + r.title + "：" + r.text);
  return (
    "\n\n[青番规则库 · 与以下规则冲突时以规则为准，不要自行改写口径]\n" + lines.join("\n")
  );
}

module.exports = { RULES, retrieve, rulesPrompt };
