/**
 * Выбор модели: поле ввода со своим списком вместо <datalist>.
 *
 * Родной datalist показывает только варианты, похожие на уже введённое: если в поле стоит
 * gemini-flash-latest, остальных моделей не видно, пока не сотрёшь текст. Здесь список
 * при открытии показывается целиком, с пометками, а фильтруется лишь тогда, когда в поле
 * начали печатать. Своё имя модели по-прежнему можно ввести руками.
 */

export interface ModelOption {
  value: string;
  note: string;
}

export class ModelPicker {
  private readonly list: HTMLUListElement;
  private readonly toggle: HTMLButtonElement;
  private options: ModelOption[] = [];
  private shown: ModelOption[] = [];
  private active = -1;
  /** Список фильтруется только после того, как пользователь начал печатать. */
  private typed = false;

  /**
   * @param multi поле со списком через запятую (цепочка запасных моделей): выбор из
   * списка добавляет модель в конец или убирает её, а не заменяет всё поле.
   */
  constructor(
    private readonly input: HTMLInputElement,
    private readonly multi = false,
  ) {
    input.removeAttribute('list');
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'false');
    input.classList.add('pr-9');

    const wrap = document.createElement('div');
    wrap.className = 'model-picker';
    input.replaceWith(wrap);

    this.toggle = document.createElement('button');
    this.toggle.type = 'button';
    this.toggle.className = 'model-picker-toggle';
    this.toggle.tabIndex = -1;
    this.toggle.setAttribute('aria-label', 'Показать все модели');
    this.toggle.innerHTML =
      '<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    this.list = document.createElement('ul');
    this.list.className = 'model-picker-list';
    this.list.setAttribute('role', 'listbox');
    this.list.hidden = true;

    wrap.append(input, this.toggle, this.list);

    input.addEventListener('focus', () => this.open());
    input.addEventListener('click', () => this.open());
    input.addEventListener('blur', () => this.close());
    input.addEventListener('input', (event) => {
      // Событие, которое шлёт сам выбор из списка, фильтром не считается.
      if (!event.isTrusted) return;
      this.typed = true;
      this.open();
    });
    input.addEventListener('keydown', (event) => this.onKey(event));

    // mousedown, а не click: иначе поле успеет потерять фокус и список закроется раньше.
    this.toggle.addEventListener('mousedown', (event) => {
      event.preventDefault();
      if (this.list.hidden) {
        input.focus();
        this.open();
      } else {
        this.close();
      }
    });
    this.list.addEventListener('mousedown', (event) => {
      event.preventDefault();
      const item = (event.target as Element).closest<HTMLLIElement>('[data-index]');
      if (item) this.pick(Number(item.dataset['index']));
    });
  }

  setOptions(options: ModelOption[]): void {
    this.options = options;
    if (!this.list.hidden) this.render();
  }

  private open(): void {
    this.render();
    this.list.hidden = this.shown.length === 0;
    this.input.setAttribute('aria-expanded', String(!this.list.hidden));
  }

  private close(): void {
    this.list.hidden = true;
    this.typed = false;
    this.active = -1;
    this.input.setAttribute('aria-expanded', 'false');
  }

  private chosen(): string[] {
    return this.input.value
      .split(/[,\s]+/)
      .map((model) => model.trim())
      .filter(Boolean);
  }

  private render(): void {
    // В поле-списке фильтруем по слову, которое сейчас печатают, — после последней запятой.
    const typing = this.multi ? (this.input.value.split(',').pop() ?? '') : this.input.value;
    const query = this.typed ? typing.trim().toLowerCase() : '';
    this.shown = query ? this.options.filter((option) => option.value.toLowerCase().includes(query)) : this.options;
    const chosen = this.multi ? this.chosen() : [this.input.value.trim()];
    if (this.active >= this.shown.length) this.active = -1;

    this.list.replaceChildren(
      ...this.shown.map((option, index) => {
        const item = document.createElement('li');
        item.className = 'model-picker-item';
        item.dataset['index'] = String(index);
        item.setAttribute('role', 'option');
        item.setAttribute('aria-selected', String(chosen.includes(option.value)));
        if (index === this.active) item.classList.add('is-active');

        const name = document.createElement('span');
        name.className = 'model-picker-name';
        name.textContent = option.value;
        item.append(name);

        if (option.note) {
          const note = document.createElement('span');
          note.className = 'model-picker-note';
          note.textContent = option.note;
          item.append(note);
        }
        return item;
      }),
    );
    this.list.hidden = this.shown.length === 0;
  }

  private pick(index: number): void {
    const option = this.shown[index];
    if (!option) return;
    if (this.multi) {
      // Уже выбранную модель повторный выбор убирает, новую — добавляет в конец цепочки.
      const typedPart = this.typed ? (this.input.value.split(',').pop() ?? '').trim() : '';
      const current = this.chosen().filter((model) => model !== typedPart || this.options.some((o) => o.value === model));
      const next = current.includes(option.value)
        ? current.filter((model) => model !== option.value)
        : [...current, option.value];
      this.input.value = next.join(', ');
    } else {
      this.input.value = option.value;
    }
    // Те же события, что от ручного ввода: на них висит автосохранение настроек.
    this.input.dispatchEvent(new Event('input', { bubbles: true }));
    this.input.dispatchEvent(new Event('change', { bubbles: true }));
    // Цепочку удобно собирать за один заход: список остаётся открытым.
    if (this.multi) {
      this.typed = false;
      this.render();
    } else {
      this.close();
    }
  }

  private onKey(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (this.list.hidden) this.open();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      const count = this.shown.length;
      if (count === 0) return;
      this.active = this.active < 0 ? (step > 0 ? 0 : count - 1) : (this.active + step + count) % count;
      this.render();
      this.list.children[this.active]?.scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' && !this.list.hidden && this.active >= 0) {
      event.preventDefault();
      this.pick(this.active);
    } else if (event.key === 'Escape' && !this.list.hidden) {
      event.preventDefault();
      this.close();
    }
  }
}
