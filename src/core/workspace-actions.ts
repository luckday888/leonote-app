// 应用层与工作台之间的桌面动作桥接：工作台未就绪时保留一次新建请求。

export interface WorkspaceDesktopActions {
  createNote(): void;
  /** 打开共享给我的笔记 */
  openNote(pid: string): void;
  /** 打开共享给我的笔记本 */
  openNotebook(pid: string): void;
}

let current: WorkspaceDesktopActions | null = null;
let pendingNewNote = false;
let pendingTarget: { kind: 'note' | 'notebook'; pid: string } | null = null;

/** 工作台完成首次数据加载后注册；销毁时注销，避免操作隐藏页面。 */
export function registerWorkspaceDesktopActions(actions: WorkspaceDesktopActions): () => void {
  current = actions;
  if (pendingNewNote) {
    pendingNewNote = false;
    actions.createNote();
  }
  if (pendingTarget) {
    const target = pendingTarget;
    pendingTarget = null;
    if (target.kind === 'note') actions.openNote(target.pid);
    else actions.openNotebook(target.pid);
  }
  return () => {
    if (current === actions) current = null;
  };
}

/** 当前工作台可直接执行，否则等待路由挂载并完成首次加载。 */
export function requestDesktopNewNote(): void {
  if (current) {
    current.createNote();
    return;
  }
  pendingNewNote = true;
}

/** 请求工作台打开指定笔记；工作台未就绪时保留一次待处理请求。 */
export function requestOpenSharedNote(pid: string): void {
  if (current) {
    current.openNote(pid);
    return;
  }
  pendingTarget = { kind: 'note', pid };
}

/** 请求工作台打开指定笔记本；工作台未就绪时保留一次待处理请求。 */
export function requestOpenSharedNotebook(pid: string): void {
  if (current) {
    current.openNotebook(pid);
    return;
  }
  pendingTarget = { kind: 'notebook', pid };
}
