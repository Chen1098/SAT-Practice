-- D1 数据库结构。初始化 / 升级：
--   npx wrangler d1 execute sat-practice --remote --file worker/schema.sql
CREATE TABLE IF NOT EXISTS users (
  username TEXT PRIMARY KEY,        -- 小写，用于登录匹配
  display  TEXT NOT NULL,           -- 显示用（保留大小写）
  salt     TEXT NOT NULL,           -- hex
  hash     TEXT NOT NULL,           -- PBKDF2-SHA256, 100000 次, hex
  created  INTEGER NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0   -- 管理员能看所有人的记录（add_user.py --admin）
);
-- 2026-11-27 之前建的库没有 is_admin，补一次（重复执行会报 duplicate column，可忽略）：
--   npx wrangler d1 execute sat-practice --remote --command "ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0"
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,      -- SHA-256(cookie 里的随机 token)
  username   TEXT NOT NULL,
  expires    INTEGER NOT NULL
);
-- 每个人的全部记录（作答、轮次、标记、单词本）存成一份 JSON
CREATE TABLE IF NOT EXISTS userdata (
  username TEXT PRIMARY KEY,
  data     TEXT NOT NULL,
  updated  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS login_failures (
  username TEXT NOT NULL,
  ts       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_failures ON login_failures (username, ts);
