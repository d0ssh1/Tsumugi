import type { Analysis, AnalysisWord } from './analysis';
import { splitSentence } from './analysis';
import { fitText } from './fit-text';
import { attachFrequency } from './frequency-badge';
import { kindLabel } from '../../shared/kind-label';
import { attachPitch } from './pitch-badge';
import { renderMarkdown } from './markdown';

/** Предложение в шапке: крупное на короткой реплике, мельче на длинной фразе. */
const SENTENCE_FIT = { lines: 2, max: 1.9, min: 1.05, fallbackWidth: 560 };

const CHEVRON = '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>';
const EXPAND = '<svg viewBox="0 0 24 24"><path d="m7 6 5 5 5-5"/><path d="m7 13 5 5 5-5"/></svg>';

/** Полноширинная пунктуация, рядом с которой пробел в японском тексте не нужен. */
const OPENING = '（(「『【〈《';
const CLOSING = '）)」』】〉》、。，．！？…';

/**
 * Субтитры часто ставят пробел после скобки с именем говорящего: 「（女子） 次」.
 * В японском наборе такого пробела нет — полноширинный знак и так несёт пустоту
 * внутри своей ширины, и вдвоём они рвут строку. Убираем только эти пробелы,
 * пробелы между словами субтитр оставляем как есть.
 */
function trimPunctuationSpaces(sentence: string): string {
  return sentence
    .replace(new RegExp(`([${OPENING}])[ 　]+`, 'g'), '$1')
    .replace(new RegExp(`[ 　]+([${CLOSING}])`, 'g'), '$1')
    .replace(new RegExp(`([${CLOSING}])[ 　]+`, 'g'), '$1');
}

/**
 * Разбор в виде карточек: предложение по словам сверху, под ним — раскрывающиеся
 * пояснения к каждой единице и общие нюансы.
 *
 * Карточки только дописываются в конец: строка ответа разбирается целиком, поэтому
 * готовая карточка больше не меняется и во время стрима ничего не перерисовывается
 * и не прыгает.
 */
export class AnalysisView {
  private readonly sentenceEl: HTMLDivElement;
  private readonly translationEl: HTMLParagraphElement;
  private readonly headEl: HTMLDivElement;
  private readonly expandBtn: HTMLButtonElement;
  private readonly wordsEl: HTMLDivElement;
  private readonly notesEl: HTMLDivElement;
  private proseEl: HTMLDivElement | null = null;

  private summaryEl: HTMLDivElement | null = null;
  private readonly sentence: string;

  private words: AnalysisWord[] = [];
  private cards: HTMLDivElement[] = [];
  private notesShown = 0;
  private prose = '';
  private summary = '';
  private expandedAll = false;
  /** Границы выделенного фрагмента внутри предложения: по ним подсвечиваются слова. */
  private readonly targetStart: number;
  private readonly targetEnd: number;

  /**
   * @param sentenceHost неподвижная шапка: предложение и перевод
   * @param contentHost  прокручиваемая часть: карточки слов и нюансы
   * @param sentence     предложение целиком — по нему раскладываются слова
   * @param target       выделенный фрагмент: подсвечивается в предложении и на карточках
   */
  constructor(
    sentenceHost: HTMLElement,
    contentHost: HTMLElement,
    rawSentence: string,
    target = '',
  ) {
    const sentence = trimPunctuationSpaces(rawSentence);
    this.sentence = sentence;
    // Выделение чистим так же, иначе оно перестанет находиться в предложении.
    const fragment = trimPunctuationSpaces(target);
    const at = fragment ? sentence.indexOf(fragment) : -1;
    this.targetStart = at;
    this.targetEnd = at < 0 ? -1 : at + fragment.length;

    this.sentenceEl = document.createElement('div');
    // Открывающая скобка даже при palt оставляет слева воздух — выносим его за край строки,
    // чтобы японский текст начинался ровно там же, где перевод под ним.
    const hanging = /^[（(「『【〈《]/.test(sentence);
    this.sentenceEl.className = hanging ? 'jpm-sentence-jp jpm-sentence-hang' : 'jpm-sentence-jp';
    this.renderPlainSentence();
    // Кегль ставим до вставки в документ: ширина там ещё неизвестна, зато первый
    // кадр уже не мигнёт крупным текстом, который тут же уменьшится.
    fitText(this.sentenceEl, SENTENCE_FIT);

    this.translationEl = document.createElement('p');
    this.translationEl.className = 'jpm-sentence-ru';
    sentenceHost.append(this.sentenceEl, this.translationEl);
    contentHost.classList.add('jpm-analysis');

    this.headEl = document.createElement('div');
    this.headEl.className = 'jpm-section';
    this.headEl.hidden = true;
    const title = document.createElement('span');
    title.textContent = 'Грамматический разбор';
    this.expandBtn = document.createElement('button');
    this.expandBtn.className = 'jpm-section-btn';
    this.expandBtn.innerHTML = `${EXPAND}<span>Раскрыть всё</span>`;
    this.expandBtn.addEventListener('click', () => this.toggleAll());
    this.headEl.append(title, this.expandBtn);

    this.wordsEl = document.createElement('div');
    this.wordsEl.className = 'jpm-words';

    this.notesEl = document.createElement('div');
    this.notesEl.className = 'jpm-notes';
    this.notesEl.hidden = true;
    this.notesEl.innerHTML = '<div class="jpm-notes-head">Нюансы употребления</div><ul></ul>';

    contentHost.append(this.headEl, this.wordsEl, this.notesEl);

    this.sentenceEl.addEventListener('click', this.onSentenceClick);
    this.wordsEl.addEventListener('click', this.onWordClick);
  }

  update(analysis: Analysis): void {
    if (this.translationEl.textContent !== analysis.translation) {
      // Раньше модель помечала здесь часть, отвечающую фрагменту, но попадала мимо
      // чаще, чем в цель. Теперь перевод целиком идёт акцентным цветом.
      this.translationEl.textContent = analysis.translation;
    }

    if (analysis.summary !== this.summary) {
      this.summary = analysis.summary;
      this.renderSummary();
    }

    if (analysis.words.length > this.words.length) {
      const fresh = analysis.words.slice(this.words.length);
      this.words = analysis.words.slice();
      for (const word of fresh) this.appendWord(word);
      this.renderSentence();
      this.headEl.hidden = false;
      // Заголовок сводки зависит от того, есть ли во фрагменте чему «работать вместе».
      this.markSummaryHead();
    }

    for (const note of analysis.notes.slice(this.notesShown)) this.appendNote(note);
    this.notesShown = analysis.notes.length;

    if (analysis.prose !== this.prose) {
      this.prose = analysis.prose;
      this.renderProse();
    }
  }

  /* ------------------------------ предложение ----------------------------- */

  /** Кусок предложения попадает в выделенный фрагмент хотя бы частично. */
  private isTarget(start: number, length: number): boolean {
    return this.targetStart >= 0 && start < this.targetEnd && start + length > this.targetStart;
  }

  /**
   * Предложение до прихода разбора: выделенный фрагмент уже отмечен.
   *
   * Раньше здесь лежал голый текст, и подсветка появлялась только вместе с первыми
   * карточками. Теперь видно сразу, что именно разбирается, а компактному режиму
   * есть откуда забрать слово при переходе — ему нужен настоящий элемент, а не
   * позиция в текстовом узле.
   */
  private renderPlainSentence(): void {
    if (this.targetStart < 0) {
      this.sentenceEl.textContent = this.sentence;
      return;
    }

    const pieces: Array<[string, boolean]> = [
      [this.sentence.slice(0, this.targetStart), false],
      [this.sentence.slice(this.targetStart, this.targetEnd), true],
      [this.sentence.slice(this.targetEnd), false],
    ];

    this.sentenceEl.replaceChildren(
      ...pieces
        .filter(([text]) => text.length > 0)
        .map(([text, target]) => {
          const span = document.createElement('span');
          span.className = target ? 'jpm-sentence-gap jpm-sentence-target' : 'jpm-sentence-gap';
          span.textContent = text;
          return span;
        }),
    );
  }

  /** Элемент выделенного фрагмента — общий элемент для перехода в компактный вид. */
  targetElement(): HTMLElement | null {
    return this.sentenceEl.querySelector<HTMLElement>('.jpm-sentence-target');
  }

  /** Пересчёт кегля предложения: ширина окна изменилась, строк теперь влезает иначе. */
  refit(): void {
    fitText(this.sentenceEl, SENTENCE_FIT);
  }

  private renderSentence(): void {
    const parts = splitSentence(this.sentence, this.words);
    if (parts.length === 0) return;

    this.sentenceEl.replaceChildren(
      ...parts.map((part) => {
        const span = document.createElement('span');
        span.textContent = part.text;
        const target = this.isTarget(part.start, part.text.length);

        if (part.index < 0) {
          span.className = target ? 'jpm-sentence-gap jpm-sentence-target' : 'jpm-sentence-gap';
        } else {
          span.className = target ? 'jpm-sentence-word jpm-sentence-target' : 'jpm-sentence-word';
          span.dataset['word'] = String(part.index);
          span.title = this.words[part.index]?.meaning ?? '';
          // Карточка того же слова красится в тот же цвет — связь видно сразу.
          this.cards[part.index]?.classList.toggle('jpm-word-target', target);
        }
        return span;
      }),
    );

    // Здесь предложение уже в документе: пересчитываем по настоящей ширине окна.
    this.refit();
  }

  private onSentenceClick = (event: MouseEvent): void => {
    const span = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-word]');
    if (!span) return;
    this.select(Number(span.dataset['word']));
  };

  /** Клик по слову в предложении раскрывает его карточку и подводит к ней список. */
  private select(index: number): void {
    const card = this.cards[index];
    if (!card) return;

    for (const span of this.sentenceEl.querySelectorAll<HTMLElement>('[data-word]')) {
      span.classList.toggle('jpm-sentence-word-active', span.dataset['word'] === String(index));
    }

    this.setOpen(card, true);
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    // Короткая вспышка по краю карточки: видно, куда именно уехал список.
    card.classList.remove('jpm-word-flash');
    void card.offsetWidth; // перезапуск анимации: без чтения раскладки класс вернётся тем же кадром
    card.classList.add('jpm-word-flash');
  }

  /* -------------------------------- слова --------------------------------- */

  private appendWord(word: AnalysisWord): void {
    const card = document.createElement('div');
    card.className = 'jpm-word';

    const head = document.createElement('div');
    head.className = 'jpm-word-head';

    const surface = document.createElement('span');
    surface.className = 'jpm-word-surface';
    surface.textContent = word.surface;
    // Чтение и интонация: в широком окне – сразу за словом, в узком – своей строкой под ним.
    const say = document.createElement('div');
    say.className = 'jpm-word-say';
    if ([...word.surface].length <= 2 && (word.reading ?? '').length <= 4) say.classList.add('is-short');
    let readingEl: HTMLElement | null = null;
    if (word.reading) {
      readingEl = document.createElement('span');
      readingEl.className = 'jpm-word-reading';
      readingEl.textContent = `(${word.reading})`;
      say.append(readingEl);
    }
    // Интонация словарной формы (если установлен словарь интонации) — дорисуется сама.
    attachPitch(say, readingEl, word.surface, word.reading ?? '', word.lemma);

    const meaning = document.createElement('div');
    meaning.className = 'jpm-word-meaning';
    meaning.textContent = word.meaning;

    const side = document.createElement('div');
    side.className = 'jpm-word-side';
    // Ярлыки отдельно от стрелки: если слово длинное, они встают друг под другом, а стрелка
    // остаётся справа сверху, а не съезжает на отдельную строку.
    const tags = document.createElement('div');
    tags.className = 'jpm-word-tags';
    if (word.kind) {
      const badge = document.createElement('span');
      badge.className = 'jpm-badge';
      badge.textContent = kindLabel(word.kind);
      badge.title = word.kind;
      tags.append(badge);
    }
    side.append(tags);

    head.append(surface, say, side, meaning);
    card.append(head);
    // Частота из настоящего частотного словаря (если он импортирован) — дорисуется сама.
    attachFrequency(tags, word.surface, word.reading, word.lemma);

    if (word.detail) {
      const chevron = document.createElement('span');
      chevron.className = 'jpm-word-chevron';
      chevron.innerHTML = CHEVRON;
      side.append(chevron);

      // Обёртка нужна для плавного раскрытия: анимируется grid-template-rows
      // с 0fr до 1fr, поэтому высоту содержимого знать заранее не нужно.
      const wrap = document.createElement('div');
      wrap.className = 'jpm-word-detail-wrap';
      // Средний слой обрезает содержимое и потому не может нести отступы и линейку:
      // при нулевой высоте они всё равно рисовались бы. Их несёт внутренний блок.
      const clip = document.createElement('div');
      clip.className = 'jpm-word-detail';
      const inner = document.createElement('div');
      inner.className = 'jpm-word-detail-inner jpm-md';
      renderMarkdown(word.detail, inner);
      clip.append(inner);
      wrap.append(clip);
      card.append(wrap);
    } else {
      card.classList.add('jpm-word-flat');
    }

    this.wordsEl.append(card);
    this.cards.push(card);
  }

  private onWordClick = (event: MouseEvent): void => {
    const card = (event.target as HTMLElement | null)?.closest<HTMLDivElement>('.jpm-word');
    if (!card || card.classList.contains('jpm-word-flat')) return;
    this.setOpen(card, !card.classList.contains('jpm-word-open'));
  };

  private setOpen(card: HTMLDivElement, open: boolean): void {
    if (!card.querySelector('.jpm-word-detail-wrap')) return;
    card.classList.toggle('jpm-word-open', open);
  }

  private toggleAll(): void {
    this.expandedAll = !this.expandedAll;
    for (const card of this.cards) this.setOpen(card, this.expandedAll);
    this.expandBtn.innerHTML = `${EXPAND}<span>${this.expandedAll ? 'Свернуть всё' : 'Раскрыть всё'}</span>`;
    this.expandBtn.classList.toggle('jpm-section-btn-on', this.expandedAll);
  }

  /* -------------------------------- прочее -------------------------------- */

  private appendNote(note: string): void {
    const list = this.notesEl.querySelector('ul');
    if (!list) return;
    const item = document.createElement('li');
    renderMarkdown(note, item);
    list.append(item);
    this.notesEl.hidden = false;
  }

  /** Разбор фрагмента целиком: как его части связаны между собой. */
  private renderSummary(): void {
    if (!this.summary) {
      this.summaryEl?.remove();
      this.summaryEl = null;
      return;
    }
    if (!this.summaryEl) {
      this.summaryEl = document.createElement('div');
      this.summaryEl.className = 'jpm-summary';
      this.summaryEl.innerHTML = '<div class="jpm-summary-head"></div><div class="jpm-md"></div>';
      this.headEl.before(this.summaryEl);
      this.markSummaryHead();
    }
    const body = this.summaryEl.querySelector<HTMLElement>('.jpm-md');
    if (body) renderMarkdown(this.summary, body);
  }

  /** У одного слова связывать нечего — там сводка рассказывает о самом слове. */
  private markSummaryHead(): void {
    const head = this.summaryEl?.querySelector<HTMLElement>('.jpm-summary-head');
    if (head) head.textContent = this.words.length > 1 ? 'Как это работает вместе' : 'Подробнее о слове';
  }

  /** Модель ответила не по формату — показываем её текст как есть, а не теряем ответ. */
  private renderProse(): void {
    if (!this.prose) {
      this.proseEl?.remove();
      this.proseEl = null;
      return;
    }
    if (!this.proseEl) {
      this.proseEl = document.createElement('div');
      this.proseEl.className = 'jpm-md jpm-prose';
      this.wordsEl.after(this.proseEl);
    }
    renderMarkdown(this.prose, this.proseEl);
  }
}
