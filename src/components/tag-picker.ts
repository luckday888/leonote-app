// 标签选择器：内联 chips + 列表，支持过滤、新建与全量保存

import { el, clear } from '../core/dom';
import type { Tag } from '../ipc/tags';

export interface TagPickerOptions {
  tags: Tag[];
  selectedPids: string[];
  onCreate(name: string): Promise<Tag>;
  onChange(pids: string[]): Promise<void>;
  onError(error: unknown): void;
}

/** 笔记标签选择器 */
export class TagPicker {
  private tags: Tag[];
  private selected: Set<string>;
  private readonly chipsHost: HTMLElement;
  private readonly addButton: HTMLButtonElement;
  private list: HTMLElement | null = null;
  private search: HTMLInputElement | null = null;

  constructor(
    private readonly container: HTMLElement,
    private readonly options: TagPickerOptions,
  ) {
    this.tags = [...options.tags];
    this.selected = new Set(options.selectedPids);
    this.container.classList.add('tag-picker');
    this.chipsHost = el('span', { class: 'tag-picker-chips' });
    this.addButton = el('button', { class: 'tag-add', type: 'button' }, '+ 标签');
    this.addButton.addEventListener('click', (event) => {
      event.stopPropagation();
      if (this.list) this.close();
      else this.open();
    });
    this.container.append(this.chipsHost, this.addButton);
    this.renderChips();
  }

  destroy(): void {
    this.close();
    clear(this.container);
    this.container.classList.remove('tag-picker');
  }

  private renderChips(): void {
    clear(this.chipsHost);
    for (const tag of this.tags.filter((item) => this.selected.has(item.pid))) {
      const chip = el('span', { class: 'tag-chip' }, tag.name);
      const remove = el('button', { 'aria-label': `移除标签 ${tag.name}` }, '×');
      remove.addEventListener('click', () => {
        void this.save(new Set([...this.selected].filter((pid) => pid !== tag.pid)));
      });
      chip.appendChild(remove);
      this.chipsHost.appendChild(chip);
    }
  }

  private open(): void {
    const list = el('div', { class: 'tag-picker-list' });
    const search = el('input', {
      class: 'input tag-picker-search',
      placeholder: '搜索或新建标签',
      'aria-label': '标签名称',
    });
    const options = el('div', { class: 'tag-picker-options' });
    const footer = el('div', { class: 'tag-picker-footer' });
    const done = el('button', { class: 'button button-secondary button-small' }, '完成');
    done.addEventListener('click', () => {
      void this.save(new Set(this.selected)).then((saved) => {
        if (saved) this.close();
      });
    });
    footer.appendChild(done);
    list.append(search, options, footer);
    document.body.appendChild(list);
    this.list = list;
    this.search = search;
    const rect = this.addButton.getBoundingClientRect();
    list.style.left = `${Math.max(8, rect.left)}px`;
    list.style.top = `${Math.min(rect.bottom + 4, window.innerHeight - 300)}px`;
    search.addEventListener('input', () => this.renderOptions());
    search.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this.close();
      if (event.key === 'Enter') {
        event.preventDefault();
        this.createFromSearch();
      }
    });
    document.addEventListener('mousedown', this.onDocumentMousedown, true);
    this.renderOptions();
    search.focus();
  }

  private close(): void {
    if (!this.list) return;
    this.list.remove();
    this.list = null;
    this.search = null;
    document.removeEventListener('mousedown', this.onDocumentMousedown, true);
  }

  private readonly onDocumentMousedown = (event: MouseEvent): void => {
    const target = event.target as Node | null;
    if (target && (this.container.contains(target) || this.list?.contains(target))) return;
    this.close();
  };

  private renderOptions(): void {
    const options = this.list?.querySelector('.tag-picker-options') as HTMLElement | null;
    if (!options || !this.search) return;
    clear(options);
    const keyword = this.search.value.trim().toLocaleLowerCase();
    for (const tag of this.tags.filter((item) => item.name.toLocaleLowerCase().includes(keyword))) {
      const label = el('label', { class: `tag-option${this.selected.has(tag.pid) ? ' is-active' : ''}` });
      const checkbox = el('input', { type: 'checkbox', value: tag.pid });
      checkbox.checked = this.selected.has(tag.pid);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) {
          this.selected.add(tag.pid);
          label.classList.add('is-active');
        } else {
          this.selected.delete(tag.pid);
          label.classList.remove('is-active');
        }
      });
      label.append(checkbox, el('span', {}, tag.name));
      options.appendChild(label);
    }
    if (keyword && !this.tags.some((tag) => tag.name.toLocaleLowerCase() === keyword)) {
      const create = el('button', { class: 'tag-create', type: 'button' }, `新建“${this.search.value.trim()}”`);
      create.addEventListener('click', () => this.createFromSearch());
      options.appendChild(create);
    }
  }

  private createFromSearch(): void {
    const name = this.search?.value.trim();
    if (!name) return;
    void (async () => {
      try {
        const created = await this.options.onCreate(name);
        // 后端命中同名标签时会直接返回现有标签，不能再塞一遍造成重复项
        if (!this.tags.some((tag) => tag.pid === created.pid)) this.tags.push(created);
        this.selected.add(created.pid);
        if (this.search) this.search.value = '';
        this.renderChips();
        this.renderOptions();
      } catch (err) {
        this.options.onError(err);
      }
    })();
  }

  private async save(selected: Set<string>): Promise<boolean> {
    try {
      await this.options.onChange([...selected]);
      this.selected = new Set(selected);
      this.renderChips();
      return true;
    } catch (err) {
      this.options.onError(err);
      return false;
    }
  }
}
