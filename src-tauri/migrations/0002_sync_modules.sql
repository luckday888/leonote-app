-- 0002_sync_modules：离线同步补充迁移
-- 仅做增量变更，不修改 0001；所有时间均为 UTC ISO8601 字符串

-- 出站重试需要的调度字段；空 next_attempt_at 表示立即可回放
ALTER TABLE outbound_ops ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
ALTER TABLE outbound_ops ADD COLUMN next_attempt_at TEXT;
CREATE INDEX idx_outbound_fifo_schedule
  ON outbound_ops(status, next_attempt_at, id);

-- 待上传文件的失败现场与重试次数；文件本体仍在应用 pending 目录
ALTER TABLE pending_uploads ADD COLUMN retries INTEGER NOT NULL DEFAULT 0;
ALTER TABLE pending_uploads ADD COLUMN last_error TEXT;
ALTER TABLE pending_uploads ADD COLUMN updated_at TEXT NOT NULL DEFAULT '';
CREATE INDEX idx_pending_uploads_status ON pending_uploads(status, id);
CREATE INDEX idx_pending_uploads_note ON pending_uploads(note_temp_pid, status, id);

-- 常用离线查询索引
CREATE INDEX idx_files_note ON files(note_pid, kind);
CREATE INDEX idx_conflicts_note_state ON conflicts(note_pid, state, id);

-- Todo 文件夹（邻接表）；服务端没有文件夹同步事件，必须周期全量对账
CREATE TABLE todo_folders (
  pid         TEXT PRIMARY KEY,          -- 离线创建时为 t_ 前缀临时 pid
  parent_pid  TEXT,                      -- 可引用临时文件夹 pid
  owner_pid   TEXT NOT NULL,
  title       TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT,
  dirty       INTEGER NOT NULL DEFAULT 0 -- 本地变更未回放，full reconcile 时保留
);
CREATE INDEX idx_todo_folders_parent ON todo_folders(parent_pid, deleted_at, sort_order);
CREATE INDEX idx_todo_folders_owner ON todo_folders(owner_pid, deleted_at, updated_at);

-- Todo 事项；列表查询不上正文大字段，note 仅保存事项备注
CREATE TABLE todos (
  pid         TEXT PRIMARY KEY,
  server_pid  TEXT,                      -- 创建回放后回填正式 pid
  folder_pid  TEXT,                      -- NULL 为未分类
  owner_pid   TEXT NOT NULL,
  title       TEXT NOT NULL,
  note        TEXT,
  done        INTEGER NOT NULL DEFAULT 0,
  priority    INTEGER NOT NULL DEFAULT 0,
  due_at      TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT,
  dirty       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_todos_server ON todos(server_pid);
CREATE INDEX idx_todos_folder ON todos(folder_pid, deleted_at, done, sort_order, created_at);
CREATE INDEX idx_todos_owner_due ON todos(owner_pid, deleted_at, due_at);

-- 思维导图文件夹（邻接表）
CREATE TABLE mindmap_folders (
  pid         TEXT PRIMARY KEY,
  parent_pid  TEXT,
  owner_pid   TEXT NOT NULL,
  title       TEXT NOT NULL,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT,
  dirty       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_mindmap_folders_parent
  ON mindmap_folders(parent_pid, deleted_at, sort_order);
CREATE INDEX idx_mindmap_folders_owner
  ON mindmap_folders(owner_pid, deleted_at, updated_at);

-- 思维导图元数据与详情同表；repo 列表 SQL 明确不读取 data/thumbnail
CREATE TABLE mindmaps (
  pid         TEXT PRIMARY KEY,
  server_pid  TEXT,
  folder_pid  TEXT,
  owner_pid   TEXT NOT NULL,
  title       TEXT NOT NULL,
  data        TEXT,                      -- 完整节点树 JSON，仅详情读写
  thumbnail   TEXT,                      -- data:image/...;base64,...，仅详情读写
  data_state  TEXT NOT NULL DEFAULT 'missing', -- missing/cached/dirty
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT,
  dirty       INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_mindmaps_server ON mindmaps(server_pid);
CREATE INDEX idx_mindmaps_folder ON mindmaps(folder_pid, deleted_at, updated_at);
CREATE INDEX idx_mindmaps_owner ON mindmaps(owner_pid, deleted_at, updated_at);

-- 思维导图附件元数据；附件本体不进入本地文件缓存，也不产生同步事件
CREATE TABLE mindmap_attachments (
  pid         TEXT PRIMARY KEY,
  owner_pid   TEXT NOT NULL,
  name        TEXT NOT NULL,
  mime_type   TEXT NOT NULL,
  size_bytes  INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  deleted_at  TEXT
);
CREATE INDEX idx_mindmap_attachments_owner
  ON mindmap_attachments(owner_pid, deleted_at, created_at);

-- 类型化同步元数据；单行表，通用扩展键仍可使用 0001 的 meta 表
CREATE TABLE sync_meta (
  id                                INTEGER PRIMARY KEY CHECK (id = 1),
  last_pull_seq                     INTEGER NOT NULL DEFAULT 0,
  bootstrap_done                    INTEGER NOT NULL DEFAULT 0,
  last_bootstrap_at                 TEXT,
  last_pull_at                      TEXT,
  last_push_at                      TEXT,
  last_success_at                   TEXT,
  last_error                        TEXT,
  todo_folders_reconciled_at        TEXT,
  todo_folders_next_reconcile_at    TEXT
);
INSERT INTO sync_meta (id) VALUES (1);
