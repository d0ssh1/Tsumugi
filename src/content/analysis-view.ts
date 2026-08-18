import type { Analysis, AnalysisWord } from './analysis';
import { splitSentence } from './analysis';
import { renderMarkdown } from './markdown';

const CHEVRON = '<svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg>';
const EXPAND = '<svg viewBox="0 0 24 24"><path d="m7 6 5 5 5-5"/><path d="m7 13 5 5 5-5"/></svg>';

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

  private words: AnalysisWord[] = [];
  private cards: HTMLDivElement[] = [];
  private notesShown = 0;
  private prose = '';
  private expandedAll = false;
  private autoExpanded = false;

  /**
   * @param sentenceHost неподвижная шапка: предложение и перевод
   * @param contentHost  прокручиваемая часть: карточки слов и нюансы
   * @param sentence     предложение целиком — по нему раскладываются слова
   * @param target       выделенный фрагмент: его карточка раскрывается сама
   */
  constructor(
    sentenceHost: HTMLElement,
    contentHost: HTMLElement,
    private readonly sentence: string,
    private readonly target = '',
  ) {
    this.sentenceEl = document.createElement('div');
    this.sentenceEl.className = 'jpm-sentence-jp';
    this.sentenceEl.textContent = sentence;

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
      this.translationEl.textContent = analysis.translation;
    }

    if (analysis.words.length > this.words.length) {
      const fresh = analysis.words.slice(this.words.length);
      this.words = analysis.words.slice();
      for (const word of fresh) this.appendWord(word);
      this.renderSentence();
      this.headEl.hidden = false;
    }

    for (const note of analysis.notes.slice(this.notesShown)) this.appendNote(note);
    this.notesShown = analysis.notes.length;

    if (analysis.prose !== this.prose) {
      this.prose = analysis.prose;
      this.renderProse();
    }
  }

  /* ------------------------------ предложение ----------------------------- */

  private renderSentence(): void {
    const parts = splitSentence(this.sentence, this.words);
    if (parts.length === 0) return;

    this.sentenceEl.replaceChildren(
      ...parts.map((part) => {
        const span = document.createElement('span');
        span.textContent = part.text;
        if (part.index < 0) {
          span.className = 'jpm-sentence-gap';
        } else {
          span.className = 'jpm-sentence-word';
          span.dataset['word'] = String(part.index);
          span.title = this.words[part.index]?.meaning ?? '';
        }
        return span;
      }),
    );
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

    const main = document.createElement('div');
    main.className = 'jpm-word-main';

    const title = document.createElement('div');
    title.className = 'jpm-word-title';
    const surface = document.createElement('span');
    surface.className = 'jpm-word-surface';
    surface.textContent = word.surface;
    title.append(surface);
    if (word.reading) {
      const reading = document.createElement('span');
      reading.className = 'jpm-word-reading';
      reading.textContent = `(${word.reading})`;
      title.append(reading);
    }

    const meaning = document.createElement('div');
    meaning.className = 'jpm-word-meaning';
    meaning.textContent = word.meaning;
    main.append(title, meaning);

    const side = document.createElement('div');
    side.className = 'jpm-word-side';
    if (word.kind) {
      const badge = document.createElement('span');
      badge.className = 'jpm-badge';
      badge.textContent = word.kind;
      side.append(badge);
    }

    head.append(main, side);
    card.append(head);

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

    // Ученик выделил конкретный фрагмент — его пояснение открываем сразу,
    // остальные оставляем свёрнутыми, чтобы разбор читался целиком.
    if (!this.autoExpanded && word.detail && this.target && this.target.includes(word.surface)) {
      this.autoExpanded = true;
      this.setOpen(card, true);
    }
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
