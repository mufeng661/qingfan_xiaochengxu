const store = require("./store");
const auth = require("./auth");
const { call } = require("./api");

const DEFAULT_NEXT = 200;

// ===== 等级 / 经验体系（三端统一）=====
// 升到下一级所需经验：200 + (level - 1) * 100
// L1→L2: 200, L2→L3: 300, L3→L4: 400, L10→L11: 1100 …（Web 端 / 鸿蒙端同一条公式）
function expForLevel(level) {
  const lv = Math.max(1, Math.floor(Number(level) || 1));
  return DEFAULT_NEXT + (lv - 1) * 100;
}

// 旧档案归一：小程序端早期用的是「3000 起步、每级 ×1.5」的旧标尺，
// 读到旧值就按进度百分比折算到新标尺（等级不变，进度也不会突飞猛进）。
// 幂等：第二次读取时 old === need，直接跳过。
function normalizeLevel(p) {
  const lv = Math.max(1, Math.floor(Number(p.level) || 1));
  const need = expForLevel(lv);
  const old = Math.floor(Number(p.nextLevelExp) || 0);
  let exp = Math.max(0, Math.floor(Number(p.exp) || 0));
  if (old > 0 && old !== need && exp <= old) exp = Math.round((exp / old) * need);
  p.level = lv;
  p.nextLevelExp = need;
  while (exp >= p.nextLevelExp) {
    exp -= p.nextLevelExp;
    p.level += 1;
    p.nextLevelExp = expForLevel(p.level);
  }
  p.exp = exp;
  return p;
}

// 昵称 / 个性签名规格（与 Web 端、鸿蒙端保持一致）
const MAX_NICK = 12;
const MAX_BIO = 30;
const DEFAULT_BIO = "把专注，种成一片番茄园";

// 按 Unicode 码点计数 / 截断 / 取首字，保证 emoji 只算 1 个字且不被劈成半个代理对
function cpArr(str) {
  return Array.from(String(str == null ? "" : str));
}
function cpLen(str) {
  return cpArr(str).length;
}
function cpCut(str, max) {
  return cpArr(str).slice(0, max).join("");
}
function firstCp(str) {
  const a = cpArr(str);
  return a.length ? a[0] : "";
}

function uid() {
  const u = auth.getUser();
  return u && u.phone ? u.phone : "guest";
}

function loggedIn() {
  return auth.isLoggedIn();
}

function key(base) {
  return "qf_" + base + "_" + uid();
}

const DEFAULT_PROFILE = {
  level: 1,
  exp: 0,
  nextLevelExp: DEFAULT_NEXT,
  streak: 0,
  lastSignDate: "",
  signDates: [],
  challengeGoal: 4,
};

function getProfile() {
  const stored = store.get("qf_profile_" + uid(), {});
  const p = Object.assign({}, DEFAULT_PROFILE, stored);
  // 等级 / 经验按新标尺归一（旧数据折算 + 攒够就进位），有变化才写回
  const before = p.level + ":" + p.exp + ":" + p.nextLevelExp;
  normalizeLevel(p);
  if (before !== p.level + ":" + p.exp + ":" + p.nextLevelExp) {
    store.set("qf_profile_" + uid(), p);
  }
  return p;
}

function saveProfile(p) {
  store.set("qf_profile_" + uid(), p);
  if (loggedIn()) call("data.saveProfile", { profile: p }).catch((e) => console.error("[qf cloud]", e));
}

// 保存昵称 / 个性签名：写进 profile（随 data.saveProfile 推到云端，三端共用同一份档案），
// 头像取昵称首字。返回 { ok, error } 供页面提示。
function saveUserProfile(input) {
  const p = getProfile();
  const patch = input || {};
  if (patch.nickname != null) {
    const nick = cpCut(String(patch.nickname).trim(), MAX_NICK);
    if (!nick) return { ok: false, error: "昵称不能为空" };
    p.nickname = nick;
    p.avatarSeed = firstCp(nick);
  }
  if (patch.bio != null) {
    p.bio = cpCut(String(patch.bio).trim(), MAX_BIO);
  }
  saveProfile(p);
  return { ok: true, profile: p };
}

// ===== 月度冠军（存于 profile，随 data.saveProfile / data.pull 跨设备同步）=====

// 一次性迁移：把旧版本地缓存（qf_champion_count / qf_champion_年-月）并入 profile
let _championMigrated = false;
function migrateChampion() {
  if (_championMigrated) return;
  _championMigrated = true;
  const p = getProfile();
  if (p.championCount != null || (Array.isArray(p.championMonths) && p.championMonths.length)) return;
  const legacyCount = Number(store.get("qf_champion_count", 0)) || 0;
  const months = [];
  try {
    const info = wx.getStorageInfoSync();
    (info.keys || []).forEach((k) => {
      const m = /^qf_champion_(\d{4})-(\d{1,2})$/.exec(k);
      if (m) months.push(m[1] + "-" + m[2]);
    });
  } catch (e) {
    // ignore
  }
  if (legacyCount || months.length) {
    p.championCount = Math.max(legacyCount, months.length);
    p.championMonths = months;
    saveProfile(p);
  }
}

function getChampion() {
  migrateChampion();
  const p = getProfile();
  const months = Array.isArray(p.championMonths) ? p.championMonths : [];
  return { count: Math.max(Number(p.championCount) || 0, months.length), months };
}

// 当月自习室排名第 1 记一次（每月只计 1 次，幂等）
function recordChampion() {
  migrateChampion();
  const d = new Date();
  const month = d.getFullYear() + "-" + (d.getMonth() + 1);
  const p = getProfile();
  const months = Array.isArray(p.championMonths) ? p.championMonths.slice() : [];
  if (months.indexOf(month) > -1) {
    return { recorded: false, count: Math.max(Number(p.championCount) || 0, months.length) };
  }
  months.push(month);
  p.championMonths = months;
  p.championCount = Math.max(Number(p.championCount) || 0, months.length - 1) + 1;
  saveProfile(p);
  return { recorded: true, count: p.championCount };
}

function getUser() {
  const acc = auth.getUser();
  const base = acc
    ? {
        nickname: acc.username || acc.nickname || "同学",
        phone: acc.phone || "",
        avatarSeed: acc.avatarSeed || firstCp(acc.username || "青"),
        bio: acc.bio || "",
      }
    : { nickname: "同学", phone: "", avatarSeed: "青", bio: "" };
  // profile 里的 nickname / bio / avatarSeed 优先级更高（用户改过名就以改的为准）
  const p = getProfile();
  const merged = Object.assign(base, p);
  // 档案里有昵称就按昵称首字重算头像字，避免「改了名头像字还是旧的」
  if (p.nickname) merged.avatarSeed = firstCp(p.nickname) || merged.avatarSeed;
  if (!merged.avatarSeed) merged.avatarSeed = firstCp(merged.nickname) || "青";
  return merged;
}

function addExp(n) {
  const p = getProfile();
  p.exp += n;
  while (p.exp >= p.nextLevelExp) {
    p.exp -= p.nextLevelExp;
    p.level += 1;
    p.nextLevelExp = expForLevel(p.level);
  }
  saveProfile(p);
  return p;
}

function getTasks() {
  return store.get(key("tasks"), []);
}

// 记录用户出现过的待办，作为"记忆"用于推荐新待办
function recordTaskHistory(tasks) {
  if (!Array.isArray(tasks) || !tasks.length) return;
  const hkey = "qf_task_history_" + uid();
  const hist = store.get(hkey, []);
  const seen = {};
  hist.forEach((h) => {
    if (h && h.title) seen[h.title] = true;
  });
  let changed = false;
  tasks.forEach((t) => {
    if (t && t.title && !seen[t.title]) {
      hist.push({ title: t.title, durationMin: t.durationMin || 25, difficulty: t.difficulty || "medium" });
      seen[t.title] = true;
      changed = true;
    }
  });
  if (changed) store.set(hkey, hist.slice(-100));
}

function getTaskHistory() {
  return store.get("qf_task_history_" + uid(), []);
}

function saveTasks(list) {
  store.set(key("tasks"), list);
  recordTaskHistory(list);
  if (loggedIn()) call("data.saveTasks", { tasks: list }).catch((e) => console.error("[qf cloud]", e));
}

function getStats() {
  return store.get(key("stats"), {});
}

function saveStats(stats) {
  store.set(key("stats"), stats);
  if (loggedIn()) call("data.saveStats", { stats }).catch((e) => console.error("[qf cloud]", e));
}

function getGoal() {
  return getProfile().challengeGoal != null ? getProfile().challengeGoal : 4;
}

function saveGoal(n) {
  const p = getProfile();
  p.challengeGoal = n;
  saveProfile(p);
}

function getRecords() {
  return store.get(key("records"), []);
}

function saveRecords(list) {
  store.set(key("records"), list);
  if (loggedIn()) call("data.saveRecords", { records: list }).catch((e) => console.error("[qf cloud]", e));
}

function focusMinutesOf(k) {
  const stats = getStats();
  const s = stats[k];
  return s ? s.focusMinutes : 0;
}

function computeStreak() {
  const p = getProfile();
  const set = {};
  (p.signDates || []).forEach((d) => {
    set[d] = true;
  });
  const stats = getStats();
  let streak = 0;
  for (let i = 0; i < 400; i++) {
    const kk = store.dayKeyOffset(-i);
    const qualified = set[kk] && (stats[kk] ? stats[kk].focusMinutes : 0) >= 10;
    if (qualified) {
      streak += 1;
      continue;
    }
    if (i === 0) continue;
    break;
  }
  return streak;
}

function recomputeStreak() {
  const p = getProfile();
  p.streak = computeStreak();
  saveProfile(p);
  return p.streak;
}

function isSignedToday() {
  return getProfile().lastSignDate === store.todayKey();
}

function signInToday() {
  const p = getProfile();
  const today = store.todayKey();
  if (p.lastSignDate === today) return -1;
  const gain = p.streak >= 7 ? 15 : 10;
  p.exp += gain;
  while (p.exp >= p.nextLevelExp) {
    p.exp -= p.nextLevelExp;
    p.level += 1;
    p.nextLevelExp = expForLevel(p.level);
  }
  if ((p.signDates || []).indexOf(today) < 0) {
    p.signDates = (p.signDates || []).concat([today]);
  }
  p.lastSignDate = today;
  saveProfile(p);
  recomputeStreak();
  return gain;
}

function getTheme() {
  return store.get("qf_theme", "green");
}

function setTheme(t) {
  store.set("qf_theme", t);
}

let _lastPull = 0;

// 从云端拉取并覆盖本地（登录后三端数据互通）
function pullCloud(force) {
  if (!loggedIn()) return Promise.resolve();
  const t = Date.now();
  if (!force && t - _lastPull < 5000) return Promise.resolve();
  _lastPull = t;
  return call("data.pull")
    .then((data) => {
      if (Array.isArray(data.tasks)) store.set(key("tasks"), data.tasks);
      if (Array.isArray(data.records)) store.set(key("records"), data.records);
      if (data.stats && typeof data.stats === "object") store.set(key("stats"), data.stats);
      if (data.profile && typeof data.profile === "object" && Object.keys(data.profile).length) {
        const local = getProfile();
        const remote = data.profile;
        // 月度冠军跨设备合并：月份取并集，次数取较大值，避免并发/离线时丢失
        const localMonths = Array.isArray(local.championMonths) ? local.championMonths : [];
        const remoteMonths = Array.isArray(remote.championMonths) ? remote.championMonths : [];
        const mergedMonths = Array.from(new Set(localMonths.concat(remoteMonths)));
        const mergedCount = Math.max(
          Number(remote.championCount) || 0,
          Number(local.championCount) || 0,
          mergedMonths.length
        );
        const next = Object.assign({}, local, remote, {
          championMonths: mergedMonths,
          championCount: mergedCount,
        });
        store.set("qf_profile_" + uid(), next);
        if (
          mergedCount !== (Number(remote.championCount) || 0) ||
          mergedMonths.length !== remoteMonths.length
        ) {
          call("data.saveProfile", { profile: next }).catch((e) => console.error("[qf cloud]", e));
        }
      }
    })
    .catch((e) => console.error("[qf cloud]", e));
}

module.exports = {
  expForLevel,
  normalizeLevel,
  MAX_NICK,
  MAX_BIO,
  DEFAULT_BIO,
  cpLen,
  cpCut,
  firstCp,
  uid,
  getUser,
  getProfile,
  saveProfile,
  saveUserProfile,
  getChampion,
  recordChampion,
  addExp,
  getTasks,
  saveTasks,
  getTaskHistory,
  getStats,
  saveStats,
  getGoal,
  saveGoal,
  getRecords,
  saveRecords,
  focusMinutesOf,
  computeStreak,
  recomputeStreak,
  isSignedToday,
  signInToday,
  getTheme,
  setTheme,
  pullCloud,
};
