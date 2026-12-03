-- 青番 · CloudBase（MySQL）建表脚本（与线上结构一致）
--
-- 用法：新环境建库。**CloudBase 的 SQL 编辑器一次只提交一条语句**——
--       请逐个 CREATE TABLE 复制执行（或只选中那一整段再点「运行」），
--       否则第二条会报 1064。用命令行 mysql 客户端时可以整段执行。
--       脚本幂等（IF NOT EXISTS），可重复运行。
-- 已有库升级不要执行本文件（CREATE TABLE IF NOT EXISTS 不会给旧表补列），
-- 请按 migrate-2026-12-03.sql 逐条补列。
--
-- 表前缀统一 _self，与云函数里 db.from("xxx_self") 对应。

-- 账号：phone 列同时承载「手机号 / 邮箱」两种账号标识（邮箱登录复用此列，保证 userId 语义不变）
CREATE TABLE IF NOT EXISTS users_self (
  id            BIGINT       NOT NULL AUTO_INCREMENT,
  phone         VARCHAR(128) NOT NULL,
  username      VARCHAR(50)  NOT NULL,
  password_hash VARCHAR(255) NULL,
  password_salt VARCHAR(64)  NULL,
  avatar_seed   VARCHAR(10)  NULL,
  bio           VARCHAR(255) NULL,
  created_at    BIGINT       NULL,
  updated_at    BIGINT       NULL,
  -- 预留：第三方登录身份列（当前未使用；接入时直接复用）
  wx_openid     VARCHAR(64)  NULL,
  wx_unionid    VARCHAR(64)  NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_users_phone (phone),
  UNIQUE KEY uk_users_wx_openid (wx_openid),
  UNIQUE KEY uk_users_wx_unionid (wx_unionid)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 自习室房间：room_no 为 6 位对外房间号；join_code 为 8 位分享加入码（唯一）
CREATE TABLE IF NOT EXISTS rooms_self (
  id            BIGINT       NOT NULL AUTO_INCREMENT,
  room_no       VARCHAR(32)  NOT NULL,
  join_code     VARCHAR(8)   NULL,
  -- 每日最低专注分钟，0 = 不设限（room.settle 据此移出未达标成员）；默认 30
  daily_min     INT          NOT NULL DEFAULT 30,
  name          VARCHAR(60)  NOT NULL,
  owner_id      VARCHAR(128) NOT NULL,
  password_hash VARCHAR(255) NULL,
  password_salt VARCHAR(64)  NULL,
  is_deleted    TINYINT(1)   NOT NULL DEFAULT 0,
  created_at    BIGINT       NULL,
  updated_at    BIGINT       NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_rooms_room_no (room_no),
  UNIQUE KEY uk_rooms_join_code (join_code),
  KEY idx_rooms_owner (owner_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 房间成员：focus_minutes 用于成员排行；today_* 每日重置；streak/total 由 room.settle 累计；
-- nickname/focus_days 随加入/结算写入（focus_days 为 JSON 数组）
CREATE TABLE IF NOT EXISTS room_members_self (
  id             BIGINT       NOT NULL AUTO_INCREMENT,
  room_id        VARCHAR(32)  NOT NULL,
  user_id        VARCHAR(128) NOT NULL,
  role           VARCHAR(20)  NOT NULL DEFAULT 'member',
  joined_at      BIGINT       NULL,
  focus_minutes  INT          NOT NULL DEFAULT 0,
  today_minutes  INT          NOT NULL DEFAULT 0,
  today_date     CHAR(10)     NULL,
  streak_days    INT          NOT NULL DEFAULT 0,
  total_days     INT          NOT NULL DEFAULT 0,
  last_met_date  CHAR(10)     NULL,
  focusing       TINYINT(1)   NOT NULL DEFAULT 0,
  last_active_at BIGINT       NULL,
  updated_at     BIGINT       NULL,
  nickname       VARCHAR(50)  NULL,
  focus_days     JSON         NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_room_user (room_id, user_id),
  KEY idx_members_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 房间留言（许愿墙）
CREATE TABLE IF NOT EXISTS comments_self (
  id            BIGINT       NOT NULL AUTO_INCREMENT,
  project_id    VARCHAR(64)  NOT NULL,
  parent_id     BIGINT       NULL,
  root_id       BIGINT       NULL,
  reply_to_name VARCHAR(50)  NULL,
  nickname      VARCHAR(50)  NULL,
  avatar        VARCHAR(512) NULL,
  content       TEXT         NULL,
  user_id       VARCHAR(128) NULL,
  role          VARCHAR(20)  NULL,
  platform      VARCHAR(20)  NULL,
  likes         INT          NOT NULL DEFAULT 0,
  liked_by      JSON         NULL,
  is_deleted    TINYINT(1)   NOT NULL DEFAULT 0,
  created_at    BIGINT       NULL,
  updated_at    BIGINT       NULL,
  PRIMARY KEY (id),
  KEY idx_comments_project (project_id),
  KEY idx_comments_parent (parent_id),
  KEY idx_comments_root (root_id),
  KEY idx_comments_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 三端互通的用户数据：tasks/records/stats/profile 存 JSON 字符串（LONGTEXT，
-- 不会因个别字段非法而让整次保存失败）；profile 走字段级合并，其余整块覆盖。
CREATE TABLE IF NOT EXISTS user_data_self (
  user_id    VARCHAR(128) NOT NULL,
  tasks      LONGTEXT     NULL,
  records    LONGTEXT     NULL,
  stats      LONGTEXT     NULL,
  profile    LONGTEXT     NULL,
  updated_at BIGINT       NULL,
  PRIMARY KEY (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- AI 用量（每人每天一行）
-- 注意：列名必须叫 used，不能叫 count —— CloudBase rdb 会把 count 当聚合函数。
CREATE TABLE IF NOT EXISTS ai_usage_self (
  id         BIGINT       NOT NULL AUTO_INCREMENT,
  user_id    VARCHAR(128) NOT NULL,
  usage_date CHAR(10)     NOT NULL,
  used       INT          NOT NULL DEFAULT 0,
  last_at    BIGINT       NULL,
  created_at BIGINT       NULL,
  updated_at BIGINT       NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_ai_usage_user_date (user_id, usage_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- 邮箱验证码（邮箱登录）：每人一行，重发覆盖；expire_at/created_at 为毫秒时间戳
CREATE TABLE IF NOT EXISTS email_codes_self (
  email      VARCHAR(128) NOT NULL,
  code       VARCHAR(8)   NOT NULL,
  expire_at  BIGINT       NOT NULL,
  used       TINYINT      NOT NULL DEFAULT 0,
  created_at BIGINT       NULL,
  PRIMARY KEY (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
