-- 0001_init：本地 SQLite 初始建表
-- 本地表一经发布只增不改；破坏性变更走新增迁移
-- 时间统一 UTC ISO8601 字符串；容量字节用 INTEGER(i64)

-- 运行时杂项键值：last_pull_seq / bootstrap_done / server_base_url 缓存等
CREATE TABLE meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 当前登录用户与共享来源用户的最小资料缓存
CREATE TABLE users (
  pid        TEXT PRIMARY KEY,           -- 26 位 ULID
  username   TEXT NOT NULL,
  email      TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  is_admin   INTEGER NOT NULL DEFAULT 0,
  is_self    INTEGER NOT NULL DEFAULT 0  -- 当前登录用户
);

-- 笔记本（无限层级，自关联 parent_pid）
CREATE TABLE notebooks (
  pid         TEXT PRIMARY KEY,
  parent_pid  TEXT,                      -- 自关联，无限层级
  owner_pid   TEXT NOT NULL,
  title       TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  shared_role TEXT NOT NULL DEFAULT 'none', -- none/read/write（共享给我）
  deleted_at  TEXT,                      -- UTC；NULL 为正常
  updated_at  TEXT NOT NULL,
  dirty       INTEGER NOT NULL DEFAULT 0    -- 存在未回放的本地变更
);
CREATE INDEX idx_notebooks_parent ON notebooks(parent_pid);

-- 笔记元数据（正文另存 note_contents）
CREATE TABLE notes (
  pid              TEXT PRIMARY KEY,     -- 离线新建时为本地临时 ULID（t_ 前缀）
  server_pid       TEXT,                 -- 服务端正式 pid，回放创建后回填
  notebook_pid     TEXT NOT NULL,        -- 可能为临时 pid（引用 pid_map）
  owner_pid        TEXT NOT NULL,
  title            TEXT NOT NULL DEFAULT '',
  summary          TEXT NOT NULL DEFAULT '',
  content_type     TEXT NOT NULL,        -- html / markdown
  version          INTEGER NOT NULL DEFAULT 0, -- 最后一次服务端确认版本
  is_pinned        INTEGER NOT NULL DEFAULT 0,
  is_deleted       INTEGER NOT NULL DEFAULT 0,
  deleted_at       TEXT,
  content_state    TEXT NOT NULL DEFAULT 'missing', -- missing/cached/dirty
  is_conflict_copy INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL
);
CREATE INDEX idx_notes_nb ON notes(notebook_pid, is_deleted, updated_at);
CREATE INDEX idx_notes_server ON notes(server_pid);

-- 笔记正文（净化 HTML 或 markdown 原文）
CREATE TABLE note_contents (
  note_pid        TEXT PRIMARY KEY,
  content         TEXT NOT NULL,         -- 净化 HTML 或 markdown 原文
  rendered_html   TEXT,                  -- markdown 的服务端渲染结果
  fetched_version INTEGER,               -- 内容对应的服务端版本
  updated_at      TEXT NOT NULL
);

-- 标签（每用户独立）
CREATE TABLE tags (
  pid   TEXT PRIMARY KEY,
  name  TEXT NOT NULL,
  dirty INTEGER NOT NULL DEFAULT 0
);

-- 笔记与标签多对多
CREATE TABLE note_tags (
  note_pid TEXT NOT NULL,
  tag_pid  TEXT NOT NULL,
  PRIMARY KEY (note_pid, tag_pid)
);
CREATE INDEX idx_note_tags_tag ON note_tags(tag_pid);

-- 文件元数据缓存
CREATE TABLE files (
  pid           TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,           -- image/attachment/avatar
  note_pid      TEXT,
  original_name TEXT NOT NULL,
  mime          TEXT NOT NULL,
  size_bytes    INTEGER NOT NULL DEFAULT 0,
  local_path    TEXT,                    -- cache/files 下的已缓存路径
  cached_at     TEXT
);

-- 出站操作队列（离线编辑核心）
CREATE TABLE outbound_ops (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  op_type      TEXT NOT NULL,            -- notebook_create/note_create/note_save_content/...
  object_type  TEXT NOT NULL,            -- notebook/note/tag/...
  temp_pid     TEXT,                     -- 本地对象主键
  ref_pid      TEXT,                     -- 关联对象（如笔记归属笔记本）
  base_version INTEGER,                  -- 正文保存所基于的版本
  payload      TEXT NOT NULL DEFAULT '{}', -- 序列化请求体；附件占位先写本地路径
  status       TEXT NOT NULL DEFAULT 'pending', -- pending/sending/conflict/failed
  retries      INTEGER NOT NULL DEFAULT 0,
  last_error   TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX idx_outbound_status ON outbound_ops(status, id);

-- 临时 pid 与服务端 pid 映射（创建回放后写入，后续操作换绑）
CREATE TABLE pid_map (
  temp_pid    TEXT PRIMARY KEY,
  real_pid    TEXT NOT NULL,
  object_type TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

-- 409 冲突留档（供冲突对话框与副本生成）
CREATE TABLE conflicts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  note_pid       TEXT NOT NULL,
  server_version INTEGER NOT NULL,
  server_content TEXT,
  local_content  TEXT NOT NULL,
  state          TEXT NOT NULL DEFAULT 'open', -- open/kept_copy/discarded/copied
  created_at     TEXT NOT NULL
);

-- 待上传附件（离线时先落 pending 目录，创建/笔记回放后补传）
CREATE TABLE pending_uploads (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL,            -- image/attachment/avatar
  note_temp_pid TEXT,
  local_path   TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime         TEXT NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending', -- pending/uploaded/failed
  file_pid     TEXT,                     -- 上传成功后的服务端 pid
  created_at   TEXT NOT NULL
);

-- 本地全文索引（FTS5，unicode61 分词；离线检索兜底）
CREATE VIRTUAL TABLE notes_fts USING fts5(
  note_pid UNINDEXED,
  title,
  text,
  tokenize = 'unicode61'
);

-- 个人偏好缓存（JSON 整体，单行）
CREATE TABLE preferences_cache (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  payload    TEXT NOT NULL,
  updated_at TEXT NOT NULL
);