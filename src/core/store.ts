// 极简 store：get/set/subscribe，按域拆分实例
// 无事件总线、无框架依赖；同步/冲突等复杂状态靠本 store 纪律约束

/** 订阅函数的取消句柄 */
export type Unsubscribe = () => void;

/** 可订阅的极简状态容器 */
export interface Store<T> {
  get(): T;
  set(next: T): void;
  subscribe(listener: (value: T) => void): Unsubscribe;
}

/** 创建 store，initial 为初始值 */
export function createStore<T>(initial: T): Store<T> {
  let value = initial;
  const listeners = new Set<(v: T) => void>();

  function get(): T {
    return value;
  }

  function set(next: T): void {
    if (Object.is(value, next)) return;
    value = next;
    for (const l of listeners) l(value);
  }

  function subscribe(listener: (v: T) => void): Unsubscribe {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { get, set, subscribe };
}