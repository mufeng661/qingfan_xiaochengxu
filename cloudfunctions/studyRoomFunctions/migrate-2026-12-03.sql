-- 青番 · 已有库升级脚本（2026-12-03）
--
-- ⚠️ CloudBase 的「SQL 编辑器」一次只执行一条语句：把下面多条整段粘贴进去，
--    执行到第二条就会报 1064（near 'ALTER TABLE ...'）。
--    请**一次复制一条**执行；或者在编辑器里只选中那一行再点「运行」。
--
-- 报错对照：
--   1060 Duplicate column name  → 该列已存在，跳过这条
--   1061 Duplicate key name     → 该索引已存在，跳过这条
--   其它报错请把语句和报错一起发出来
--
-- 新环境不要跑本文件，直接按 schema.sql 逐条建表。

-- ---------------------------------------------------------------------------
-- 1. rooms_self：8 位加入码 + 每日最低专注分钟
-- ---------------------------------------------------------------------------

-- 1.1
ALTER TABLE rooms_self ADD COLUMN join_code CHAR(8) NULL;

-- 1.2
ALTER TABLE rooms_self ADD COLUMN daily_min INT NOT NULL DEFAULT 0;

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

-- 2.10 旧版把 room_id 建成 CHAR(36)（UUID 时代），现在存 6 位房间号，统一成 VARCHAR(32)。
--      已有数据是 6 位字符串，长度收窄不会丢内容；已宽于 32 时跳过即可。
ALTER TABLE room_members_self MODIFY COLUMN room_id VARCHAR(32) NOT NULL;

-- ---------------------------------------------------------------------------
-- 3. 新增 user_data_self（三端互通的用户数据）
--    一条完整的 CREATE，直接整条执行。
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_data_self (
  id         BIGINT       NOT NULL AUTO_INCREMENT,
  user_id    VARCHAR(128) NOT NULL,
  tasks      LONGTEXT     NULL,
  records    LONGTEXT     NULL,
  stats      LONGTEXT     NULL,
  profile    LONGTEXT     NULL,
  created_at BIGINT       NULL,
  updated_at BIGINT       NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_user_data_user (user_id)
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
