// 服务器配置视图：首启向导，填写服务器地址并保存
// C1 阶段为唯一入口视图（登录页在 C1-5 联调后接入）

import type { SessionInfo } from '../ipc/session';
import { configureServer } from '../ipc/session';
import { errorText } from '../core/messages';
import { el, clear } from '../core/dom';

/** 渲染服务器配置视图到 root */
export function renderServerConfig(root: HTMLElement, session: SessionInfo): void {
  clear(root);

  const card = el('div', { class: 'server-config' });

  const title = el('h1', {}, 'Leonote');
  const subtitle = el('p', { class: 'muted' }, '请填写你的 Leonote 服务器地址');

  const form = el('form', { class: 'server-config-form' });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = input.value.trim();
    if (!url) {
      errBox.textContent = '服务器地址不能为空';
      return;
    }
    errBox.textContent = '';
    try {
      await configureServer(url);
      // 保存成功：提示用户（后续里程碑跳转登录页）
      status.textContent = `已保存：${url}`;
    } catch (err) {
      errBox.textContent = errorText(err as { code: string; message: string });
    }
  });

  const input = el('input', {
    type: 'text',
    placeholder: 'https://notes.example.com',
    value: session.server_url,
    spellcheck: 'false',
  });
  input.autocomplete = 'off';

  const submit = el('button', { type: 'submit', class: 'primary' }, '保存并继续');
  const errBox = el('div', { class: 'error' });
  const status = el('div', { class: 'status' });

  form.append(input, submit, errBox, status);
  card.append(title, subtitle, form);
  root.appendChild(card);
}