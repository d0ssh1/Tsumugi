import { truncate } from '../../shared/japanese';
import type { CardFields, ExistingNote } from '../../types';
import { fitText, visualLength } from './fit-text';

/** Заголовок карточки: крупный на слове, мельче на длинной фразе, но не мельче пояснений. */
const TERM_FIT = { lines: 2, max: 2.05, min: 1.15, fallbackWidth: 320 };

/**
 * Длиннее этого заголовок делит строку с меткой формы плохо: метке достаётся треть
 * ширины, а заголовку остаётся узкая колонка. Начиная отсюда метка уходит под него.
 */
const STACK_AT = 7;

/**
 * Поля карточки приходят экранированными под HTML-поля Anki; на экране нужен текст.
 * DOMParser скриптов не исполняет, а результат всё равно идёт в textContent.
 */
export function decode(value: string): string {
  if (!value.includes('&')) return value;
  return new DOMParser().parseFromString(value, 'text/html').documentElement.textContent ?? value;
}

/**
 * Компактная карточка: слово, чтение, значение — и всё.
 *
 * Берёт данные из того же ответа, который потом уходит в поля Anki, поэтому за
 * быстрый перевод и за майнинг платится один запрос, а не два. Слово показывается
 * сразу, не дожидаясь модели: оно уже выделено на странице, и ждать его незачем.
 */
export class MiniView {
  readonly element: HTMLDivElement;

  private readonly headEl: HTMLDivElement;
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

    this.headEl = this.element.querySelector<HTMLDivElement>('.jpm-mini-head')!;
    this.termEl = this.element.querySelector<HTMLDivElement>('[data-role="term"]')!;
    this.readingEl = this.element.querySelector<HTMLDivElement>('[data-role="reading"]')!;
    this.meaningEl = this.element.querySelector<HTMLDivElement>('[data-role="meaning"]')!;
    this.extraEl = this.element.querySelector<HTMLDivElement>('[data-role="extra"]')!;
    this.formEl = this.element.querySelector<HTMLSpanElement>('[data-role="form"]')!;

    this.termEl.textContent = fragment;
    this.layoutHead();
  }

  /** Заголовок карточки — он же общий элемент для перелёта из предложения и обратно. */
  get termElement(): HTMLElement {
    return this.termEl;
  }

  /**
   * Раскладка заголовка под его длину: куда деть метку формы и каким кеглем набрать.
   *
   * Порядок важен. Сначала решается судьба метки — от неё зависит, достанется ли
   * заголовку вся ширина карточки или только часть, — и лишь потом считается кегль
   * по уже доставшейся ширине.
   */
  private layoutHead(): void {
    const units = visualLength(this.termEl.textContent ?? '');
    this.headEl.classList.toggle('jpm-mini-head-stacked', !this.formEl.hidden && units > STACK_AT);
    fitText(this.termEl, TERM_FIT);
  }

  /** Пересчёт после того, как карточку показали: у скрытой ширину не померить. */
  refit(): void {
    this.layoutHead();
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
    this.meaningEl.textContent = decode(card.meaning) || '—';

    this.formEl.hidden = !card.conjugation;
    this.formEl.textContent = decode(card.conjugation);
    // Заголовок мог смениться на форму из предложения, а метка — появиться: пересчитываем.
    this.layoutHead();

    const lines: Array<[string, string]> = [];
    // Словарная форма нужна только тогда, когда она отличается: иначе строка дублирует заголовок.
    if (card.term && card.term !== card.surface) lines.push(['словарная форма', decode(card.term)]);
    if (card.sentenceTranslation) lines.push(['предложение', decode(card.sentenceTranslation)]);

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

  /**
   * Слово уже есть в колоде: показываем вашу же заметку вместо ответа модели.
   * Запрос не тратится, а если разбор всё-таки нужен — есть кнопка.
   */
  setExisting(note: ExistingNote): void {
    this.readingEl.hidden = !note.reading;
    this.readingEl.replaceChildren();
    if (note.reading) this.readingEl.textContent = note.reading;

    this.meaningEl.classList.remove('jpm-mini-failed');
    this.meaningEl.replaceChildren();
    this.meaningEl.textContent = note.meaning || '—';
    this.formEl.hidden = true;

    const row = document.createElement('div');
    row.className = 'jpm-mini-row';
    const label = document.createElement('span');
    label.className = 'jpm-mini-label';
    label.textContent = 'уже в Anki';
    const deck = document.createElement('span');
    deck.className = 'jpm-mini-dict';
    deck.textContent = note.term !== this.termEl.textContent ? `${note.deck} · ${note.term}` : note.deck;
    row.append(label, deck);

    const actions = document.createElement('div');
    actions.className = 'jpm-mini-actions';
    actions.innerHTML =
      '<button class="jpm-chip" data-action="mini-browse">Открыть в Anki</button>' +
      '<button class="jpm-chip" data-action="mini-force">Разобрать всё равно</button>';

    this.extraEl.replaceChildren(row, actions);
    this.extraEl.hidden = false;
    this.layoutHead();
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
    this.layoutHead();
  }

  setError(message: string): void {
    this.readingEl.hidden = true;
    this.meaningEl.replaceChildren();
    this.meaningEl.textContent = message;
    this.meaningEl.classList.add('jpm-mini-failed');
    this.extraEl.hidden = true;
  }
}
