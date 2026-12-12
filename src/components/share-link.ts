// 分享链接入口：粘贴当前服务器链接并进入内建匿名只读页

import { el } from '../core/dom';
import { navigate } from '../router';
import { desktopOpenShare } from '../ipc/desktop';
import { openModal } from './modal';

export function openShareLinkDialog(): void {
  const form = el('form', { class: 'settings-form' });
  const input = el('input', {
    class: 'input',
    type: 'text',
    placeholder: '粘贴 /s/{token} 或完整分享链接',
    required: 'true',
    spellcheck: 'false',
  });
  const error = el('p', { class: 'error', role: 'alert' });
  const actions = el('div', { class: 'modal-actions' });
  const cancel = el('button', { type: 'button' }, '取消');
  const submit = el('button', { class: 'primary', type: 'submit' }, '打开分享');
  actions.append(cancel, submit);
  form.append(input, error, actions);
  const close = openModal({ title: '打开分享链接', content: form });
  cancel.addEventListener('click', close);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    submit.disabled = true;
    void desktopOpenShare(input.value.trim())
      .then((token) => {
        close();
        navigate(`/share?token=${encodeURIComponent(token)}`);
      })
      .catch((reason: unknown) => {
        error.textContent = reason && typeof reason === 'object' && 'message' in reason
          ? String(reason.message)
          : '分享链接无效';
      })
      .finally(() => {
        submit.disabled = false;
      });
  });
  input.focus();
}
