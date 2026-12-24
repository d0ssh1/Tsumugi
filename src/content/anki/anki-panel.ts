import { mapFields } from '../../shared/anki-fields';
import { cardPiece, narrowerPiece, sentenceFields, widerPiece, type Piece } from '../../shared/card-piece';
import { extensionAlive } from '../../shared/messages';
import { logEvent } from '../../shared/debug';
import { collapseWhitespace, sentenceAround, truncate } from '../../shared/japanese';
import { saveAnkiTarget, saveSentenceAudio } from '../../shared/settings';
import type { AnkiResponse, CardFields, CardToken, ExistingNote, Settings } from '../../types';
import { RecordingCancelled, type RecordedAudio } from './audio-capture';
import { AudioTrimmer } from './audio-trimmer';
import type { FrameCapture } from './capture';
import type { AudioPart, PageBridge } from '../page-bridge';

/** Откуда взялось значение поля — подпись справа от него. */
const SOURCE_LABEL: Partial<Record<keyof CardFields, string>> = {
  term: 'модель',
  reading: 'модель',
  furigana: 'собрано',
  surface: 'страница',
  surfaceReading: 'модель',
  meaning: 'модель',
  sentence: 'страница',
  sentenceTranslation: 'модель',
  notes: 'модель',
  conjugation: 'модель',
  url: 'страница',
  clozePrefix: 'страница',
  clozeSuffix: 'страница',
  pitch: 'словарь',
};

async function ankiCall<T>(request: unknown): Promise<AnkiResponse<T>> {
  const failed: AnkiResponse<T> = { ok: false, message: 'Расширение перезагружено — обновите страницу.' };
  if (!extensionAlive()) return failed;
  try {
    // Пустой ответ бывает, когда service worker уснул, не успев ответить.
    return ((await chrome.runtime.sendMessage(request)) as AnkiResponse<T> | undefined) ?? failed;
  } catch {
    return failed;
  }
}

/** Столько же, сколько берёт фон: длиннее предложение для карточки не рассматриваем. */
const MAX_SENTENCE = 300;
/** Пауза после последнего нажатия «уже»/«шире», мс. */
const PIECE_DELAY = 800;

export interface AnkiPanelHost {
  /**
   * Запросить поля карточки; selection задаёт другое целевое слово из предложения,
   * noCache обходит сессионный кэш — это нужно только кнопке «Пересобрать»; piece — какой
   * кусок предложения идёт в карточку.
   */
  requestCard: (selection?: string, noCache?: boolean, piece?: string) => void;
}

/** Слово предложения вместе с его позицией — нужна для объединения соседних слов. */
interface TokenSpan extends CardToken {
  start: number;
  end: number;
}

export class AnkiPanel {
  private readonly root: HTMLDivElement;
  private readonly host: AnkiPanelHost;
  private settings: Settings;

  private deckSelect: HTMLSelectElement | null = null;
  private modelSelect: HTMLSelectElement | null = null;
  private tokensEl: HTMLDivElement | null = null;
  private targetEl: HTMLDivElement | null = null;
  private tableEl: HTMLDivElement | null = null;
  private statusEl: HTMLDivElement | null = null;
  private shotEl: HTMLDivElement | null = null;

  private fieldNames: string[] = [];
  private card: CardFields | null = null;
  /** Слово и кусок, для которых сейчас идёт запрос: ответ на прошлые не должен их перебить. */
  private pending = '';
  /** Весь контекст разбора и предложение, из которого вырезается кусок для карточки. */
  private readonly context: string;
  private readonly base: string;
  private piece: Piece = [0, 0];
  private pieceEl: HTMLDivElement | null = null;
  private pieceTimer = 0;
  /** Список слов строится один раз: перегенерация не должна перетасовывать чипы. */
  private tokens: TokenSpan[] = [];
  private anchor = -1;
  private focus = -1;
  private activeToken = '';
  /** Уже собранные карточки: возврат к слову не тратит запрос. */
  private readonly cards = new Map<string, CardFields>();
  private values = new Map<string, string>();
  private frame: FrameCapture | null = null;
  private attachFrame = true;
  private busy = false;
  private voiceEl: HTMLDivElement | null = null;
  private moreEl: HTMLButtonElement | null = null;
  /** Заметка с этим словом уже есть: предупреждаем, чтобы не плодить дубликат. */
  private existing: ExistingNote | null = null;
  /** Список слов развёрнут целиком; по умолчанию — две строки. */
  private tokensOpen = false;
  /** Записанная фраза: уходит в Sentence Audio, если стоит галочка. */
  private voice: RecordedAudio | null = null;
  /** Записи по кускам: вернулись к прежнему — второй раз видео не перематываем. */
  private readonly voices = new Map<string, RecordedAudio>();
  private voiceTurn = 0;
  private voiceRun: Promise<void> = Promise.resolve();
  /** Дорожка с обрезкой для текущей записи. */
  private trimmer: AudioTrimmer | null = null;
  private recording = false;
  private voiceError = '';

  /**
   * @param units  единицы из уже показанного разбора: чипы должны совпадать с карточками
   *               на экране, иначе слово, которое видно в разборе, нельзя было бы замайнить
   * @param target выделенный фрагмент целиком — карточка по умолчанию делается на него
   */
  constructor(
    settings: Settings,
    host: AnkiPanelHost,
    private units: CardToken[] = [],
    private readonly target = '',
    private readonly page: PageBridge,
    context = '',
  ) {
    this.settings = settings;
    this.host = host;
    // Те же правила, что и в фоне (background/card.ts): первая карточка собирается там сама.
    this.context = collapseWhitespace(context) || target;
    const at = target ? this.context.indexOf(target) : -1;
    this.base = at >= 0 ? sentenceAround(this.context, at, at + target.length, MAX_SENTENCE) : this.context;
    const inside = this.base.indexOf(target);
    this.piece = target && inside >= 0 ? cardPiece(this.base, inside, inside + target.length) : [0, this.base.length];
    this.root = document.createElement('div');
    this.root.className = 'jpm-anki';
    this.render();
    this.renderPiece();
    void this.grabFrame();
    this.renderVoice();
    // Тумблер включили раньше — значит, звук фразы нужен: пишем сразу, чтобы его
    // можно было прослушать до того, как карточка уйдёт в Anki.
    if (this.settings.anki.sentenceAudio && this.page.hasTiming) void this.recordVoice();
    void this.loadMeta();
  }

  get element(): HTMLDivElement {
    return this.root;
  }

  setCard(card: CardFields): void {
    // Пока ответ шёл, могли выбрать другое слово — иначе в полях оказался бы
    // разбор одного слова, а подсвеченным в списке осталось бы другое.
    const key = cardKey(card.surface, card.sentencePlain);
    this.cards.set(key, card);
    const wanted = this.pending || (this.card ? cardKey(this.card.surface, this.card.sentencePlain) : key);
    if (key !== wanted) return;
    this.pending = '';
    this.card = card;

    // Список слов фиксируем по первому ответу: иначе при каждой перегенерации
    // подписи менялись бы и чипы прыгали бы по строкам.
    if (this.tokens.length === 0) {
      this.adoptTokens(this.units.length > 0 ? this.units : card.tokens, card);
    }

    this.activeToken = card.surface;
    this.renderTokens();
    this.renderPiece();
    this.applyCard();
    this.setStatus('Проверьте значения и добавьте карточку.', 'idle');
  }

  /**
   * Разбор дописался уже после открытия панели — забираем единицы из него.
   * Если чипы уже построены, не трогаем: перестройка на ходу заставила бы их прыгать.
   */
  setUnits(units: CardToken[]): void {
    if (units.length === 0) return;
    this.units = units;
    if (this.tokens.length > 0 || !this.card) return;

    this.adoptTokens(units, this.card);
    this.renderTokens();
  }

  markExisting(note: ExistingNote): void {
    this.existing = note;
    this.renderTarget();
  }

  setError(message: string): void {
    // Карточку можно создать и без перевода куска: ждать больше нечего.
    this.pending = '';
    this.setStatus(message, 'error');
  }

  /** Раскладывает единицы по предложению и выбирает те, что попали в выделенный фрагмент. */
  private adoptTokens(source: CardToken[], card: CardFields): void {
    if (source.length === 0) return;
    // Слова из ответа карточки — только из куска, слова разбора — из всего предложения.
    this.tokens = withPositions(source, this.sentence(), source === card.tokens ? Math.max(0, this.piece[0]) : 0);

    // Выделение берём целиком, а не одно слово из него. Разбор дробит фразу на части —
    // 「肩身が狭い」 превращается в 肩身 + が + 狭い, — и карточка на одну из этих частей
    // теряет само выражение. По умолчанию выбран весь фрагмент, отдельное слово
    // по-прежнему доступно кликом.
    const span = this.targetSpan(this.sentence());
    if (span) {
      [this.anchor, this.focus] = span;
      return;
    }

    const inside = this.tokens
      .filter((token) => card.surface.includes(token.surface))
      .sort((a, b) => b.surface.length - a.surface.length)[0];
    const index = inside ? this.tokens.indexOf(inside) : -1;
    this.anchor = index;
    this.focus = index;
  }

  /** Первый и последний чип, попавшие в выделенный фрагмент. */
  private targetSpan(sentence: string): [number, number] | null {
    const at = this.target ? sentence.indexOf(this.target) : -1;
    if (at < 0) return null;

    const end = at + this.target.length;
    const inside: number[] = [];
    this.tokens.forEach((token, index) => {
      if (token.start >= at && token.end <= end) inside.push(index);
    });

    const first = inside[0];
    const last = inside[inside.length - 1];
    return first === undefined || last === undefined ? null : [first, last];
  }

  /* ------------------------------- разметка ------------------------------ */

  private render(): void {
    this.root.innerHTML = `
      <div class="jpm-anki-selects">
        <label>Колода<select class="jpm-anki-select" data-role="deck"><option>загрузка…</option></select></label>
        <label>Тип заметки<select class="jpm-anki-select" data-role="model"><option>загрузка…</option></select></label>
      </div>
      <div class="jpm-anki-tokens" data-role="tokens" hidden></div>
      <button class="jpm-anki-link jpm-anki-more" data-role="more" hidden></button>
      <div class="jpm-anki-target" data-role="target" hidden></div>
      <div class="jpm-anki-piece" data-role="piece" hidden>
        <div class="jpm-anki-piece-head">
          <span>Предложение на карточке</span>
          <button class="jpm-chip" data-piece="narrow" title="Убрать из предложения часть с краю">Короче</button>
          <button class="jpm-chip" data-piece="wide" title="Добавить соседнюю часть предложения">Длиннее</button>
        </div>
        <div class="jpm-anki-piece-text" lang="ja"></div>
      </div>
      <div class="jpm-anki-media">
        <div class="jpm-anki-shot" data-role="shot" hidden></div>
        <div class="jpm-anki-voice" data-role="voice" hidden></div>
      </div>
      <div class="jpm-anki-table" data-role="table"></div>
      <div class="jpm-anki-footer">
        <div class="jpm-anki-status" data-role="status">Готовим поля…</div>
        <div class="jpm-anki-actions">
          <button class="jpm-chip" data-anki="regen">Пересобрать</button>
          <button class="jpm-chip" data-anki="update">Дополнить последнюю</button>
          <button class="jpm-primary" data-anki="add">Создать карточку</button>
        </div>
      </div>
    `;

    this.deckSelect = this.root.querySelector('[data-role="deck"]');
    this.modelSelect = this.root.querySelector('[data-role="model"]');
    this.tokensEl = this.root.querySelector('[data-role="tokens"]');
    this.moreEl = this.root.querySelector('[data-role="more"]');
    this.pieceEl = this.root.querySelector('[data-role="piece"]');
    this.targetEl = this.root.querySelector('[data-role="target"]');
    this.tableEl = this.root.querySelector('[data-role="table"]');
    this.statusEl = this.root.querySelector('[data-role="status"]');
    this.shotEl = this.root.querySelector('[data-role="shot"]');
    this.voiceEl = this.root.querySelector('[data-role="voice"]');

    // Выбор запоминается: раньше он жил только до закрытия панели, и при пустой
    // настройке каждый раз подставлялась первая колода по алфавиту.
    this.modelSelect?.addEventListener('change', () => {
      this.settings.anki.model = this.modelSelect?.value ?? '';
      this.rememberTarget();
      void this.loadFields();
    });
    this.deckSelect?.addEventListener('change', () => {
      this.settings.anki.deck = this.deckSelect?.value ?? '';
      this.rememberTarget();
    });

    this.root.addEventListener('click', this.onClick);
  }

  private onClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (!target || this.busy) return;

    if (target.closest('[data-whole]')) {
      this.pickWhole();
      return;
    }

    const token = target.closest<HTMLElement>('[data-index]');
    if (token) {
      // Ctrl, а не Shift: Shift+клик перехватывает Yomitan для своего поиска.
      this.pickToken(Number(token.dataset['index']), event.ctrlKey || event.metaKey);
      return;
    }

    const resize = target.closest<HTMLButtonElement>('[data-piece]');
    if (resize) {
      const next = resize.dataset['piece'] === 'wide' ? widerPiece(this.base, this.piece) : narrowerPiece(this.base, this.piece, this.selectedSpan());
      if (next) this.setPiece(next);
      return;
    }

    if (target.closest('[data-role="more"]')) {
      this.tokensOpen = !this.tokensOpen;
      this.fitTokens();
      return;
    }

    if (target.closest('[data-voice-reset]')) {
      this.trimmer?.reset();
      return;
    }
    if (target.closest('[data-voice-record]')) {
      void this.recordVoice();
      return;
    }
    // Галочка вложена в <label>: клик по тексту порождает ещё и синтетический клик
    // по самой галочке. Реагируем только на него — иначе переключатель срабатывал
    // дважды и тут же отменял сам себя.
    if (target.closest('[data-voice-switch]')) {
      if (target instanceof HTMLInputElement) this.switchVoice();
      return;
    }

    if (target.closest('[data-shot-toggle]')) {
      if (!(target instanceof HTMLInputElement)) return;
      this.attachFrame = !this.attachFrame;
      this.renderFrame();
      return;
    }
    if (target.closest('[data-shot-retake]')) {
      void this.grabFrame();
      return;
    }

    const button = target.closest<HTMLButtonElement>('[data-anki]');
    if (!button) return;

    const action = button.dataset['anki'];
    if (action === 'regen') {
      this.card = null;
      this.cancelPiece();
      this.pending = cardKey(this.activeToken, this.pieceText());
      this.applyCard();
      this.setStatus('Пересобираем поля…', 'idle');
      this.host.requestCard(this.activeToken || undefined, true, this.pieceText());
      return;
    }
    void this.submit(action === 'update' ? 'anki:update' : 'anki:add');
  };

  /* --------------------------- слова предложения ------------------------- */

  /**
   * Обычный клик выбирает одно слово, Ctrl+клик тянет выделение до соседних —
   * так собирается целая фраза, и карточка делается на неё целиком.
   */
  private pickToken(index: number, extend: boolean): void {
    if (!Number.isInteger(index) || !this.tokens[index]) return;

    if (extend && this.anchor >= 0) this.focus = index;
    else {
      this.anchor = index;
      this.focus = index;
    }
    this.applySelection();
  }

  /** Возврат к выделенному фрагменту целиком после клика по отдельному слову. */
  private pickWhole(): void {
    const span = this.targetSpan(this.sentence());
    if (!span) return;
    [this.anchor, this.focus] = span;
    this.applySelection();
  }

  /** Собирает карточку по выбранному диапазону чипов. */
  private applySelection(): void {
    const surface = this.selectedSurface();
    if (!surface) return;
    this.cancelPiece();
    // Слово вне выбранного куска — берём кусок вокруг него.
    const [from, to] = this.selectedSpan();
    if (from < this.piece[0] || to > this.piece[1]) {
      this.piece = cardPiece(this.base, from, to);
      this.switchVoicePiece();
    }
    this.renderTokens();
    this.renderPiece();

    const cached = this.cards.get(cardKey(surface, this.pieceText()));
    if (cached) {
      // Уже собирали это слово в текущей сессии — второй раз модель не дёргаем.
      this.pending = '';
      this.card = cached;
      this.activeToken = surface;
      this.applyCard();
      this.setStatus('Из ранее собранных — запрос не потрачен.', 'ok');
      return;
    }

    this.card = null;
    this.activeToken = surface;
    this.pending = cardKey(surface, this.pieceText());
    this.applyCard();
    this.setStatus(`Готовим карточку для 「${truncate(surface, 30)}」…`, 'idle');
    this.host.requestCard(surface, false, this.pieceText());
  }

  /* ------------------------------ кусок предложения ------------------------------ */

  private pieceText(): string {
    return this.base.slice(...this.piece);
  }

  /** Где в предложении стоит слово, на которое делается карточка. */
  private selectedSpan(): Piece {
    const first = this.tokens[Math.min(this.anchor, this.focus)];
    const last = this.tokens[Math.max(this.anchor, this.focus)];
    if (first && last) return [first.start, last.end];
    const word = this.activeToken || this.target;
    const at = this.base.indexOf(word);
    return at >= 0 ? [at, at + word.length] : this.piece;
  }

  private cancelPiece(): void {
    window.clearTimeout(this.pieceTimer);
    this.pieceTimer = 0;
  }

  /**
   * Кусок меняется сразу, а перевод и звук — когда перестали нажимать: каждый новый кусок
   * стоит запроса к модели и перемотки видео.
   */
  private setPiece(next: Piece): void {
    this.piece = next;
    this.cancelPiece();
    this.renderPiece();
    this.renderTokens();
    const surface = this.activeToken || this.target;
    const plain = this.pieceText();
    const ready = this.cards.get(cardKey(surface, plain));
    if (ready) {
      this.pending = '';
      this.card = ready;
      this.applyCard();
      this.setStatus('Из ранее собранных — запрос не потрачен.', 'ok');
    } else {
      this.pending = cardKey(surface, plain);
      if (this.card) this.card = { ...this.card, ...sentenceFields(plain, surface), sentenceTranslation: '' };
      this.applyCard();
      this.setStatus('Сейчас переведу этот кусок…', 'idle');
    }
    this.pieceTimer = window.setTimeout(() => {
      this.pieceTimer = 0;
      this.switchVoicePiece();
      // Ответ мог дойти, пока ждали паузу.
      if (!this.cards.has(cardKey(surface, plain))) this.host.requestCard(surface, false, plain);
    }, PIECE_DELAY);
  }

  private renderPiece(): void {
    const el = this.pieceEl;
    if (!el) return;
    const wider = widerPiece(this.base, this.piece);
    const narrower = narrowerPiece(this.base, this.piece, this.selectedSpan());
    el.hidden = !this.base || (!wider && !narrower);
    if (el.hidden) return;
    el.querySelector<HTMLButtonElement>('[data-piece="wide"]')!.disabled = !wider;
    el.querySelector<HTMLButtonElement>('[data-piece="narrow"]')!.disabled = !narrower;
    const chosen = document.createElement('mark');
    chosen.textContent = this.pieceText();
    const text = el.querySelector<HTMLElement>('.jpm-anki-piece-text')!;
    text.replaceChildren(this.base.slice(0, this.piece[0]), chosen, this.base.slice(this.piece[1]));
    // В длинном предложении кусок может оказаться ниже края блока.
    requestAnimationFrame(() => (text.scrollTop = Math.max(0, chosen.offsetTop - 8)));
  }

  /** Часть контекста, которую надо записать; undefined — всю фразу. */
  private audioPart(): AudioPart | undefined {
    const start = this.context.indexOf(this.base);
    const flat = (to: number): number => this.context.slice(0, to).replace(/\s+/g, '').length;
    if (!this.page.canCut || start < 0) return undefined;
    const part: AudioPart = [flat(start + this.piece[0]), flat(start + this.piece[1])];
    return part[0] === 0 && part[1] === flat(this.context.length) ? undefined : part;
  }

  /** Кусок сменился — запись нужна другая. */
  private switchVoicePiece(): void {
    if (!this.page.canCut) return;
    const ready = this.voices.get(String(this.audioPart() ?? ''));
    if (ready && ready === this.voice) return;
    this.recordingAbort?.abort();
    this.voiceTurn += 1;
    this.trimmer?.dispose();
    this.trimmer = null;
    this.voice = ready ?? null;
    if (!ready && this.settings.anki.sentenceAudio && this.page.hasTiming) void this.recordVoice();
    else this.renderVoice();
  }

  /** Предложение разбора — позиции чипов считаются по нему. */
  private sentence(): string {
    return this.base || this.card?.sentencePlain || '';
  }

  /** Текст от первого выбранного слова до последнего — вместе с тем, что между ними. */
  private selectedSurface(): string {
    const from = Math.min(this.anchor, this.focus);
    const to = Math.max(this.anchor, this.focus);
    const first = this.tokens[from];
    const last = this.tokens[to];
    if (!first || !last) return '';
    const sentence = this.sentence();
    return sentence ? sentence.slice(first.start, last.end) : first.surface;
  }

  private renderTokens(): void {
    if (!this.tokensEl) return;
    if (this.tokens.length === 0) {
      this.tokensEl.hidden = true;
      return;
    }

    const from = Math.min(this.anchor, this.focus);
    const to = Math.max(this.anchor, this.focus);
    this.tokensEl.hidden = false;

    // Чипы создаются один раз. Пересоздавать их на каждый ответ модели нельзя:
    // если замена случится между нажатием и отпусканием кнопки мыши, click по
    // старому узлу вообще не родится — клик по слову молча пропадал.
    if (this.tokensEl.childElementCount !== this.tokens.length) {
      this.tokensEl.replaceChildren(
        ...this.tokens.map((token, index) => {
          const chip = document.createElement('button');
          chip.className = 'jpm-token';
          chip.dataset['index'] = String(index);
          chip.title = `${token.meaning}\nCtrl+клик — расширить выбор до этого слова`;
          chip.innerHTML = `<span class="jpm-token-surface">${escapeHtml(token.surface)}</span><span class="jpm-token-gloss">${escapeHtml(truncate(token.meaning, 18))}</span>`;
          return chip;
        }),
      );
    }

    const chips = this.tokensEl.children;
    for (let index = 0; index < this.tokens.length; index += 1) {
      const selected = this.anchor >= 0 && index >= from && index <= to;
      chips[index]?.classList.toggle('jpm-token-active', selected);
      const { start, end } = this.tokens[index]!;
      chips[index]?.classList.toggle('jpm-token-away', end <= this.piece[0] || start >= this.piece[1]);
    }
    this.fitTokens();
  }

  /**
   * Список слов — не выше двух строк, остальное по кнопке «все слова».
   *
   * Длинная фраза давала десяток чипов, и они съедали полпанели: таблица полей
   * уезжала вниз, и без прокрутки не было видно даже значения слова. Какое слово
   * выбрано, и так написано строкой «Карточка для …» сразу под списком.
   */
  private fitTokens(): void {
    const list = this.tokensEl;
    const more = this.moreEl;
    if (!list || !more) return;

    const first = list.firstElementChild as HTMLElement | null;
    if (list.hidden || !first) {
      more.hidden = true;
      return;
    }
    const gap = Number.parseFloat(getComputedStyle(list).rowGap) || 5;
    const twoRows = first.offsetHeight * 2 + gap;

    list.style.maxHeight = '';
    const overflows = list.scrollHeight > twoRows + 2;
    list.style.maxHeight = overflows && !this.tokensOpen ? `${twoRows}px` : '';
    more.hidden = !overflows;
    more.textContent = this.tokensOpen ? 'свернуть слова' : `все слова (${this.tokens.length})`;
  }

  /* -------------------------------- кадр --------------------------------- */

  /* ----------------------------- аудио фразы ----------------------------- */

  /**
   * Тумблер «Аудио фразы» рядом с кадром.
   *
   * Сам по себе ничего не записывает: запись идёт, только когда тумблер включён.
   * Его положение запоминается — включили один раз, и дальше звук фразы пишется
   * при каждом открытии панели, пока его не выключат.
   */
  private renderVoice(): void {
    const el = this.voiceEl;
    if (!el) return;
    // Тайминги есть у субтитров YouTube и у вшитых, распознанных с кадра, — без них писать нечего.
    el.hidden = !this.page.hasTiming;
    if (el.hidden) return;

    const on = this.settings.anki.sentenceAudio;
    if (!on || this.recording) this.trimmer?.pause();
    const parts = [
      `<label class="jpm-anki-shot-toggle" data-voice-switch>
        <input type="checkbox" ${on ? 'checked' : ''} ${this.recording ? 'disabled' : ''} />
        <span>Аудио фразы</span>
      </label>`,
    ];

    if (this.recording) {
      parts.push('<span class="jpm-anki-shot-note">Записываю фразу — видео вернётся на место само.</span>');
    } else if (on && this.voice) {
      parts.push('<div data-voice-trim></div>');
      parts.push(`<div class="jpm-trim-actions">
        <button class="jpm-chip" data-voice-record>Перезаписать</button>
        <button class="jpm-chip jpm-trim-reset" data-voice-reset tabindex="-1">Вернуть целиком</button>
      </div>`);
    } else if (!on) {
      parts.push('<span class="jpm-anki-shot-note">Перемотаю к началу реплики, запишу её звук в Sentence Audio и верну видео.</span>');
    }
    if (this.voiceError) {
      parts.push(`<span class="jpm-anki-shot-note jpm-anki-voice-error">${escapeHtml(this.voiceError)}</span>`);
      if (on && !this.voice && !this.recording) parts.push('<button class="jpm-chip" data-voice-record>Повторить запись</button>');
    }

    el.innerHTML = parts.join('');
    // Дорожка живёт, пока жива запись: перерисовка блока не должна терять обрезку.
    if (on && this.voice && !this.recording) {
      this.trimmer ??= new AudioTrimmer(this.voice, (_, trimmed) => {
        const reset = this.voiceEl?.querySelector<HTMLButtonElement>('[data-voice-reset]');
        reset?.classList.toggle('is-shown', trimmed);
        if (reset) reset.tabIndex = trimmed ? 0 : -1;
      });
      el.querySelector('[data-voice-trim]')?.replaceWith(this.trimmer.element);
      el.querySelector('[data-voice-reset]')?.classList.toggle('is-shown', this.trimmer.trimmed);
    }
  }

  private switchVoice(): void {
    if (this.recording) return;
    const on = !this.settings.anki.sentenceAudio;
    this.settings.anki.sentenceAudio = on;
    void saveSentenceAudio(on).catch(() => undefined);
    this.voiceError = '';
    if (on && !this.voice) void this.recordVoice();
    else this.renderVoice();
  }

  /** Отмена записи: панель закрыли или убрали. */
  private recordingAbort: AbortController | null = null;

  /**
   * Панель уходит — запись, если идёт, прерывается, и видео сразу возвращается на
   * место. Иначе она доигрывала уже после закрытия окна.
   */
  dispose(): void {
    this.cancelPiece();
    this.voiceTurn += 1;
    this.trimmer?.dispose();
    this.trimmer = null;
    this.recordingAbort?.abort();
    this.recordingAbort = null;
  }

  /** Записи идут по одной: новая ждёт, пока прошлая вернёт видео на место. */
  private async recordVoice(): Promise<void> {
    if (!this.page.hasTiming) return;
    this.recordingAbort?.abort();
    const turn = ++this.voiceTurn;
    const before = this.voiceRun;
    this.voiceRun = before.then(() => (turn === this.voiceTurn ? this.record() : undefined));
    await this.voiceRun;
  }

  private async record(): Promise<void> {
    const part = this.audioPart();
    this.recording = true;
    this.voiceError = '';
    this.renderVoice();
    const abort = new AbortController();
    this.recordingAbort = abort;
    try {
      const voice = await this.page.record(abort.signal, part);
      this.voices.set(String(part ?? ''), voice);
      if (abort.signal.aborted) return;
      this.trimmer?.dispose();
      this.trimmer = null;
      this.voice = voice;
      logEvent('аудио: записано', { seconds: Number(voice.seconds.toFixed(2)), type: voice.dataUrl.slice(5, 15) });
    } catch (error) {
      if (error instanceof RecordingCancelled) return;
      this.voiceError = error instanceof Error ? error.message : 'Не удалось записать фразу.';
      logEvent('аудио: ошибка', this.voiceError);
    } finally {
      if (this.recordingAbort === abort) this.recordingAbort = null;
      this.recording = false;
      this.renderVoice();
    }
  }

  private async grabFrame(): Promise<void> {
    const result = await this.page.captureFrame();
    this.frame = result.ok ? result.frame : null;
    this.renderFrame(result.ok ? undefined : result.reason);
  }

  private renderFrame(reason?: string): void {
    if (!this.shotEl) return;

    if (!this.frame) {
      // Нет видео — на обычной странице это норма, блок просто не показываем.
      this.shotEl.hidden = !reason || reason.includes('не нашлось');
      this.shotEl.innerHTML = reason ? `<span class="jpm-anki-shot-note">${escapeHtml(reason)}</span>` : '';
      return;
    }

    this.shotEl.hidden = false;
    this.shotEl.innerHTML = `
      <img class="jpm-anki-shot-img" src="${this.frame.dataUrl}" alt="кадр видео" />
      <div class="jpm-anki-shot-side">
        <label class="jpm-anki-shot-toggle" data-shot-toggle>
          <input type="checkbox" ${this.attachFrame ? 'checked' : ''} />
          <span>Прикрепить кадр</span>
        </label>
        <span class="jpm-anki-shot-note">${this.frame.width}×${this.frame.height} · без всплывающих окон</span>
        <button class="jpm-chip" data-shot-retake>Снять заново</button>
      </div>`;
  }

  /* -------------------------------- поля --------------------------------- */

  private rememberTarget(): void {
    void saveAnkiTarget(this.settings.anki.deck, this.settings.anki.model).catch(() => undefined);
  }

  private async loadMeta(): Promise<void> {
    const response = await ankiCall<{ decks: string[]; models: string[] }>({ type: 'anki:meta' });
    if (!response.ok) {
      this.setStatus(response.hint ? `${response.message} ${response.hint}` : response.message, 'error');
      return;
    }

    fillSelect(this.deckSelect, response.data.decks, this.settings.anki.deck);
    fillSelect(this.modelSelect, response.data.models, this.settings.anki.model);
    this.settings.anki.deck = this.deckSelect?.value ?? '';
    this.settings.anki.model = this.modelSelect?.value ?? '';
    await this.loadFields();
  }

  private async loadFields(): Promise<void> {
    const model = this.settings.anki.model;
    if (!model) return;

    const response = await ankiCall<{ fields: string[] }>({ type: 'anki:fields', model });
    if (!response.ok) {
      this.setStatus(response.message, 'error');
      return;
    }
    this.fieldNames = response.data.fields;
    this.applyCard();
  }

  /** Подпись «карточка делается вот для этого слова» — чтобы состояние панели читалось однозначно. */
  private renderTarget(): void {
    if (!this.targetEl) return;
    const word = this.activeToken;
    this.targetEl.hidden = !word;
    if (!word) return;

    this.targetEl.replaceChildren('Карточка для ');
    const term = document.createElement('span');
    term.className = 'jpm-anki-target-word';
    term.textContent = `「${truncate(word, 40)}」`;
    this.targetEl.append(term);

    if (this.existing && word === this.target) {
      const warn = document.createElement('span');
      warn.className = 'jpm-anki-existing';
      warn.textContent = ` · уже есть в колоде «${this.existing.deck}»`;
      this.targetEl.append(warn);
    }

    // Вернуться ко всему выражению после клика по отдельному слову — одним нажатием,
    // без Ctrl+клика по второму краю фразы.
    if (this.target && word !== this.target && this.targetSpan(this.sentence())) {
      const whole = document.createElement('button');
      whole.className = 'jpm-anki-link';
      whole.dataset['whole'] = '';
      whole.textContent = `весь фрагмент 「${truncate(this.target, 24)}」`;
      this.targetEl.append(' · ', whole);
    }
  }

  /** Порядок строк — как поля идут в самом типе заметки, а не как удобно коду. */
  private applyCard(): void {
    this.renderTarget();
    if (!this.tableEl) return;
    this.tableEl.replaceChildren();
    this.values.clear();

    const mapping = mapFields(this.fieldNames);
    if (mapping.size === 0) {
      const empty = document.createElement('div');
      empty.className = 'jpm-anki-row';
      empty.textContent = 'Ни одно поле этого типа заметки не распознано — выберите другой тип.';
      this.tableEl.append(empty);
      return;
    }

    for (const fieldName of this.fieldNames) {
      const key = mapping.get(fieldName);
      if (!key) continue;
      // Кадром управляет блок с превью и галочкой выше — строка в таблице только повторяла бы его.
      if (key === 'picture' || key === 'sentenceAudio') continue;

      const value = this.card && key !== 'wordAudio' ? this.card[key] : '';
      this.values.set(fieldName, value);

      const line = document.createElement('div');
      line.className = 'jpm-anki-row';

      const name = document.createElement('div');
      name.className = 'jpm-anki-name';
      name.textContent = fieldName;

      const source = document.createElement('div');
      source.className = 'jpm-anki-source';
      source.textContent = SOURCE_LABEL[key] ?? '';

      if (key === 'wordAudio') {
        const note = document.createElement('div');
        note.className = 'jpm-anki-value jpm-anki-muted';
        const audio = this.card?.wordAudioData;
        if (audio) {
          note.textContent = 'озвучка найдена · ';
          const play = document.createElement('button');
          play.className = 'jpm-anki-link';
          play.textContent = 'прослушать';
          play.addEventListener('click', () => void new Audio(audio).play().catch(() => undefined));
          note.append(play);
        } else {
          note.textContent = this.card ? 'записи для слова нет' : '…';
        }
        line.append(name, note, source);
      } else if (key === 'pitch') {
        // Рисунок, а не HTML-код: так поле и будет выглядеть в карточке. Разметку строит
        // pitchHtml из чтения каной с экранированием — вставлять её как HTML безопасно.
        const preview = document.createElement('div');
        preview.className = `jpm-anki-value jpm-anki-pitch${value ? '' : ' jpm-anki-muted'}`;
        if (value) preview.innerHTML = value;
        else preview.textContent = this.card ? 'нет в словаре интонации' : '…';
        line.append(name, preview, source);
      } else {
        const input = document.createElement('textarea');
        input.className = 'jpm-anki-value';
        input.rows = 1;
        input.value = value;
        input.placeholder = this.card ? '—' : '…';
        input.addEventListener('input', () => {
          this.values.set(fieldName, input.value);
          grow(input);
        });
        line.append(name, input, source);
        requestAnimationFrame(() => grow(input));
      }

      this.tableEl.append(line);
    }
  }

  /* ------------------------------ отправка ------------------------------- */

  private async submit(action: 'anki:add' | 'anki:update'): Promise<void> {
    // Пока идёт запись, видео перемотано назад, а звука ещё нет — ждём её конца.
    if (this.recording) {
      this.setStatus('Дождитесь конца записи фразы.', 'idle');
      return;
    }
    if (this.pending) {
      this.setStatus('Дождитесь перевода — поля ещё собираются.', 'idle');
      return;
    }
    if (!this.settings.anki.deck || !this.settings.anki.model) {
      this.setStatus('Не выбрана колода или тип заметки.', 'error');
      return;
    }

    const fields: Record<string, string> = {};
    for (const [name, value] of this.values) {
      if (value.trim()) fields[name] = value;
    }

    this.busy = true;
    this.setStatus(action === 'anki:add' ? 'Создаём карточку…' : 'Дополняем последнюю заметку…', 'idle');

    const mapping = [...mapFields(this.fieldNames)];

    // Медиа сначала кладём в медиатеку Anki, потом ссылаемся на них из полей.
    if (this.frame && this.attachFrame) {
      const pictureField = mapping.find(([, key]) => key === 'picture')?.[0];
      if (pictureField) {
        const media = await ankiCall<{ filename: string }>({
          type: 'anki:media',
          filename: `jpm_${Date.now()}.jpg`,
          dataUrl: this.frame.dataUrl,
        });
        if (media.ok) fields[pictureField] = `<img src="${media.data.filename}">`;
        else this.setStatus(`Кадр не сохранился: ${media.message}`, 'error');
      }
    }

    if (this.voice && this.settings.anki.sentenceAudio) {
      const voiceField = mapping.find(([, key]) => key === 'sentenceAudio')?.[0];
      if (!voiceField) {
        this.setStatus('В этом типе заметки нет поля Sentence Audio — запись фразы не прикреплена.', 'error');
      } else {
        const voice = this.trimmer?.result() ?? this.voice;
        logEvent('аудио: в карточку', { seconds: Number(voice.seconds.toFixed(2)), trimmed: this.trimmer?.trimmed ?? false });
        const media = await ankiCall<{ filename: string }>({
          type: 'anki:media',
          filename: `jpm_sentence_${Date.now()}.${voice.dataUrl.startsWith('data:audio/wav') ? 'wav' : 'webm'}`,
          dataUrl: voice.dataUrl,
        });
        if (media.ok) fields[voiceField] = `[sound:${media.data.filename}]`;
        else this.setStatus(`Аудио фразы не сохранилось: ${media.message}`, 'error');
      }
    }

    if (this.card?.wordAudioData) {
      const audioField = mapping.find(([, key]) => key === 'wordAudio')?.[0];
      if (audioField) {
        const media = await ankiCall<{ filename: string }>({
          type: 'anki:media',
          filename: `jpm_${this.card.term.replace(/[^\p{L}\p{N}]/gu, '') || 'word'}_${Date.now()}.mp3`,
          dataUrl: this.card.wordAudioData,
        });
        if (media.ok) fields[audioField] = `[sound:${media.data.filename}]`;
      }
    }

    if (Object.keys(fields).length === 0) {
      this.busy = false;
      this.setStatus('Все поля пустые — добавлять нечего.', 'error');
      return;
    }

    const response = await ankiCall<{ noteId: number; created: boolean; written?: string[] }>({
      type: action,
      note: { deck: this.settings.anki.deck, model: this.settings.anki.model, fields, tags: [] },
    });
    this.busy = false;

    if (!response.ok) {
      this.setStatus(response.hint ? `${response.message} ${response.hint}` : response.message, 'error');
      return;
    }

    const { noteId, created, written } = response.data;
    // Карточка ушла в эту колоду — значит, выбор подтверждён, даже если его не меняли.
    this.rememberTarget();
    this.setStatus(
      created ? `Карточка создана · #${noteId}` : `Дополнено полей: ${written?.length ?? 0} · #${noteId}`,
      'ok',
    );

    const open = document.createElement('button');
    open.className = 'jpm-anki-link';
    open.textContent = 'Открыть в Anki';
    open.addEventListener('click', () => void ankiCall({ type: 'anki:browse', noteId }));
    this.statusEl?.append(' ', open);
  }

  private setStatus(text: string, tone: 'idle' | 'ok' | 'error'): void {
    if (!this.statusEl) return;
    if (tone === 'error') logEvent('Anki: ошибка', text);
    this.statusEl.textContent = text;
    this.statusEl.dataset['tone'] = tone;
  }
}

const cardKey = (surface: string, sentence: string): string => `${surface}\n${sentence}`;

function grow(input: HTMLTextAreaElement): void {
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight, 90)}px`;
}

function fillSelect(select: HTMLSelectElement | null, values: string[], preferred: string): void {
  if (!select) return;
  select.replaceChildren(
    ...values.map((value) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = value;
      return option;
    }),
  );
  if (preferred && values.includes(preferred)) select.value = preferred;
}

/** Проставляет словам позиции в предложении, идя слева направо. */
function withPositions(tokens: CardToken[], sentence: string, start = 0): TokenSpan[] {
  const spans: TokenSpan[] = [];
  let cursor = start;
  for (const token of tokens) {
    const at = sentence.indexOf(token.surface, cursor);
    if (at < 0) continue;
    spans.push({ ...token, start: at, end: at + token.surface.length });
    cursor = at + token.surface.length;
  }
  return spans;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
