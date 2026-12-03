-- 青番 · 已有库升级脚本（2026-12-03 起，含 12-04 补齐）
--
-- ⚠️ CloudBase 的「SQL 编辑器」一次只执行一条语句：把下面多条整段粘贴进去，
--    执行到第二条就会报 1064（near 'ALTER TABLE ...'）。
--    请**一次复制一条**执行；或者在编辑器里只选中那一行再点「运行」。
--
-- 报错对照：
--   1060 Duplicate column name  → 该列已存在，跳过这条
--   1061 Duplicate key name     → 该索引已存在，跳过这条
--   1062 Duplicate entry        → 存在重复值（多见于 join_code），先按 1.3a 去重
--   其它报错请把语句和报错一起发出来
--
-- 新环境不要跑本文件，直接按 schema.sql 逐条建表（本文件末尾的结构已与 schema.sql 对齐）。

-- ---------------------------------------------------------------------------
-- 1. rooms_self：8 位加入码 + 每日最低专注分钟
-- ---------------------------------------------------------------------------

-- 1.1
ALTER TABLE rooms_self ADD COLUMN join_code VARCHAR(8) NULL;

-- 1.2
ALTER TABLE rooms_self ADD COLUMN daily_min INT NOT NULL DEFAULT 30;

-- 1.3a 仅当 1.3 报 1062（加入码重复）时先执行本句去重：保留每个 join_code 的最小 id，
--      其余重复行重新生成随机码。唯一条目不受影响。
UPDATE rooms_self
SET join_code = UPPER(SUBSTRING(MD5(CONCAT('qf-', room_no, '-', id, '-', RAND())), 1, 8))
WHERE join_code IS NOT NULL AND join_code <> ''
  AND id NOT IN (
    SELECT keep_id FROM (
      SELECT MIN(id) AS keep_id FROM rooms_self
      WHERE join_code IS NOT NULL AND join_code <> ''
      GROUP BY join_code
    ) k
  );

-- 1.3
ALTER TABLE rooms_self ADD UNIQUE KEY uk_rooms_join_code (join_code);

-- ---------------------------------------------------------------------------
-- 2. room_members_self：成员专注统计（排行 / 每日达标 / 正在专注）
--    每列一条，某条报 1060 只跳过那一条，不影响其它列。
-- ---------------------------------------------------------------------------

-- 2.1
ALTER TABLE room_members_self ADD COLUMN focus_minutes INT NOT NULL DEFAULT 0;

-- 2.2
ALTER TABLE room_members_self ADD COLUMN today_minutes INT NOT NULL DEFAULT 0;

-- 2.3
ALTER TABLE room_members_self ADD COLUMN today_date VARCHAR(10) NULL;

-- 2.4
ALTER TABLE room_members_self ADD COLUMN streak_days INT NOT NULL DEFAULT 0;

-- 2.5
ALTER TABLE room_members_self ADD COLUMN total_days INT NOT NULL DEFAULT 0;

-- 2.6
ALTER TABLE room_members_self ADD COLUMN last_met_date VARCHAR(10) NULL;

-- 2.7
ALTER TABLE room_members_self ADD COLUMN focusing TINYINT(1) NOT NULL DEFAULT 0;

-- 2.8
ALTER TABLE room_members_self ADD COLUMN last_active_at BIGINT NULL;

-- 2.9
ALTER TABLE room_members_self ADD COLUMN updated_at BIGINT NULL;

-- 2.10 旧版把 room_id 建成 CHAR(36)（UUID 时代），现在存房间号，统一成 VARCHAR(32)。
--      已有数据是 6 位字符串，长度收窄不会丢内容；已宽于 32 时跳过即可。
ALTER TABLE room_members_self MODIFY COLUMN room_id VARCHAR(32) NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. 新增 user_data_self（三端互通的用户数据）
--    一条完整的 CREATE，直接整条执行。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_data_self (
  user_id    VARCHAR(128) NOT NULL,
  tasks      LONGTEXT     NULL,
  records    LONGTEXT     NULL,
  stats      LONGTEXT     NULL,
  profile    LONGTEXT     NULL,
  updated_at BIGINT       NULL,
  PRIMARY KEY (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- 4. 新增 ai_usage_self（AI 每日配额；列名 used 不能改成 count）
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_usage_self (
  id         BIGINT       NOT NULL AUTO_INCREMENT,
  user_id    VARCHAR(128) NOT NULL,
  usage_date VARCHAR(10)  NOT NULL,
  used       INT          NOT NULL DEFAULT 0,
  last_at    BIGINT       NULL,
  created_at BIGINT       NULL,
  updated_at BIGINT       NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_ai_usage_user_date (user_id, usage_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- 5. 可选回填：给还没有加入码的旧房间补一个 8 位码（与云函数 randomJoinCode() 同规则）。
--    幂等；若编辑器不支持 MD5/IFNULL 等函数，可跳过——房间页只是分享文案取不到码，
--    下次调用 room.listMine 时前端会自动兜底。
-- ---------------------------------------------------------------------------
UPDATE rooms_self
SET join_code = UPPER(SUBSTRING(MD5(CONCAT('qf-', room_no, '-', IFNULL(created_at, 0))), 1, 8))
WHERE join_code IS NULL OR join_code = '';

-- ---------------------------------------------------------------------------
-- 6. 2026-12-04 补齐（邮箱登录 / 成员昵称 / 专注日历 / 默认值）
-- ---------------------------------------------------------------------------

-- 6.1 users_self.phone：邮箱登录复用 phone 列，需放宽到 128 且非空。
--     ⚠️ 若库内已有 NULL 手机号账号，先补值再执行本句，否则会报 1138。
ALTER TABLE users_self MODIFY COLUMN phone VARCHAR(128) NOT NULL;

-- 6.2 邮箱验证码表（邮箱登录必需；缺失会导致 auth.email.* 直接失败）
CREATE TABLE IF NOT EXISTS email_codes_self (
  email      VARCHAR(128) NOT NULL,
  code       VARCHAR(8)   NOT NULL,
  expire_at  BIGINT       NOT NULL,
  used       TINYINT      NOT NULL DEFAULT 0,
  created_at BIGINT       NULL,
  PRIMARY KEY (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 6.3 成员昵称（room.get 优先用成员表昵称，缺失再 join users_self.username）
ALTER TABLE room_members_self ADD COLUMN nickname VARCHAR(50) NULL;

-- 6.4 成员专注日历（JSON 数组，结算时写入）
ALTER TABLE room_members_self ADD COLUMN focus_days JSON NULL;

-- 6.5 daily_min 默认值统一为 30（早期脚本建成了 0）
ALTER TABLE rooms_self MODIFY COLUMN daily_min INT NOT NULL DEFAULT 30;

-- 6.6 room_no 去掉默认 ''（早期默认值在 UNIQUE 下会在漏写时产生冲突）
ALTER TABLE rooms_self MODIFY COLUMN room_no VARCHAR(32) NOT NULL;

-- 6.7 user_data_self 若早期被建成 JSON 列，统一转 LONGTEXT（写入更宽容）
ALTER TABLE user_data_self
  MODIFY COLUMN tasks   LONGTEXT NULL,
  MODIFY COLUMN records LONGTEXT NULL,
  MODIFY COLUMN stats   LONGTEXT NULL,
  MODIFY COLUMN profile LONGTEXT NULL;
