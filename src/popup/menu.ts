/**
 * Свой список вместо системного: тёмный, с галочкой и пояснениями к пунктам.
 *
 * Значение по-прежнему хранит <select>: код окошка читает и меняет его как обычно, а здесь
 * только кнопка и выпадающий список поверх. Пояснение пункта – атрибут data-note.
 */

const ARROWS = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m8 10 4-4 4 4M8 14l4 4 4-4"/></svg>';
const CHECK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

let closeOpen: (() => void) | null = null;

export interface Menu {
  /** Значение или подписи пунктов поменяли из кода. */
  refresh: () => void;
}

export function attachMenu(select: HTMLSelectElement): Menu {
  const label = document.querySelector<HTMLLabelElement>(`label[for="${select.id}"]`);
  const box = document.createElement('div');
  box.className = 'menu';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'menu-button';
  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  const value = document.createElement('span');
  button.append(value);
  button.insertAdjacentHTML('beforeend', ARROWS);
  const list = document.createElement('div');
  list.className = 'menu-list';
  list.setAttribute('role', 'listbox');
  list.hidden = true;
  box.append(button, list);
  select.after(box);
  select.hidden = true;
  // Щелчок по подписи строки открывает список, как у обычного поля.
  label?.addEventListener('click', (event) => {
    event.preventDefault();
    button.focus();
    toggle();
  });

  const items = (): HTMLButtonElement[] => [...list.querySelectorAll('button')];

  function refresh(): void {
    const now = select.selectedOptions[0]?.text ?? '';
    value.textContent = now;
    button.setAttribute('aria-label', `${label?.textContent?.trim() ?? ''}: ${now}`);
    list.setAttribute('aria-label', label?.textContent?.trim() ?? '');
    for (const [index, item] of items().entries()) item.setAttribute('aria-selected', String(index === select.selectedIndex));
  }

  function close(focus = false): void {
    if (list.hidden) return;
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    closeOpen = null;
    if (focus) button.focus();
  }

  function choose(index: number): void {
    const changed = index !== select.selectedIndex;
    select.selectedIndex = index;
    refresh();
    close(true);
    if (changed) select.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function open(): void {
    closeOpen?.();
    list.replaceChildren(
      ...[...select.options].map((option, index) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className = 'menu-item';
        item.setAttribute('role', 'option');
        item.tabIndex = -1;
        const text = document.createElement('span');
        text.textContent = option.text;
        const note = option.dataset['note'];
        if (note) {
          const small = document.createElement('small');
          small.textContent = note;
          text.append(small);
        }
        item.append(text);
        item.insertAdjacentHTML('beforeend', CHECK);
        item.addEventListener('click', () => choose(index));
        return item;
      }),
    );
    refresh();
    list.classList.remove('is-up');
    list.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    // Внизу не хватает места – раскрываемся вверх: иначе у окошка появилась бы прокрутка.
    const below = document.body.getBoundingClientRect().bottom - button.getBoundingClientRect().bottom;
    if (list.offsetHeight + 8 > below && button.getBoundingClientRect().top > list.offsetHeight) list.classList.add('is-up');
    items()[Math.max(0, select.selectedIndex)]?.focus({ preventScroll: true });
    closeOpen = close;
  }

  function toggle(): void {
    if (list.hidden) open();
    else close();
  }

  button.addEventListener('click', toggle);
  button.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    open();
  });
  list.addEventListener('keydown', (event) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[event.key];
    if (to !== undefined) {
      event.preventDefault();
      all[(to + all.length) % all.length]?.focus();
    } else if (event.key === 'Escape') {
      // Иначе Chrome закрыл бы всё окошко, а не список.
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') close();
  });
  document.addEventListener('pointerdown', (event) => {
    if (!box.contains(event.target as Node) && !label?.contains(event.target as Node)) close();
  });

  refresh();
  return { refresh };
}
