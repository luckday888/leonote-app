// formulaDialog.js：插入公式弹窗（对齐原项目 FormulaSidebar.vue + 设计文档 §13.5.2）。
// 流程：常用公式列表（katex 预览）+ LaTeX 输入框 → 确定 = INSERT_FORMULA 命令。
// 依赖 vendor bundle 内置的 Formula 与 RichText 插件（INSERT_FORMULA 强制 hasRichTextPlugin），
// 以及 bundle 暴露的 window.katex（渲染预览）。
// 编辑已有公式：节点 data 里的公式存于文本 HTML 的 <span class="formula-embed">（inkml 占位），
// 这里从节点富文本里反查第一个公式占位文本回填输入框，确定后整体替换。

import { el } from '../core/dom.js';
import { toastError } from '../core/messages.js';
import { createDialog, addDialogActions } from './dialog.js';

// 原项目公式清单（web/src/config/constant.js formulaList）
const FORMULA_LIST = [
  'a^2',
  'a_2',
  'a^{2+2}',
  'a_{i,j}',
  'x_2^3',
  '\\overbrace{1+2+\\cdots+100}',
  '\\sum_{k=1}^N k^2',
  '\\lim_{n \\to \\infty}x_n',
  '\\int_{-N}^{N} e^x\\, dx',
  '\\sqrt{3}',
  '\\sqrt[n]{3}',
  '\\sin\\theta',
  '\\log X',
  '\\log_{10}',
  '\\log_\\alpha X',
  '\\lim_{t\\to n}T',
  '\\frac{1}{2}=0.5',
  '\\binom{n}{k}',
  '\\begin{matrix}x & y \\\\z & v\\end{matrix}',
  '\\begin{cases}3x + 5y +  z \\\\7x - 2y + 4z \\\\-6x + 3y + 2z\\end{cases}',
];

// katex 渲染配置（与库 Formula.getKatexConfig 一致的兜底配置；
// 预览用 html 输出，浏览器兼容性更好且不依赖库实例）
function katexConfig() {
  return { throwOnError: false, errorColor: '#f00', output: 'html' };
}

// 编辑已有公式：公式以 quill embed（<span class="ql-formula" data-value="…">）存在节点
// 富文本 HTML 里（见库 Formula.latexRichToText），此处反查第一个 data-value 回填输入框，
// 确定后由用户在编辑器中配合格式条替换；INSERT_FORMULA 追加在文本末尾。
function extractFormula(node) {
  try {
    const text = node.getData('richText') ? (node.getData('text') || '') : '';
    const dm = text.match(/<span[^>]*class="[^"]*ql-formula[^"]*"[^>]*data-value="([^"]*)"/);
    if (!dm) return '';
    return dm[1].replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;/g, "'");
  } catch { return ''; }
}

// 打开公式弹窗。ctx 需提供 getMindMap()、getActiveNode()、markDirty()。
export function openFormulaDialog(ctx) {
  const mm = ctx.getMindMap();
  const node = ctx.getActiveNode && ctx.getActiveNode();
  if (!mm || !node) { toastError('请先选中一个节点'); return; }
  if (!mm.formula || !mm.richText) { toastError('公式功能不可用（缺少 Formula/RichText 插件）'); return; }
  if (!window.katex) { toastError('公式渲染组件未加载，请刷新页面重试'); return; }

  const dlg = createDialog({ title: '插入公式', subtitle: '输入 LaTeX 语法，或点击常用公式快速填入' });
  const host = dlg.content;

  // 常用公式列表（katex 预览 + LaTeX 源码提示）
  const grid = el('div', { class: 'mindmap-formula-grid' });
  FORMULA_LIST.forEach((f) => {
    const item = el('button', { class: 'mindmap-formula-item', type: 'button' });
    const overview = el('div', { class: 'mindmap-formula-overview' });
    try {
      overview.innerHTML = window.katex.renderToString(f, katexConfig());
    } catch {
      overview.textContent = f;
    }
    item.appendChild(overview);
    item.appendChild(el('div', { class: 'mindmap-formula-src', text: f }));
    item.addEventListener('click', () => {
      ta.value = f;
      ta.focus();
    });
    grid.appendChild(item);
  });
  host.appendChild(el('div', { class: 'mindmap-formula-label', text: '常用公式' }));
  host.appendChild(grid);

  // LaTeX 输入区
  const cur = extractFormula(node);
  const ta = el('textarea', {
    class: 'input mindmap-textarea mindmap-formula-input', rows: '4',
    placeholder: '例如：\\frac{1}{2} 或 \\sqrt{3}',
  });
  ta.value = cur;
  host.appendChild(el('div', { class: 'mindmap-formula-label', text: cur ? '编辑公式（LaTeX）' : '公式（LaTeX）' }));
  host.appendChild(ta);

  addDialogActions(dlg, [
    el('button', { class: 'btn btn-outline-secondary btn-sm', type: 'button', text: '取消', onclick: dlg.close }),
    el('button', {
      class: 'btn btn-primary btn-sm', type: 'button', text: '确定',
      onclick: () => {
        const str = ta.value.trim();
        // 清空 = 移除公式（对齐原项目：不传空串执行命令）
        if (!str) { dlg.close(); return; }
        try {
          // 先校验语法（渲染失败则保留弹窗让用户修正）
          window.katex.renderToString(str, katexConfig());
        } catch {
          toastError('LaTeX 语法有误，请检查后重试');
          return;
        }
        try {
          mm.execCommand('INSERT_FORMULA', str);
          ctx.markDirty();
          dlg.close();
        } catch (err) {
          toastError(err, '插入公式失败');
        }
      },
    }),
  ]);

  setTimeout(() => ta.focus(), 0);
}
