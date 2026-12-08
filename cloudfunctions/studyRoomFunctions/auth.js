const { db } = require("./cloudbase");
const { hashPassword, verifyPassword } = require("./password");
const { signToken } = require("./token");
const { now, ok, fail } = require("./utils");
const https = require("https");
const { URL } = require("url");
let nodemailer = null;
try {
  nodemailer = require("nodemailer");
} catch (e) {
  nodemailer = null;
}

function normalizePhone(value) {
  return String(value || "").replace(/\D/g, "");
}

function isPhone(value) {
  return /^1[3-9]\d{9}$/.test(value);
}

function normalizeEmail(value) {
  return String(value || "").trim().toLowerCase();
}

function isEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function publicUser(row) {
  const username = row.username || "";
  return {
    id: row.id,
    phone: row.phone || "",
    email: row.phone || "",
    username,
    nickname: username,
    avatarSeed: row.avatar_seed || username.slice(0, 1) || "青",
    bio: row.bio || "",
    created_at: row.created_at,
  };
}

async function findUser(phone) {
  const result = await db.from("users_self").select("*").eq("phone", phone).limit(1);
  if (result.error) throw new Error(result.error.message || "数据库访问失败");
  return result.data && result.data[0] ? result.data[0] : null;
}

async function register(params) {
  const phone = normalizePhone(params.phone);
  const username = String(params.username || "").trim();
  const password = String(params.password || "");

  if (username.length < 2) return fail("请输入用户名（至少 2 个字符）", "BAD_USERNAME");
  if (!isPhone(phone)) return fail("请输入正确的手机号", "BAD_PHONE");
  if (password.length < 6) return fail("密码至少 6 位", "BAD_PASSWORD");

  const exist = await findUser(phone);
  if (exist) return fail("该手机号已注册，请直接登录", "PHONE_EXISTS");

  const hashed = hashPassword(password);
  const timestamp = now();
  const insert = await db
    .from("users_self")
    .insert([
      {
        phone,
        username,
        password_hash: hashed.hash,
        password_salt: hashed.salt,
        avatar_seed: username.slice(0, 1),
        bio: "把专注，种成一片森林",
        created_at: timestamp,
        updated_at: timestamp,
      },
    ])
    .select();
  if (insert.error) throw new Error(insert.error.message || "注册失败");

  const row =
    insert.data && insert.data[0]
      ? insert.data[0]
      : { id: 0, phone, username, avatar_seed: username.slice(0, 1), bio: "把专注，种成一片森林", created_at: timestamp };

  return ok({ token: signToken(phone), user: publicUser(row) });
}

async function login(params) {
  const phone = normalizePhone(params.phone);
  const password = String(params.password || "");
  if (!isPhone(phone)) return fail("请输入正确的手机号", "BAD_PHONE");

  const row = await findUser(phone);
  if (!row || !verifyPassword(password, row.password_salt, row.password_hash)) {
    return fail("手机号或密码错误", "BAD_CREDENTIALS");
  }
  return ok({ token: signToken(phone), user: publicUser(row) });
}

async function profile(params, ctx) {
  if (!ctx.userId) return fail("请先登录", "NOT_LOGGED_IN");
  const row = await findUser(ctx.userId);
  if (!row) return fail("账号不存在", "NOT_FOUND");
  return ok(publicUser(row));
}

// ==================== 邮箱验证码登录 ====================
// 邮箱作为账号标识，存放在 users_self.phone 列（保持全项目 userId 语义不变）。
// 验证码存 email_codes_self；若未配置发信通道（EMAIL_WEBHOOK_URL），则以 dev 模式回传验证码便于联调。

function postJson(urlStr, bodyStr) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlStr);
    } catch (e) {
      reject(new Error("EMAIL_WEBHOOK_URL 配置无效"));
      return;
    }
    const req = https.request(
      {
        method: "POST",
        hostname: url.hostname,
        port: url.port || 443,
        path: url.pathname + url.search,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(bodyStr),
        },
        timeout: 8000,
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c) => {
          raw += c;
        });
        res.on("end", () => resolve({ status: res.statusCode, body: raw }));
      }
    );
    req.on("timeout", () => req.destroy(new Error("发信超时")));
    req.on("error", (e) => reject(e));
    req.write(bodyStr);
    req.end();
  });
}

let _transporter = null;
function getTransporter() {
  if (_transporter) return _transporter;
  if (!nodemailer) return null;
  const host = String(process.env.SMTP_HOST || "").trim();
  const user = String(process.env.SMTP_USER || "").trim();
  const pass = String(process.env.SMTP_PASS || "");
  if (!host || !user || !pass) return null;
  const port = Number(process.env.SMTP_PORT || 465) || 465;
  const secure = String(process.env.SMTP_SECURE || (port === 465 ? "true" : "false")) === "true";
  _transporter = nodemailer.createTransport({ host, port, secure, auth: { user, pass } });
  return _transporter;
}

async function trySendEmail(email, code) {
  const transporter = getTransporter();
  if (transporter) {
    const from = String(process.env.SMTP_FROM || process.env.SMTP_USER || "").trim();
    try {
      await transporter.sendMail({
        from: from,
        to: email,
        subject: "青番 · 登录验证码",
        text: "你的验证码是 " + code + "，10 分钟内有效。如非本人操作请忽略。",
        html:
          '<div style="font-family:-apple-system,sans-serif;color:#2C3A28">' +
          '<p>你好，</p><p>你的青番登录验证码为：</p>' +
          '<h2 style="letter-spacing:6px;color:#4C7A3E">' + code + '</h2>' +
          '<p style="font-size:12px;color:#84917D">10 分钟内有效。如非本人操作请忽略此邮件。</p></div>',
      });
      return true;
    } catch (e) {
      console.error("[auth] smtp send failed:", e && e.message);
      return false;
    }
  }
  // Webhook 兜底
  const hook = String(process.env.EMAIL_WEBHOOK_URL || "").trim();
  if (!hook) return false;
  const body = JSON.stringify({
    to: email,
    subject: "青番 · 登录验证码",
    text: "你的验证码是 " + code + "，10 分钟内有效。如非本人操作请忽略。",
    code,
  });
  try {
    const res = await postJson(hook, body);
    return res.status >= 200 && res.status < 300;
  } catch (e) {
    console.error("[auth] send email failed:", e && e.message);
    return false;
  }
}

async function findCode(email) {
  const result = await db.from("email_codes_self").select("*").eq("email", email).limit(1);
  if (result.error) throw new Error(result.error.message || "数据库访问失败");
  return result.data && result.data[0] ? result.data[0] : null;
}

async function emailSendCode(params) {
  const email = normalizeEmail(params.email);
  if (!isEmail(email)) return fail("请输入正确的邮箱地址", "BAD_EMAIL");

  const timestamp = now();
  const code = String(Math.floor(100000 + Math.random() * 900000));
  const expireAt = timestamp + 10 * 60 * 1000;

  const del = await db.from("email_codes_self").delete().eq("email", email);
  if (del && del.error) throw new Error(del.error.message || "写入验证码失败");
  const ins = await db
    .from("email_codes_self")
    .insert([{ email, code, expire_at: expireAt, used: 0, created_at: timestamp }]);
  if (ins && ins.error) throw new Error(ins.error.message || "写入验证码失败");

  const sent = await trySendEmail(email, code);
  const data = { sent: true, expireInSec: 600 };
  if (!sent) {
    // 未配置发信通道：开发模式回传验证码（生产请配置 EMAIL_WEBHOOK_URL 或接入 CloudBase 邮箱验证）
    data.dev = true;
    data.code = code;
  }
  return ok(data);
}

async function emailVerify(params) {
  const email = normalizeEmail(params.email);
  const code = String(params.code || "").trim();
  if (!isEmail(email)) return fail("请输入正确的邮箱地址", "BAD_EMAIL");
  if (!/^\d{6}$/.test(code)) return fail("请输入 6 位验证码", "BAD_CODE");

  const row = await findCode(email);
  if (!row) return fail("请先获取验证码", "NO_CODE");
  if (row.used) return fail("验证码已使用，请重新获取", "CODE_USED");
  if (now() > Number(row.expire_at)) return fail("验证码已过期，请重新获取", "CODE_EXPIRED");
  if (String(row.code) !== code) return fail("验证码不正确", "CODE_WRONG");

  await db.from("email_codes_self").update({ used: 1 }).eq("email", email);

  let userRow = await findUser(email);
  if (!userRow) {
    const name = (String(params.username || "").trim() || email.split("@")[0] || "青番用户").slice(0, 20);
    const ts = now();
    const ins = await db
      .from("users_self")
      .insert([
        {
          phone: email,
          username: name,
          password_hash: "",
          password_salt: "",
          avatar_seed: name.slice(0, 1),
          bio: "把专注，种成一片森林",
          created_at: ts,
          updated_at: ts,
        },
      ])
      .select();
    if (ins.error) throw new Error(ins.error.message || "注册失败");
    userRow =
      ins.data && ins.data[0]
        ? ins.data[0]
        : { id: 0, phone: email, username: name, avatar_seed: name.slice(0, 1), bio: "把专注，种成一片森林", created_at: ts };
  }

  return ok({ token: signToken(email), user: publicUser(userRow) });
}

// 邮箱 + 密码登录（常规登录）
async function emailLogin(params) {
  const email = normalizeEmail(params.email);
  const password = String(params.password || "");
  if (!isEmail(email)) return fail("请输入正确的邮箱地址", "BAD_EMAIL");
  if (!password) return fail("请输入密码", "BAD_PASSWORD");

  const row = await findUser(email);
  if (!row) return fail("该邮箱尚未注册，请先注册", "NO_ACCOUNT");
  if (!row.password_hash) {
    return fail("该账号还未设置密码，请点「立即注册」用验证码补设密码", "NO_PASSWORD");
  }
  if (!verifyPassword(password, row.password_salt, row.password_hash)) {
    return fail("邮箱或密码错误", "BAD_CREDENTIALS");
  }
  return ok({ token: signToken(email), user: publicUser(row) });
}

// 邮箱注册：验证码 + 密码 + 昵称
// 兼容旧版「验证码登录」自动创建的无密码账号：本次注册可直接为其补设密码/昵称。
async function emailRegister(params) {
  const email = normalizeEmail(params.email);
  const code = String(params.code || "").trim();
  const password = String(params.password || "");
  const username = String(params.username || "").trim();

  if (!isEmail(email)) return fail("请输入正确的邮箱地址", "BAD_EMAIL");
  if (!/^\d{6}$/.test(code)) return fail("请输入 6 位验证码", "BAD_CODE");
  if (password.length < 6) return fail("密码至少 6 位", "BAD_PASSWORD");
  if (!username) return fail("请输入昵称", "BAD_USERNAME");
  if (username.length > 12) return fail("昵称不能超过 12 个字", "USERNAME_TOO_LONG");

  let row = await findUser(email);
  if (row && row.password_hash) return fail("该邮箱已注册，请直接登录", "EMAIL_EXISTS");

  const record = await findCode(email);
  if (!record) return fail("请先获取验证码", "NO_CODE");
  if (record.used) return fail("验证码已使用，请重新获取", "CODE_USED");
  if (now() > Number(record.expire_at)) return fail("验证码已过期，请重新获取", "CODE_EXPIRED");
  if (String(record.code) !== code) return fail("验证码不正确", "CODE_WRONG");

  await db.from("email_codes_self").update({ used: 1 }).eq("email", email);

  const hashed = hashPassword(password);
  const timestamp = now();
  const avatarSeed = username.slice(0, 1) || email.slice(0, 1);

  if (row) {
    const upd = await db
      .from("users_self")
      .update({
        username,
        password_hash: hashed.hash,
        password_salt: hashed.salt,
        avatar_seed: avatarSeed,
        updated_at: timestamp,
      })
      .eq("id", row.id)
      .select();
    if (upd.error) throw new Error(upd.error.message || "注册失败");
    const updated = upd.data && upd.data[0]
      ? upd.data[0]
      : Object.assign({}, row, { username, avatar_seed: avatarSeed, password_hash: hashed.hash, password_salt: hashed.salt });
    return ok({ token: signToken(email), user: publicUser(updated) });
  }

  const insert = await db
    .from("users_self")
    .insert([
      {
        phone: email,
        username,
        password_hash: hashed.hash,
        password_salt: hashed.salt,
        avatar_seed: avatarSeed,
        bio: "把专注，种成一片番茄园",
        created_at: timestamp,
        updated_at: timestamp,
      },
    ])
    .select();
  if (insert.error) throw new Error(insert.error.message || "注册失败");

  const created =
    insert.data && insert.data[0]
      ? insert.data[0]
      : { id: 0, phone: email, username, avatar_seed: avatarSeed, bio: "把专注，种成一片番茄园", created_at: timestamp };
  return ok({ token: signToken(email), user: publicUser(created) });
}

module.exports = {
  register,
  login,
  profile,
  emailSendCode,
  emailVerify,
  emailLogin,
  emailRegister,
};
