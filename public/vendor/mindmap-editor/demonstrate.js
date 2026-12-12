// demonstrate.js：演示模式壳（Demonstrate 插件 + 页码/退出 UI）。
// 进入：mindMap.demonstrate.enter()；遮罩层自绘页码与退出钮；←/→/Esc 键由库接管，
// 点击画布翻页。填空模式：进入前确认，opt.openBlankMode 由用户选择。
// 演示态画布只读（临时 readonly），退出恢复并 render()。
//
// 库在 Esc 键与全屏退出时自行调用 demonstrate.exit()，因此退出的清理统一挂在
// 库的 exit_demonstrate 事件上，不依赖我们自己是否调用了 exit()。

import { el } from '../core/dom.js';
import { toastError } from '../core/messages.js';
import { openDemonstrateModeDialog } from './demonstrate-dialog.js';

let demoOverlay = null;
let demoActive = false;
let mindMap = null;
let demoPlugin = null;
let fallbackHost = null;
let restoreFullscreenExit = null;

// 打开/关闭演示模式；ctx 需提供 getMindMap()、markDirty()
export function toggleDemonstrate(ctx) {
  if (!mindMap) mindMap = ctx.getMindMap();
  if (!mindMap) { toastError('思维导图未加载'); return; }
  demoPlugin = mindMap.demonstrate;
  if (!demoPlugin) { toastError('演示插件未加载'); return; }
  if (demoActive) {
    exitDemonstrate();
  } else {
    // 先弹模式选择框，按用户选择决定是否开启填空模式，再进入演示。
    openDemonstrateModeDialog().then((withBlank) => {
      // 弹框期间用户可能已切换导图，重新校验实例仍有效
      if (!mindMap || !mindMap.demonstrate) return;
      enterDemonstrate(withBlank);
    });
  }
}

// 进入演示：withBlank 决定是否开启填空模式，再进只读态并进入演示。
function enterDemonstrate(withBlank) {
  try {
    // 库的 Demonstrate 插件监听 after_update_config 并合并 demonstrateConfig，
    // 此处即写 openBlankMode 开关。
    mindMap.updateConfig({ demonstrateConfig: { openBlankMode: withBlank } });
  } catch (e) { /* 配置失败时按库默认继续 */ }
  demoActive = true;
  mindMap.setMode('readonly');
  // 库在退出演示时统一 emit exit_demonstrate，UI 清理挂这里，避免 Esc 退出残留遮罩。
  mindMap.on('exit_demonstrate', onDemoExit);
  installWindowedDemonstrate();
  // 桌面 WebKit 不触碰原生全屏，只调用插件内部初始化。
  if (typeof demoPlugin._enter === 'function') demoPlugin._enter();
  else demoPlugin.enter();
  renderDemoUI();
  document.addEventListener('click', onDemoClick);
}

function installWindowedDemonstrate() {
  fallbackHost = mindMap && mindMap.el;
  if (!fallbackHost) return;
  fallbackHost.classList.add('mindmap-demo-windowed');
  document.body.classList.add('mindmap-demo-active');
  blockFullscreenExit();
}

// 屏蔽 document 上的原生全屏 API：桌面 WebKit 的请求/退出全屏在 Tauri 窗口里
// 会结束原生进程，演示模式改用窗口内固定定位画布，不触碰全屏。
function blockFullscreenExit() {
  if (restoreFullscreenExit) return;
  const saved = [];
  const exitKeys = ['exitFullscreen', 'webkitExitFullscreen', 'mozCancelFullScreen', 'msExitFullscreen'];
  const requestKeys = ['requestFullScreen', 'webkitRequestFullScreen', 'mozRequestFullScreen', 'msRequestFullscreen'];
  for (const key of [...exitKeys, ...requestKeys]) {
    const original = document[key];
    if (typeof original !== 'function') continue;
    saved.push([key, original]);
    try {
      document[key] = () => undefined;
    } catch {
      // 只读属性无法覆盖时忽略：此时未进入全屏，原生全屏调用不会被触发。
    }
  }
  restoreFullscreenExit = () => {
    for (const [key, original] of saved) {
      try {
        document[key] = original;
      } catch {
        // 恢复失败不影响后续流程。
      }
    }
    restoreFullscreenExit = null;
  };
}

function removeWindowedDemonstrate() {
  if (restoreFullscreenExit) {
    restoreFullscreenExit();
    restoreFullscreenExit = null;
  }
  if (!fallbackHost) return;
  fallbackHost.classList.remove('mindmap-demo-windowed');
  document.body.classList.remove('mindmap-demo-active');
  fallbackHost = null;
}

// 退出演示：恢复编辑态并清理浮层。
function exitDemonstrate() {
  if (!demoActive) return;
  demoActive = false;
  if (mindMap) {
    mindMap.off('exit_demonstrate', onDemoExit);
    try {
      mindMap.setMode('edit');
    } catch (e) { /* 忽略模式切换失败 */ }
    // 库 exit() 已还原演示前的数据快照，无需再标记未保存。
    if (demoPlugin) {
      try {
        demoPlugin.exit();
      } catch (e) { /* 忽略退出异常 */ }
    }
    // 容器隐藏时尺寸为 0，此时 render 会让库测量到零宽高并抛错。
    const canvas = mindMap && mindMap.el;
    if (canvas && canvas.offsetWidth && canvas.offsetHeight && typeof mindMap.render === 'function') {
      mindMap.render();
    }
  }
  removeDemoUI();
}

// 库自行退出（Esc / 全屏退出）时的回调：只清理浮层与状态，不再调库 exit()。
function onDemoExit() {
  demoActive = false;
  if (mindMap) {
    mindMap.off('exit_demonstrate', onDemoExit);
    try {
      mindMap.setMode('edit');
    } catch (e) { /* 忽略模式切换失败 */ }
  }
  removeDemoUI();
}

// 绘制页码与退出按钮浮层（挂在画布元素内，随全屏一起显示）。
function renderDemoUI() {
  if (demoOverlay) return;
  const stepLabel = el('span', { class: 'mindmap-demo-step', text: '1 / 1' });
  const exitBtn = el('button', {
    class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '退出演示',
    onclick: (e) => {
      e.stopPropagation();
      exitDemonstrate();
    },
  });
  demoOverlay = el('div', {
    class: 'mindmap-demo-overlay',
    style: 'position:absolute;left:0;right:0;bottom:16px;z-index:9998;display:flex;justify-content:center;pointer-events:none;',
  }, [
    el('div', { class: 'mindmap-demo-controls', style: 'pointer-events:auto;display:flex;gap:10px;align-items:center;' }, [stepLabel, exitBtn]),
  ]);
  const host = mindMap && mindMap.el;
  if (host) host.appendChild(demoOverlay);
  updateDemoStep();
}

// 刷新页码显示；库的 jump 不覆写，改为直接读当前步骤索引。
function updateDemoStep() {
  if (!demoOverlay || !demoPlugin) return;
  const cur = (demoPlugin.currentStepIndex || 0) + 1;
  const total = (demoPlugin.stepList && demoPlugin.stepList.length) || 0;
  const label = demoOverlay.querySelector('.mindmap-demo-step');
  if (label) label.textContent = cur + ' / ' + total;
}

// 清理浮层与全局监听。
function removeDemoUI() {
  if (demoOverlay) {
    demoOverlay.remove();
    demoOverlay = null;
  }
  document.removeEventListener('click', onDemoClick);
  removeWindowedDemonstrate();
}

// 点击画布翻到下一页（库的 keydown 已处理键盘翻页）。
function onDemoClick(e) {
  if (!demoActive) return;
  // 点击浮层控件不翻页。
  if (e.target.closest && e.target.closest('.mindmap-demo-controls')) return;
  if (!demoPlugin) return;
  demoPlugin.next();
  // 翻页后同步页码（库不派发该事件，这里按当前索引刷新）。
  setTimeout(updateDemoStep, 0);
}
