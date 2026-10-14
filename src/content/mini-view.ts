import { truncate } from '../shared/japanese';
import type { CardFields } from '../types';

/**
 * Компактная карточка: слово, чтение, значение — и всё.
 *
 * Берёт данные из того же ответа, который потом уходит в поля Anki, поэтому за
 * быстрый перевод и за майнинг платится один запрос, а не два. Слово показывается
 * сразу, не дожидаясь модели: оно уже выделено на странице, и ждать его незачем.
 */
export class MiniView {
  readonly element: HTMLDivElement;

  private readonly termEl: HTMLDivElement;
  private readonly readingEl: HTMLDivElement;
  private readonly meaningEl: HTMLDivElement;
  private readonly extraEl: HTMLDivElement;
  private readonly formEl: HTMLSpanElement;

  constructor(fragment: string) {
    this.element = document.createElement('div');
    this.element.className = 'jpm-mini';
    this.element.innerHTML = `
      <div class="jpm-mini-head">
        <div class="jpm-mini-term" data-role="term"></div>
        <span class="jpm-badge jpm-mini-form" data-role="form" hidden></span>
      </div>
      <div class="jpm-mini-reading" data-role="reading">
        <span class="jpm-mini-bar"></span>
      </div>
      <div class="jpm-mini-meaning" data-role="meaning">
        <span class="jpm-mini-bar"></span>
        <span class="jpm-mini-bar"></span>
      </div>
      <div class="jpm-mini-extra" data-role="extra" hidden></div>
    `;

    this.termEl = this.element.querySelector<HTMLDivElement>('[data-role="term"]')!;
    this.readingEl = this.element.querySelector<HTMLDivElement>('[data-role="reading"]')!;
    this.meaningEl = this.element.querySelector<HTMLDivElement>('[data-role="meaning"]')!;
    this.extraEl = this.element.querySelector<HTMLDivElement>('[data-role="extra"]')!;
    this.formEl = this.element.querySelector<HTMLSpanElement>('[data-role="form"]')!;

    this.termEl.textContent = fragment;
  }

  /** Заголовок карточки — он же общий элемент для перелёта из предложения и обратно. */
  get termElement(): HTMLElement {
    return this.termEl;
  }

  /** Строки для появления лесенкой. Заголовок исключён: он прилетает сам. */
  rows(): HTMLElement[] {
    return [this.readingEl, this.meaningEl, this.extraEl].filter((row) => !row.hidden);
  }

  setCard(card: CardFields): void {
    // В заголовке остаётся форма из предложения: именно её видно на экране, и подмена
    // её словарной формой заставляла бы сверять, то ли вообще слово разобрано.
    if (card.surface) this.termEl.textContent = card.surface;

    const reading = card.surfaceReading || card.reading;
    this.readingEl.replaceChildren();
    this.readingEl.hidden = !reading;
    if (reading) this.readingEl.textContent = reading;

    this.meaningEl.replaceChildren();
    this.meaningEl.textContent = card.meaning || '—';

    this.formEl.hidden = !card.conjugation;
    this.formEl.textContent = card.conjugation;

    const lines: Array<[string, string]> = [];
    // Словарная форма нужна только тогда, когда она отличается: иначе строка дублирует заголовок.
    if (card.term && card.term !== card.surface) lines.push(['словарная форма', card.term]);
    if (card.sentenceTranslation) lines.push(['предложение', card.sentenceTranslation]);

    this.extraEl.replaceChildren(
      ...lines.map(([label, value]) => {
        const row = document.createElement('div');
        row.className = 'jpm-mini-row';

        const name = document.createElement('span');
        name.className = 'jpm-mini-label';
        name.textContent = label;

        const text = document.createElement('span');
        text.className = label === 'словарная форма' ? 'jpm-mini-dict' : 'jpm-mini-ru';
        text.textContent = truncate(value, 180);

        row.append(name, text);
        return row;
      }),
    );
    this.extraEl.hidden = lines.length === 0;
  }

  /** Возврат к состоянию ожидания — для кнопки «Повторить». */
  reset(fragment: string): void {
    this.termEl.textContent = fragment;
    this.readingEl.hidden = false;
    this.readingEl.innerHTML = '<span class="jpm-mini-bar"></span>';
    this.meaningEl.classList.remove('jpm-mini-failed');
    this.meaningEl.innerHTML = '<span class="jpm-mini-bar"></span><span class="jpm-mini-bar"></span>';
    this.formEl.hidden = true;
    this.extraEl.hidden = true;
    this.extraEl.replaceChildren();
  }

  setError(message: string): void {
    this.readingEl.hidden = true;
    this.meaningEl.replaceChildren();
    this.meaningEl.textContent = message;
    this.meaningEl.classList.add('jpm-mini-failed');
    this.extraEl.hidden = true;
  }
}
