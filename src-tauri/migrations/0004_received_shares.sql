-- 0004_received_shares：本地收到的分享缓存表
-- 收到的分享列表以服务端为准，每次成功拉取后整表替换；
-- 离线时直接读本地缓存渲染，保证断网仍能看到已同步过的共享内容。
-- 唯一键用 (target_type, target_pid)：同一目标对当前账号只保留一条有效分享。

CREATE TABLE IF NOT EXISTS received_shares (
  target_type  TEXT NOT NULL,
  target_pid   TEXT NOT NULL,
  target_title TEXT NOT NULL DEFAULT '',
  permission   TEXT NOT NULL DEFAULT 'read',
  owner_email  TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL DEFAULT '',
  updated_at   TEXT NOT NULL,
  PRIMARY KEY (target_type, target_pid)
);

CREATE INDEX IF NOT EXISTS idx_received_shares_created
  ON received_shares(created_at DESC);
