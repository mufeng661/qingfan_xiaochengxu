const https = require("https");
const { URL } = require("url");
const { db } = require("./cloudbase");
const { ok, fail } = require("./utils");
const { retrieve, rulesPrompt } = require("./knowledge");

// 第三方大模型接入（B 方案）：OpenAI 兼容 /chat/completions。
// 密钥只存云函数环境变量，客户端不持有任何密钥。
//   AI_BASE_URL  例如 https://api.deepseek.com/v1
//   AI_API_KEY   服务商 API Key
//   AI_MODEL     例如 deepseek-chat
//   AI_TIMEOUT_MS 可选，默认 45000
const DEFAULT_TIMEOUT_MS = 45000;
const MAX_HISTORY = 12;
const MAX_CONTENT = 2000;

function aiConfig() {
  return {
    baseUrl: String(process.env.AI_BASE_URL || "").replace(/\/+$/, ""),
    apiKey: String(process.env.AI_API_KEY || ""),
    model: String(process.env.AI_MODEL || "deepseek-chat"),
    timeout: Number(process.env.AI_TIMEOUT_MS || DEFAULT_TIMEOUT_MS) || DEFAULT_TIMEOUT_MS,
  };
}

function aiReady() {
  const cfg = aiConfig();
  return Boolean(cfg.baseUrl && cfg.apiKey && cfg.model);
}

function requestChat(payload, cfg) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(cfg.baseUrl + "/chat/completions");
    } catch (error) {
      reject(new Error("AI_BASE_URL 配置无效"));
      return;
    }
    const body = JSON.stringify(payload);
    const req = https.request(
      {
        method: "POST",
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + cfg.apiKey,
          "Content-Length": Buffer.byteLength(body),
        },
        timeout: cfg.timeout,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => resolve({ statusCode: res.statusCode, body: raw }));
      }
    );
    req.on("timeout", () => req.destroy(new Error("AI 请求超时")));
    req.on("error", (err) => reject(err));
    req.write(body);
    req.end();
  });
}

async function chat(messages) {
  const cfg = aiConfig();
  const res = await requestChat(
    { model: cfg.model, messages, temperature: 0.7, stream: false },
    cfg
  );
  let data = null;
  try {
    data = JSON.parse(res.body);
  } catch (error) {
    data = null;
  }
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const msg =
      data && data.error && data.error.message
        ? data.error.message
        : "HTTP " + res.statusCode;
    throw new Error(msg);
  }
  const text =
    data &&
    data.choices &&
    data.choices[0] &&
    data.choices[0].message &&
    data.choices[0].message.content;
  if (!text) throw new Error("AI 返回内容为空");
  return String(text).trim();
}

const SYSTEM_PROMPT = [
  "你是「青番」番茄钟 App 的 AI 助手，专注帮助用户做时间管理、番茄工作法、待办规划与专注复盘。",
  "回答要求：中文；简洁友好，可用短列表；只给可执行建议；不要编造用户没有提供的数据。",
  "涉及青番自身的规则（连续天数、番茄园、徽章、等级、自习室等）时，一律按「青番规则库」的口径回答，不要用通用说法覆盖。",
  "用户问「最佳/高效专注时段」时，必须依据 [用户当前数据] 的「真实高效时段」与「分时段专注分布」作答，并说明统计区间（默认近 30 天）；问「今天」时优先用「今天最集中时段」，没有就说明今天样本不足；数据缺失时直说样本不足，绝不编造时间点。",
  "当用户数据不足时，明确说明并给出通用的番茄工作法建议。",
].join("");

// 仅当用户明确要求制定计划时附加，要求模型在末尾输出结构化待办 JSON
const PLAN_INSTRUCTION = [
  "\n\n【重要】用户正在请求制定计划/安排待办。请在正常回复的最后，追加一个 JSON 代码块（用 ```json 包裹），格式：",
  '{"todos":[{"title":"任务标题","durationMin":25,"difficulty":"easy|medium|hard"}]}',
  "要求：2-6 条、具体可执行的小任务；durationMin 取 15/25/45/60 之一。除该代码块外不要再输出其它 JSON。",
].join("");

// 卡片消息：会话里除文字气泡外，还支持工单/活动/通知三种结构化卡片
const CARD_INSTRUCTION = [
  "\n\n【卡片输出】当回复适合用卡片呈现时，在正文末尾追加一个 JSON 代码块（用 ```json 包裹），格式：",
  '{"card":{"kind":"ticket|activity|notice","tag":"工单 · 待处理","title":"一句话标题","lines":["优先级：普通","处理时限：24 小时内"],"action":"查看详情"}}',
  "规则：ticket=用户报障/反馈进度，activity=活动/挑战/打卡，notice=规则变更/系统提醒；lines 2-4 条「键：值」，每条不超过 24 字；",
  "普通问答不要输出卡片；一次最多 1 张卡；正文不要重复卡片里的全部字段。",
].join("");


function contextText(context) {
  if (!context) return "";
  let obj = context;
  if (typeof context === "string") {
    try {
      obj = JSON.parse(context);
    } catch (error) {
      return "";
    }
  }
  if (!obj || typeof obj !== "object") return "";
  const parts = [];
  const push = (label, value) => {
    if (value === undefined || value === null || value === "") return;
    parts.push(label + "：" + value);
  };
  push("昵称", obj.nickname);
  push("今日专注分钟", obj.todayFocusMinutes);
  push("今日番茄数", obj.pomodoro);
  push("连续天数", obj.streak);
  push("本周专注分钟", obj.weekFocusMinutes);
  push("近30天专注分钟", obj.focusTotalMinutes);
  push("近30天有记录天数", obj.focusDays);
  push("今天最集中时段(2小时窗口)", obj.todayBestSlot);
  if (Array.isArray(obj.bestFocusSlots) && obj.bestFocusSlots.length) {
    parts.push("真实高效时段(按时长排序)：" + obj.bestFocusSlots.join("、"));
  }
  if (Array.isArray(obj.focusByHour) && obj.focusByHour.length) {
    parts.push("分时段专注分布：" + obj.focusByHour.join("；"));
  }
  push("常见打断原因", Array.isArray(obj.interruptReasons) ? obj.interruptReasons.join("、") : "");
  if (Array.isArray(obj.tasks) && obj.tasks.length) {
    const tasks = obj.tasks.slice(0, 20).map((t) => {
      const status = t && t.status === "done" ? "已完成" : "待办";
      const title = t && t.title ? String(t.title).slice(0, 40) : "";
      return title ? title + "(" + status + ")" : "";
    });
    const text = tasks.filter(Boolean).join("，");
    if (text) parts.push("待办列表：" + text);
  }
  return parts.length ? "\n\n[用户当前数据]\n" + parts.join("\n") : "";
}

function lastUserText(messages) {
  const history = Array.isArray(messages) ? messages : [];
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i];
    if (m && m.role === "user" && typeof m.content === "string") return m.content;
  }
  return "";
}

function buildMessages(params, rules) {
  const plan = params.wantPlan === true || params.wantPlan === "true";
  const system =
    SYSTEM_PROMPT +
    (plan ? PLAN_INSTRUCTION : "") +
    CARD_INSTRUCTION +
    rulesPrompt(rules || []) +
    contextText(params.context);
  const messages = [{ role: "system", content: system }];
  const history = Array.isArray(params.messages) ? params.messages : [];
  history.slice(-MAX_HISTORY).forEach((m) => {
    if (!m || typeof m.content !== "string") return;
    const role = m.role === "assistant" ? "assistant" : m.role === "user" ? "user" : "";
    const content = m.content.trim();
    if (role && content) messages.push({ role, content: content.slice(0, MAX_CONTENT) });
  });
  if (messages.length < 2) {
    const prompt = String(params.prompt || "").trim();
    if (prompt) messages.push({ role: "user", content: prompt.slice(0, MAX_CONTENT) });
  }
  return messages;
}

function normalizeTodos(list) {
  const out = [];
  if (!Array.isArray(list)) return out;
  list.slice(0, 8).forEach((t) => {
    if (!t) return;
    const title = String(t.title || "").trim().slice(0, 60);
    if (!title) return;
    let dur = parseInt(t.durationMin, 10);
    if (!Number.isFinite(dur) || dur < 1 || dur > 600) dur = 25;
    const diff = t.difficulty === "easy" || t.difficulty === "hard" ? t.difficulty : "medium";
    out.push({ title, durationMin: dur, difficulty: diff });
  });
  return out;
}

// 卡片字段做白名单与长度收敛，避免模型输出脏数据撑爆客户端布局
function normalizeCard(raw) {
  if (!raw || typeof raw !== "object") return null;
  const kind =
    raw.kind === "ticket" || raw.kind === "activity" || raw.kind === "notice" ? raw.kind : "";
  if (!kind) return null;
  const title = String(raw.title || "").trim().slice(0, 40);
  if (!title) return null;
  const lines = [];
  if (Array.isArray(raw.lines)) {
    raw.lines.slice(0, 5).forEach((line) => {
      const text = String(line || "").trim().slice(0, 60);
      if (text) lines.push(text);
    });
  }
  return {
    kind,
    tag: String(raw.tag || "").trim().slice(0, 20),
    title,
    lines,
    action: String(raw.action || "").trim().slice(0, 24),
  };
}

// 从模型回复里提取 ```json``` 结构化块：todos（计划）与 card（卡片）
function extractStructured(text) {
  const src = String(text || "");
  const re = /```json\s*([\s\S]*?)```/gi;
  let match = re.exec(src);
  let reply = src;
  let todos = [];
  let card = null;
  while (match !== null) {
    let parsed = null;
    try {
      parsed = JSON.parse(match[1]);
    } catch (error) {
      parsed = null;
    }
    if (parsed) {
      if (todos.length === 0 && Array.isArray(parsed.todos)) todos = normalizeTodos(parsed.todos);
      if (!card && parsed.card) card = normalizeCard(parsed.card);
      reply = reply.replace(match[0], "");
    }
    match = re.exec(src);
  }
  return { reply: reply.trim() || src.trim(), todos, card };
}

// ===== 按用户每日配额 + 频率限制（服务端权威） =====
//   AI_DAILY_LIMIT     每人每天最大调用次数（默认 50）
//   AI_MIN_INTERVAL_MS 两次调用最小间隔毫秒（默认 8000）
function limits() {
  return {
    daily: Number(process.env.AI_DAILY_LIMIT || 50) || 50,
    interval: Number(process.env.AI_MIN_INTERVAL_MS || 8000) || 8000,
  };
}

function dateKey() {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return y + "-" + m + "-" + day;
}

async function readUsage(userId, day) {
  const res = await db
    .from("ai_usage_self")
    .select("id,used,last_at")
    .eq("user_id", userId)
    .eq("usage_date", day)
    .limit(1);
  if (res && res.error) {
    const e = res.error;
    throw new Error("readUsage: " + (e.message || e.error_description || e.error || JSON.stringify(e)));
  }
  const data = res && res.data;
  const rows = Array.isArray(data) ? data : data ? [data] : [];
  return rows.length ? rows[0] : null;
}

// 校验并计数；DB 异常时 fail-open（放行），避免拖垮 AI 功能
async function checkAndCount(userId) {
  const { daily, interval } = limits();
  const day = dateKey();
  const nowTs = Date.now();
  try {
    const row = await readUsage(userId, day);
    if (row) {
      if ((row.used || 0) >= daily) {
        return {
          ok: false,
          code: "AI_QUOTA_EXCEEDED",
          message: "今日 AI 次数已用完（" + daily + " 次），明天再来吧",
        };
      }
      if (row.last_at && nowTs - row.last_at < interval) {
        const wait = Math.max(1, Math.ceil((interval - (nowTs - row.last_at)) / 1000));
        return { ok: false, code: "AI_RATE_LIMIT", message: "操作太快啦，请 " + wait + " 秒后再试" };
      }
      await db
        .from("ai_usage_self")
        .update({ used: (row.used || 0) + 1, last_at: nowTs, updated_at: nowTs })
        .eq("id", row.id);
    } else {
      await db.from("ai_usage_self").insert([
        {
          user_id: userId,
          usage_date: day,
          used: 1,
          last_at: nowTs,
          created_at: nowTs,
          updated_at: nowTs,
        },
      ]);
    }
    return { ok: true };
  } catch (error) {
    console.error("[studyRoomFunctions] ai usage check error:", error && error.message);
    return { ok: true };
  }
}

async function aiChat(params, ctx) {
  const userId = ctx.userId || "";
  if (!userId) return fail("请先登录后再使用 AI 助手", "NO_USER");
  if (!aiReady()) return fail("AI 服务尚未配置", "AI_NOT_CONFIGURED");
  // RAG：按当前提问检索青番规则库，命中规则拼进 system prompt
  const prompt = String(params.prompt || "").trim();
  const rules = retrieve(prompt || lastUserText(params.messages), 3);
  const messages = buildMessages(params, rules);
  if (messages.length < 2) return fail("请输入你想问的内容", "EMPTY_PROMPT");
  const gate = await checkAndCount(userId);
  if (!gate.ok) return fail(gate.message, gate.code);
  try {
    const reply = await chat(messages);
    const parsed = extractStructured(reply);
    return ok({
      reply: parsed.reply,
      todos: parsed.todos,
      card: parsed.card,
      refs: rules.map((r) => r.title),
    });
  } catch (error) {
    console.error("[studyRoomFunctions] ai.chat error:", error.message);
    return fail("AI 暂时不可用：" + (error.message || "请稍后重试"), "AI_ERROR");
  }
}

const INSIGHT_PROMPT =
  "请根据下方用户数据，生成一段 80 字以内的专注分析报告：先给一句结论，再给 1-2 条具体可执行的改进建议。语气鼓励、不啰嗦。";

async function aiInsight(params, ctx) {
  const userId = ctx.userId || "";
  if (!userId) return fail("请先登录后再使用 AI 助手", "NO_USER");
  if (!aiReady()) return fail("AI 服务尚未配置", "AI_NOT_CONFIGURED");
  const gate = await checkAndCount(userId);
  if (!gate.ok) return fail(gate.message, gate.code);
  const promptText = String(params.prompt || INSIGHT_PROMPT);
  const rules = retrieve(promptText, 2);
  const messages = [
    { role: "system", content: SYSTEM_PROMPT + rulesPrompt(rules) + contextText(params.context) },
    { role: "user", content: promptText.slice(0, MAX_CONTENT) },
  ];
  try {
    const reply = await chat(messages);
    return ok({ reply });
  } catch (error) {
    console.error("[studyRoomFunctions] ai.insight error:", error.message);
    return fail("AI 暂时不可用：" + (error.message || "请稍后重试"), "AI_ERROR");
  }
}

module.exports = { aiChat, aiInsight, aiReady };
