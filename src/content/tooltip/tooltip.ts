import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
import type { Placement, VirtualElement } from '@floating-ui/dom';

import { PORT_NAME, extensionAlive } from '../../shared/messages';
import {
  PROVIDERS,
  loadMode,
  loadPanelSize,
  savePanelSize,
  saveMode,
  saveModel,
} from '../../shared/settings';
import { logEvent } from '../../shared/debug';
import { collapseWhitespace, truncate } from '../../shared/japanese';
import type {
  AnkiResponse,
  CardFields,
  ExistingNote,
  CardToken,
  ChatMessage,
  ExplainRequest,
  PanelMode,
  PanelSize,
  ServerMessage,
  Settings,
} from '../../types';
import { analysisToText, parseAnalysis, type Analysis } from './analysis';
import { AnalysisView } from './analysis-view';
import { AnkiPanel } from '../anki/anki-panel';
import { localPage, type PageBridge } from '../page-bridge';
import { HistoryPanel } from './history-panel';
import { renderMarkdown } from './markdown';
import type { CueTiming } from '../captions/caption-history';
import { MiniView, decode } from './mini-view';
import {
  TIMING,
  boxOf,
  fadeOut,
  flyFrom,
  markOf,
  morphBox,
  reducedMotion,
  settled,
  spinIcon,
  stagger,
  type Mark,
} from './motion';
// Tailwind-бандл как строка: вставляем его <style>-тегом внутрь Shadow Root.
import shadowStyles from '../content.css?inline';

const ICONS = {
  dock: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>',
  retry: '<svg viewBox="0 0 24 24"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18"/><path d="M6 6l12 12"/></svg>',
  send: '<svg viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>',
  stop: '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14"/><path d="M5 12h14"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 6l-6 6 6 6"/></svg>',
  history: '<svg viewBox="0 0 24 24"><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1"/><path d="M3 4v4h4"/><path d="M12 8v4.5l3 1.8"/></svg>',
  compact: '<svg viewBox="0 0 24 24"><path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="M14 10l7-7"/><path d="M3 21l7-7"/></svg>',
  expand: '<svg viewBox="0 0 24 24"><path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="M21 3l-7 7"/><path d="M3 21l7-7"/></svg>',
};

/** Ниже этих размеров окно сжимать нельзя — иначе разбор нечитаем. */
const MIN_WIDTH = 320;
const MIN_HEIGHT = 220;

/**
 * Потолок ширины окна.
 *
 * Запомненный размер снимал ограничение `max-width` из стилей совсем, и уголок
 * растягивался до края экрана. Панель на всю ширину браузера накрывает читаемый
 * текст, а строка перевода в ней уходит за полторы сотни знаков — читать её
 * невозможно. Разбор идёт одной колонкой, шире этого ему попросту нечем занять
 * место; запас против стилевых 620 оставлен на таблицу полей Anki.
 */
const MAX_WIDTH = 900;

/** Предел ширины из стилей: по нему оцениваем, до чего окно дорастёт к концу разбора. */
const CSS_MAX_WIDTH = 620;

/** Зазор между окном и колонкой текста, когда окно встаёт на поле страницы. */
const SIDE_GAP = 16;

/** Предел, после которого смена формы считается сорвавшейся и замок снимается силой. */
const MORPH_WATCHDOG = 2200;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

const STOPPED_EVENTS = [
  'pointerdown',
  'pointerup',
  'mousedown',
  'mouseup',
  'click',
  'dblclick',
  'keydown',
  'keyup',
  'keypress',
  'wheel',
  'touchstart',
] as const;

export interface OpenParams {
  request: ExplainRequest;
  settings: Settings;
  /** Живой диапазон выделения — тултип следует за ним при скролле. */
  range: Range | null;
  /** Резерв, если диапазона нет (вызов по хоткею без выделения мышью). */
  point: { x: number; y: number };
  /** Где в видео звучит фраза — для записи аудио. null, если фраза не из субтитров. */
  timing?: CueTiming | null;
  /**
   * Доступ к видео страницы — кадр и запись фразы. В боковой панели страница чужая,
   * и это делает content script вкладки по сообщению; по умолчанию — прямо здесь.
   */
  page?: PageBridge;
  /**
   * Выбрана боковая панель, но открыть её сама собой Chrome не дал: в шапке окна
   * появляется кнопка «В боковую панель». Щелчок — жест, на него панель открывается.
   */
  toSidePanel?: () => Promise<boolean>;
}

/** Окно разбора встроено в страницу расширения (боковую панель), а не лежит поверх сайта. */
export interface EmbedOptions {
  container: HTMLElement;
  /** Пользователь закрыл разбор — панель возвращается к стартовому экрану. */
  onClose: () => void;
}

export class ExplainTooltip {
  private host: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private panel: HTMLDivElement | null = null;
  private sentenceEl: HTMLDivElement | null = null;
  private sentenceBodyEl: HTMLDivElement | null = null;
  private bodyEl: HTMLDivElement | null = null;
  private analysisEl: HTMLDivElement | null = null;
  private alertEl: HTMLDivElement | null = null;
  private threadEl: HTMLDivElement | null = null;
  private statusEl: HTMLButtonElement | null = null;
  private modelMenu: HTMLDivElement | null = null;
  private copyBtn: HTMLButtonElement | null = null;
  private inputEl: HTMLTextAreaElement | null = null;
  private sendBtn: HTMLButtonElement | null = null;
  private chipsEl: HTMLDivElement | null = null;
  private ankiBtn: HTMLButtonElement | null = null;
  private ankiPanel: AnkiPanel | null = null;
  private historyBtn: HTMLButtonElement | null = null;
  private historyPanel: HistoryPanel | null = null;
  private cardPort: chrome.runtime.Port | null = null;
  /** Пользователь перетащил или растянул окно — авторепозиционирование выключается. */
  private userPlaced = false;
  private userSize: PanelSize | null = null;
  /** Карточки разбора первого ответа. */
  private analysis: AnalysisView | null = null;
  /** Последний разобранный ответ — из него берутся единицы для панели Anki. */
  private lastAnalysis: Analysis | null = null;
  /** Элемент, в который печатается ответ на уточняющий вопрос. */
  private output: HTMLDivElement | null = null;

  /** Компактная карточка: живёт рядом с разбором и показывается вместо него. */
  private miniView: MiniView | null = null;
  private modeBtn: HTMLButtonElement | null = null;
  /** Поля карточки для выделенного фрагмента: один ответ кормит и мини-вид, и Anki. */
  private card: CardFields | null = null;
  /** Разбор уже запрашивался — при возврате к полному виду второй раз не идём. */
  private analysisRequested = false;
  /** Слово уже есть в колоде — тогда модель в компактном режиме не спрашиваем. */
  private existing: ExistingNote | null = null;
  private lookupDone = false;
  private cardRequested = false;
  /** Идёт смена формы окна: повторные переключения в это время игнорируются. */
  private morphing = false;
  /** Сторожевой таймер замка: не даёт сорвавшейся анимации запереть окно насовсем. */
  private morphTimer = 0;
  /** Режим, которого попросили посреди перехода: применится, как только тот закончится. */
  private pendingMode: PanelMode | null = null;
  /** На время морфинга позицию держит анимация — autoUpdate не должен в неё вмешиваться. */
  private positionLocked = false;

  private port: chrome.runtime.Port | null = null;
  private stopAutoUpdate: (() => void) | null = null;
  private updatePosition: (() => Promise<void>) | null = null;
  private disposers: Array<() => void> = [];

  private params: OpenParams | null = null;
  private anchorRect: DOMRect | null = null;
  /** История диалога после первого разбора. */
  private turns: ChatMessage[] = [];
  private raw = '';
  private streaming = false;
  private frame = 0;
  private copyTimer = 0;
  private hintTimer = 0;
  /** Идёт анимация смены вида — новые переключения в это время игнорируются. */
  private viewTimer = 0;

  /** Полный разбор или компактная карточка. Помнится между вызовами: майнинг идёт сериями. */
  private mode: PanelMode = 'full';

  constructor(private readonly embed: EmbedOptions | null = null) {
    // Размер, до которого пользователь растянул окно в прошлый раз.
    void loadPanelSize().then((size) => {
      this.userSize = size;
    });
    void loadMode().then((mode) => {
      this.mode = mode;
    });

  }

  get isOpen(): boolean {
    return this.host !== null;
  }

  /** Разбор показан в боковой панели: место и размер задаёт она, окно никуда не ездит. */
  private get docked(): boolean {
    return this.embed !== null;
  }

  /** Проверка «событие пришло изнутри тултипа» — работает и сквозь Shadow DOM. */
  contains(event: Event): boolean {
    if (!this.host) return false;
    const path = event.composedPath();
    return path.includes(this.host) || (this.shadow !== null && path.includes(this.shadow));
  }

  open(params: OpenParams): void {
    this.close();
    logEvent('разбор: открыт', {
      selection: params.request.selection,
      context: params.request.context,
      before: params.request.before,
      after: params.request.after,
      timing: params.timing ? { start: params.timing.start, end: params.timing.end } : null,
    });
    this.params = params;
    this.anchorRect = params.range ? params.range.getBoundingClientRect() : null;

    this.mount(params.settings);
    this.showLoading();
    this.attachGlobalListeners();
    this.position();

    // В компактном режиме разбор не запрашивается вовсе: полей карточки хватает и на
    // перевод, и на майнинг, а это один короткий ответ вместо длинного разбора.
    if (this.mode === 'mini') this.requestMiniCard();
    else this.startAnalysis(params.request);
  }

  close(): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    if (this.hintTimer) clearTimeout(this.hintTimer);
    if (this.viewTimer) clearTimeout(this.viewTimer);
    if (this.morphTimer) clearTimeout(this.morphTimer);
    this.frame = 0;
    this.copyTimer = 0;
    this.hintTimer = 0;
    this.viewTimer = 0;
    this.morphTimer = 0;

    if (this.port) {
      try {
        this.port.postMessage({ type: 'abort' });
      } catch {
        /* порт уже мёртв */
      }
      this.port.disconnect();
      this.port = null;
    }

    this.cardPort?.disconnect();
    this.cardPort = null;
    this.ankiPanel?.dispose();
    this.ankiPanel = null;
    this.historyPanel = null;
    this.historyBtn = null;
    this.miniView = null;
    this.modeBtn = null;
    this.card = null;
    this.analysisRequested = false;
    this.cardRequested = false;
    this.existing = null;
    this.lookupDone = false;
    this.morphing = false;
    this.positionLocked = false;
    this.pendingMode = null;

    this.stopAutoUpdate?.();
    this.stopAutoUpdate = null;
    this.updatePosition = null;
    this.userPlaced = false;
    this.beforeTall = null;

    for (const dispose of this.disposers.splice(0)) dispose();

    this.host?.remove();
    this.host = null;
    this.shadow = null;
    this.panel = null;
    this.sentenceEl = null;
    this.sentenceBodyEl = null;
    this.bodyEl = null;
    this.analysisEl = null;
    this.alertEl = null;
    this.threadEl = null;
    this.statusEl = null;
    this.modelMenu = null;
    this.copyBtn = null;
    this.inputEl = null;
    this.sendBtn = null;
    this.chipsEl = null;
    this.ankiBtn = null;
    this.analysis = null;
    this.lastAnalysis = null;
    this.output = null;
    this.params = null;
    this.anchorRect = null;
    this.turns = [];
    this.raw = '';
    this.streaming = false;
  }

  /**
   * Короткая подсказка вместо тишины: пользователь нажал хоткей, а разбирать нечего.
   * Живёт пару секунд и исчезает сама.
   */
  showHint(message: string, settings: Settings, point: { x: number; y: number }): void {
    this.close();
    this.params = {
      request: { selection: '', context: '', pageTitle: '', url: '' },
      settings,
      range: null,
      point,
    };

    const { host, shadow, root } = this.createShell(settings);
    const panel = document.createElement('div');
    panel.className = 'jpm-panel jpm-hint animate-jpm-in';
    panel.setAttribute('role', 'status');
    panel.textContent = message;

    root.append(panel);
    this.parentFor().append(host);

    this.host = host;
    this.shadow = shadow;
    this.panel = panel;
    for (const type of STOPPED_EVENTS) host.addEventListener(type, this.stopEvent);

    this.attachGlobalListeners();
    this.position();
    this.hintTimer = window.setTimeout(() => this.close(), 2600);
  }

  /* ----------------------------- разметка ----------------------------- */

  /** Хост + Shadow Root + стили: общая основа для тултипа и для подсказки. */
  private createShell(settings: Settings): { host: HTMLDivElement; shadow: ShadowRoot; root: HTMLDivElement } {
    const host = document.createElement('div');
    host.setAttribute('data-jp-mnemonic', 'host');

    // Наследуемые свойства (letter-spacing, text-transform, visibility и т.д.) протекают внутрь
    // Shadow DOM через хост. Правило страницы вида `div { letter-spacing: 2px !important }`
    // перебивает обычный инлайн-стиль, поэтому сбрасываем всё с !important.
    const hostStyle: Array<[string, string]> = this.embed
      ? [
          ['all', 'initial'],
          ['display', 'block'],
          ['width', '100%'],
          ['height', '100%'],
        ]
      : [
          ['all', 'initial'],
          ['position', 'fixed'],
          ['top', '0'],
          ['left', '0'],
          ['width', '0'],
          ['height', '0'],
          ['z-index', '2147483647'],
        ];
    for (const [property, value] of hostStyle) {
      host.style.setProperty(property, value, 'important');
    }

    const shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = shadowStyles;

    const root = document.createElement('div');
    root.className = this.embed ? 'jpm-root jpm-embedded' : 'jpm-root';
    root.dataset['theme'] = settings.theme;
    root.style.fontSize = `${settings.fontSize}px`;
    // Перевод под спойлером: размыт до клика, чтобы сначала попробовать понять фразу самому.
    if (settings.hideTranslation) {
      root.classList.add('jpm-hide-translation');
      root.addEventListener('click', (event) => {
        const spoiler = (event.target as HTMLElement | null)?.closest('.jpm-sentence-ru, .jpm-mini-ru');
        spoiler?.classList.add('jpm-revealed');
      });
    }

    shadow.append(style, root);
    return { host, shadow, root };
  }

  private mount(settings: Settings): void {
    const { host, shadow, root } = this.createShell(settings);

    const panel = document.createElement('div');
    panel.className = 'jpm-panel animate-jpm-in';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Разбор японской грамматики');
    panel.innerHTML = `
      <div class="jpm-header" title="Перетащить · двойной щелчок — на всю высоту экрана и обратно">
        <span class="jpm-dot"></span>
        <div class="jpm-source" data-role="source"></div>
        <div class="jpm-actions">
          <button class="jpm-btn" data-action="dock" data-role="dock" title="Открыть в боковой панели" aria-label="Открыть в боковой панели" hidden>${ICONS.dock}</button>
          <button class="jpm-btn" data-action="mode" data-role="mode"></button>
          <button class="jpm-btn" data-action="history" title="История разборов" aria-label="История разборов">${ICONS.history}</button>
          <button class="jpm-btn" data-action="retry" title="Повторить запрос" aria-label="Повторить запрос">${ICONS.retry}</button>
          <button class="jpm-btn" data-action="close" title="Закрыть (Esc)" aria-label="Закрыть">${ICONS.close}</button>
        </div>
      </div>
      <div class="jpm-sentence" data-role="sentence">
        <div data-role="sentence-body"></div>
      </div>
      <div class="jpm-body" tabindex="-1">
        <div data-role="analysis"></div>
        <div class="jpm-alert" data-role="alert"></div>
        <div class="jpm-ai" data-role="ai">
          <div class="jpm-ai-head"><span class="jpm-ai-dot"></span><span>Спросить AI</span></div>
          <div class="jpm-chips"></div>
          <div class="jpm-ai-row">
            <textarea class="jpm-input" rows="1" enterkeyhint="send"
              placeholder="Задайте вопрос по фразе…" aria-label="Вопрос о выделенном фрагменте"></textarea>
            <button class="jpm-send" data-action="send" title="Отправить (Enter)" aria-label="Отправить">${ICONS.send}</button>
          </div>
          <div class="jpm-thread" data-role="thread"></div>
        </div>
      </div>
      <div class="jpm-footer">
        <button class="jpm-btn jpm-btn-sm" data-action="copy" title="Скопировать разбор" aria-label="Скопировать разбор">${ICONS.copy}</button>
        <button class="jpm-status" data-action="models" data-role="status" title="Сменить модель" aria-haspopup="menu"></button>
        <button class="jpm-primary" data-action="anki" disabled>
          <span data-role="anki-label">Сделать карточку</span>${ICONS.plus}
        </button>
      </div>
      <div class="jpm-resize" data-role="resize" title="Растянуть"></div>
    `;

    root.append(panel);
    this.parentFor().append(host);

    this.host = host;
    this.shadow = shadow;
    this.panel = panel;
    this.sentenceEl = panel.querySelector<HTMLDivElement>('[data-role="sentence"]');
    this.sentenceBodyEl = panel.querySelector<HTMLDivElement>('[data-role="sentence-body"]');
    this.bodyEl = panel.querySelector<HTMLDivElement>('.jpm-body');
    this.analysisEl = panel.querySelector<HTMLDivElement>('[data-role="analysis"]');
    this.alertEl = panel.querySelector<HTMLDivElement>('[data-role="alert"]');
    this.threadEl = panel.querySelector<HTMLDivElement>('[data-role="thread"]');
    this.statusEl = panel.querySelector<HTMLButtonElement>('[data-role="status"]');
    this.copyBtn = panel.querySelector<HTMLButtonElement>('[data-action="copy"]');
    this.inputEl = panel.querySelector<HTMLTextAreaElement>('.jpm-input');
    this.sendBtn = panel.querySelector<HTMLButtonElement>('.jpm-send');
    this.chipsEl = panel.querySelector<HTMLDivElement>('.jpm-chips');
    this.ankiBtn = panel.querySelector<HTMLButtonElement>('[data-action="anki"]');
    this.historyBtn = panel.querySelector<HTMLButtonElement>('[data-action="history"]');
    this.modeBtn = panel.querySelector<HTMLButtonElement>('[data-role="mode"]');

    // Компактная карточка создаётся сразу и ждёт своего часа рядом с разбором: так
    // переключение режима — это показать и спрятать, а не собрать вид заново.
    this.miniView = new MiniView(collapseWhitespace(this.params?.request.selection ?? ''));
    panel.querySelector('.jpm-footer')?.before(this.miniView.element);
    this.applyModeChrome();
    // Карточка уже в документе — кегль заголовка можно посчитать по настоящей ширине.
    this.miniView.refit();

    this.applyPanelSizing();
    panel.querySelector<HTMLButtonElement>('[data-role="dock"]')?.toggleAttribute('hidden', !this.params?.toSidePanel);

    panel.querySelector('.jpm-header')?.addEventListener('pointerdown', this.onHeaderPointerDown as EventListener);
    panel.querySelector('.jpm-header')?.addEventListener('dblclick', this.onHeaderDoubleClick as EventListener);
    panel.querySelector('.jpm-resize')?.addEventListener('pointerdown', this.onResizePointerDown as EventListener);

    // Выключенная в настройках интеграция прячет кнопку совсем; включённая показывает
    // её всегда — серой, пока не выяснится, отвечает ли AnkiConnect.
    if (this.ankiBtn) this.ankiBtn.hidden = !settings.anki.enabled;
    if (settings.anki.enabled) void this.probeAnki();

    const source = panel.querySelector<HTMLDivElement>('[data-role="source"]');
    if (source && this.params) {
      const request = this.params.request;
      source.textContent = truncate(request.pageTitle || hostnameOf(request.url) || 'Разбор фрагмента', 70);
    }

    this.renderChips();

    this.inputEl?.addEventListener('keydown', this.onInputKeyDown);
    this.inputEl?.addEventListener('input', this.autoGrowInput);
    this.inputEl?.addEventListener('focus', this.onComposerFocus);
    this.inputEl?.addEventListener('blur', this.onComposerBlur);
    panel.addEventListener('click', this.onPanelClick);

    // Изолируем страницу от событий внутри тултипа: плееры перехватывают пробел, стрелки, скролл.
    // Слушаем на хосте в фазе всплытия: события успевают отработать внутри Shadow DOM
    // (включая делегирование на панели) и только потом обрываются, не доходя до страницы.
    for (const type of STOPPED_EVENTS) {
      host.addEventListener(type, this.stopEvent);
    }
  }

  /** В полноэкранном режиме элементы вне fullscreen-элемента не отображаются. */
  private parentFor(): HTMLElement {
    if (this.embed) return this.embed.container;
    const fullscreen = document.fullscreenElement;
    if (fullscreen instanceof HTMLElement) return fullscreen;
    return document.body ?? document.documentElement;
  }

  /* ---------------------------- компактный вид -------------------------- */

  /**
   * Размеры окна под текущий режим.
   *
   * Запомненный размер — это размер окна с разбором, компактной карточке он не идёт:
   * она должна быть маленькой, иначе весь смысл режима теряется. Поэтому в мини-виде
   * инлайновые размеры снимаются и ширину задаёт стиль, а при возврате восстанавливаются.
   */
  private applyPanelSizing(): void {
    const panel = this.panel;
    if (!panel) return;
    if (this.docked) return;

    if (this.mode === 'mini' || !this.userSize) {
      panel.style.width = '';
      panel.style.height = '';
      panel.style.maxWidth = '';
      panel.style.maxHeight = '';
      return;
    }

    // Размер запомнен на всю страницу, а открыться тултип может внутри кадра плеера:
    // там окно меньше, и сохранённые размеры пришлось бы обрезать по краям.
    // Потолок применяется и к уже сохранённому размеру: иначе однажды растянутое
    // на весь экран окно осталось бы таким навсегда.
    panel.style.width = `${clamp(this.userSize.width, MIN_WIDTH, Math.min(MAX_WIDTH, window.innerWidth - 16))}px`;
    panel.style.height = `${clamp(this.userSize.height, MIN_HEIGHT, window.innerHeight - 16)}px`;
    panel.style.maxWidth = 'none';
    panel.style.maxHeight = 'none';
  }

  /** Обвязка режима: атрибут панели, иконка переключателя, что показано, какие размеры. */
  private applyModeChrome(animate = false): void {
    const mini = this.mode === 'mini';
    if (this.panel) this.panel.dataset['mode'] = this.mode;

    if (this.modeBtn) {
      this.modeBtn.innerHTML = mini ? ICONS.expand : ICONS.compact;
      const title = mini ? 'Полный разбор' : 'Компактно: слово, чтение, перевод';
      this.modeBtn.title = title;
      this.modeBtn.setAttribute('aria-label', title);
      this.modeBtn.classList.toggle('jpm-btn-active', mini);

      // Иконку только что подменили — новая должна встать на место с подскоком,
      // иначе кнопка выглядит так, будто на нажатие не ответила.
      const icon = this.modeBtn.querySelector<HTMLElement>('svg');
      if (animate && icon && !reducedMotion()) spinIcon(icon, !mini);
    }

    this.sentenceEl?.toggleAttribute('hidden', mini);
    this.bodyEl?.toggleAttribute('hidden', mini);
    this.miniView?.element.toggleAttribute('hidden', !mini);
    this.applyPanelSizing();
  }

  /**
   * Общий элемент перехода: выделенное слово в предложении или заголовок карточки.
   * Один и тот же текст в обоих видах — именно он и перелетает между ними.
   */
  private termElement(): HTMLElement | null {
    if (this.mode === 'mini') return this.miniView?.termElement ?? null;
    return this.analysis?.targetElement() ?? null;
  }

  /**
   * Смена режима с морфингом окна.
   *
   * Порядок важен: сначала старое содержимое уходит, потом подменяется вид и окно
   * встаёт на новое место, и только после этого запускается анимация — она играет
   * из прошлой геометрии в уже посчитанную новую. Поэтому анимацию можно оборвать
   * в любой момент, и вёрстка останется верной.
   */
  private async switchMode(next: PanelMode): Promise<void> {
    const panel = this.panel;
    if (!panel) return;
    // Из панели Anki или истории режим не переключаем: кнопка на это время выключена.
    if (this.ankiPanel || this.historyPanel) return;

    // Нажатие посреди перехода раньше просто терялось: жмёшь — и ничего не происходит,
    // ровно то ощущение, что кнопка залипла. Теперь последнее нажатие ждёт своей очереди.
    if (this.morphing || this.viewTimer) {
      this.pendingMode = next;
      return;
    }
    if (next === this.mode) return;

    this.beginMorph();
    const quick = reducedMotion();
    const from = boxOf(panel);
    const termFrom = this.readTermMark();
    const leaving = this.mainView();
    let pinned: HTMLElement[] = [];

    try {
      if (quick) {
        for (const element of leaving) element.style.opacity = '0';
      } else {
        await Promise.all(leaving.map((element) => settled(fadeOut(element), TIMING.out + 80)));
      }

      // Пока уходило старое содержимое, окно могли закрыть — доигрывать переход не на чем.
      if (this.panel !== panel) return;

      this.mode = next;
      saveMode(next);
      this.applyModeChrome(true);
      // Анимацию ухода снимаем вручную: с fill: 'both' она продолжала бы держать
      // прозрачность, и вид, к которому вернутся позже, остался бы невидимым.
      for (const element of leaving) {
        element.style.opacity = '';
        for (const animation of element.getAnimations()) animation.cancel();
      }
      this.applyMode();

      const entering = this.mainView();
      // Пока коробка едет, содержимое держим в его конечной ширине: иначе текст
      // переверстался бы дважды — сначала по старой ширине, потом по новой.
      pinned = entering.map((element) => {
        element.style.width = `${element.getBoundingClientRect().width}px`;
        return element;
      });

      if (this.userPlaced) this.clampIntoView();
      else await this.reposition();
      if (this.panel !== panel) return;
      if (quick) return;

      this.positionLocked = true;
      const termTo = this.termElement();
      const box = morphBox(panel, from);
      if (termFrom && termTo) flyFrom(termTo, termFrom);
      stagger(this.enteringRows(entering));

      await settled(box, TIMING.box + 120);
    } finally {
      // Что бы ни случилось по дороге — отказ позиционирования, закрытие окна, сбой
      // анимации, — замок снимается здесь. Иначе одно неудачное переключение запирало
      // кнопку режима насовсем, и окно оставалось «залипшим».
      for (const element of pinned) element.style.width = '';
      this.endMorph();
      if (this.panel === panel) {
        // Содержимое могло оказаться выше, чем было в момент замера, — окно подвинем.
        if (this.userPlaced) this.clampIntoView();
        else void this.reposition();

        const queued = this.pendingMode;
        this.pendingMode = null;
        if (queued && queued !== this.mode) void this.switchMode(queued);
      }
    }
  }

  /**
   * Замок на время смены формы окна.
   *
   * Сторожевой таймер обязателен: анимация может не доиграть никогда (вкладка ушла
   * в фон, таймлайн остановлен), а флаг, оставшийся поднятым, запирает переключатель
   * режима и панели целиком.
   */
  private beginMorph(): void {
    this.morphing = true;
    this.panel?.classList.add('jpm-morphing');
    if (this.morphTimer) clearTimeout(this.morphTimer);
    this.morphTimer = window.setTimeout(() => this.endMorph(), MORPH_WATCHDOG);
  }

  private endMorph(): void {
    if (this.morphTimer) clearTimeout(this.morphTimer);
    this.morphTimer = 0;
    this.positionLocked = false;
    this.morphing = false;
    this.panel?.classList.remove('jpm-morphing');
  }

  /** Строки, которые проявляются лесенкой. Заголовок исключён — он прилетает сам. */
  private enteringRows(entering: HTMLElement[]): HTMLElement[] {
    if (this.mode === 'mini') return this.miniView?.rows() ?? [];
    return entering;
  }

  private readTermMark(): Mark | null {
    const element = this.termElement();
    if (!element) return null;
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 ? markOf(element) : null;
  }

  /** Запускает то, чего в новом режиме ещё нет: разбор или поля карточки. */
  private applyMode(): void {
    if (this.mode === 'mini') {
      // Разбор в компактном режиме не нужен — обрываем, чтобы не жечь токены впустую.
      if (this.streaming && this.turns.length === 0) {
        this.stopStream();
        this.analysisRequested = false;
      }
      if (!this.cardRequested) this.requestMiniCard();
      else if (this.card) this.setMiniCard(this.card);
      return;
    }

    if (!this.analysisRequested && this.params) {
      this.showLoading();
      this.startAnalysis(this.params.request);
    }
  }

  /** Окно, переставленное руками, после смены формы может не поместиться в кадр. */
  private clampIntoView(): void {
    const panel = this.panel;
    if (!panel) return;
    const rect = panel.getBoundingClientRect();
    this.glideTo(
      Math.round(clamp(rect.left, 8, window.innerWidth - rect.width - 8)),
      Math.round(clamp(rect.top, 8, window.innerHeight - rect.height - 8)),
    );
  }

  private glide: Animation | null = null;

  /**
   * Переезд окна на новое место — плавно, а не скачком.
   *
   * Координаты ставятся сразу (по ним считается всё остальное), а глазу показывается
   * перелёт: окно сдвигается трансформом из того места, где его сейчас видно, и за
   * ~0,2 с доезжает до нового. Если позицию пересчитали посреди перелёта, новый стартует
   * из текущей видимой точки — без рывка назад. Пока идёт морфинг или появление окна,
   * у них своя анимация трансформа: тогда просто ставим координаты.
   */
  private glideTo(left: number, top: number): void {
    const panel = this.panel;
    if (!panel) return;
    const hadPosition = panel.style.left !== '' && panel.style.top !== '';
    const visible = panel.getBoundingClientRect();
    const others = panel.getAnimations().filter((animation) => animation !== this.glide);
    this.glide?.cancel();
    this.glide = null;

    const fromLeft = hadPosition ? visible.left : left;
    const fromTop = hadPosition ? visible.top : top;
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;

    const dx = fromLeft - left;
    const dy = fromTop - top;
    if (!hadPosition || others.length > 0 || (Math.abs(dx) < 2 && Math.abs(dy) < 2)) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    this.glide = panel.animate(
      [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'translate(0, 0)' }],
      { duration: 220, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
    this.glide.onfinish = () => {
      this.glide = null;
    };
  }

  /* --------------------------- позиционирование ------------------------ */

  private stripOf(range: Range | null | undefined): DOMRect | null {
    const node = range?.commonAncestorContainer;
    const element = node?.nodeType === Node.ELEMENT_NODE ? (node as Element) : node?.parentElement;
    const strip = element?.closest('.tsumugi-ocr');
    const rect = strip?.getBoundingClientRect();
    return rect && rect.height > 0 ? rect : null;
  }

  private virtualAnchor(): VirtualElement {
    return {
      getBoundingClientRect: () => {
        const live = this.params?.range?.getBoundingClientRect();
        if (live && (live.width > 0 || live.height > 0)) {
          // Слово из полосы распознанных субтитров: окно встаёт над или под всей
          // полосой, а не над словом — иначе закрывало бы соседние строки.
          const strip = this.stripOf(this.params?.range);
          const anchor = strip ? new DOMRect(live.left, strip.top, live.width, strip.height) : live;
          this.anchorRect = anchor;
          return anchor;
        }
        if (this.anchorRect) return this.anchorRect;

        const { x, y } = this.params?.point ?? { x: 0, y: 0 };
        return new DOMRect(x, y, 0, 0);
      },
      contextElement: document.body,
    };
  }

  /**
   * Якорь для бокового размещения: по горизонтали — колонка текста, по вертикали —
   * само выделение. Тогда окно встаёт на поле страницы, но на высоте разбираемого
   * слова, а не у верхнего края абзаца.
   */
  private sideAnchor(block: DOMRect): VirtualElement {
    return {
      getBoundingClientRect: () => {
        const selection = this.virtualAnchor().getBoundingClientRect();
        return new DOMRect(block.left, selection.top, block.width, selection.height);
      },
      contextElement: document.body,
    };
  }

  /**
   * Есть ли на поле страницы место под окно.
   *
   * Окно над выделением или под ним неизбежно ложится на соседние строки, и на
   * странице со сплошным текстом читать становится нечем. Если сбоку от колонки
   * текста помещается всё окно целиком — ставим туда: видно и разбор, и текст.
   *
   * Ширину берём предельную, а не текущую: в момент открытия окно пустое и узкое,
   * а к концу разбора дорастает до предела — и залезло бы на текст.
   */
  private sideRoom(): { side: 'right' | 'left'; block: DOMRect } | null {
    const range = this.params?.range;
    if (!range) return null;

    const block = textBlockRect(range);
    if (!block) return null;

    const width = Math.min(this.userSize?.width ?? CSS_MAX_WIDTH, MAX_WIDTH);
    if (window.innerWidth - block.right >= width + SIDE_GAP) return { side: 'right', block };
    if (block.left >= width + SIDE_GAP) return { side: 'left', block };
    return null;
  }

  /** После перетаскивания/растягивания окно больше не бегает за выделением. */
  private detachAutoUpdate(): void {
    this.stopAutoUpdate?.();
    this.stopAutoUpdate = null;
    this.userPlaced = true;
  }

  /**
   * Общий механизм перетаскивания и растягивания.
   *
   * Слушать pointerup на window нельзя: хост глушит это событие в фазе всплытия,
   * чтобы страница не реагировала на клики по тултипу, — и «отпускание» до window
   * не доходило, окно залипало за курсором. Поэтому берём указатель в захват
   * (setPointerCapture) и слушаем на самом элементе: там события приходят раньше,
   * чем срабатывает глушилка на хосте, и продолжают приходить даже за пределами окна.
   */
  private startPointerDrag(
    event: PointerEvent,
    onMove: (moveEvent: PointerEvent) => void,
    onEnd?: () => void,
  ): void {
    const source = event.currentTarget as HTMLElement | null;
    if (!source) return;

    event.preventDefault();
    try {
      source.setPointerCapture(event.pointerId);
    } catch {
      /* захват недоступен — обойдёмся обычными слушателями на элементе */
    }

    let finished = false;
    const move = (moveEvent: PointerEvent): void => {
      if (moveEvent.pointerId !== event.pointerId) return;
      onMove(moveEvent);
    };
    const stop = (endEvent?: PointerEvent): void => {
      if (endEvent && endEvent.pointerId !== event.pointerId) return;
      if (finished) return;
      finished = true;

      source.removeEventListener('pointermove', move as EventListener);
      source.removeEventListener('pointerup', stop as EventListener);
      source.removeEventListener('pointercancel', stop as EventListener);
      source.removeEventListener('lostpointercapture', stop as EventListener);
      try {
        source.releasePointerCapture(event.pointerId);
      } catch {
        /* уже отпущен */
      }
      onEnd?.();
    };

    source.addEventListener('pointermove', move as EventListener);
    source.addEventListener('pointerup', stop as EventListener);
    source.addEventListener('pointercancel', stop as EventListener);
    source.addEventListener('lostpointercapture', stop as EventListener);
  }

  private onHeaderPointerDown = (event: PointerEvent): void => {
    const target = event.target as HTMLElement | null;
    if (event.button !== 0 || target?.closest('button') || this.docked) return;

    const panel = this.panel;
    if (!panel) return;

    // Если окно ещё доезжает на новое место, хватаем его там, где его сейчас видно.
    const rect = panel.getBoundingClientRect();
    if (this.glide) {
      this.glide.cancel();
      this.glide = null;
      panel.style.left = `${Math.round(rect.left)}px`;
      panel.style.top = `${Math.round(rect.top)}px`;
    }
    const shiftX = event.clientX - rect.left;
    const shiftY = event.clientY - rect.top;

    this.detachAutoUpdate();
    panel.classList.add('jpm-dragging');

    this.startPointerDrag(
      event,
      (moveEvent) => {
        panel.style.left = `${Math.round(clamp(moveEvent.clientX - shiftX, 4, window.innerWidth - rect.width - 4))}px`;
        panel.style.top = `${Math.round(clamp(moveEvent.clientY - shiftY, 4, window.innerHeight - rect.height - 4))}px`;
      },
      () => panel.classList.remove('jpm-dragging'),
    );
  };

  /** Где было окно до раскрытия на всю высоту — чтобы вернуть его туда же. */
  private beforeTall: { top: number; height: number; maxHeight: string; inlineHeight: string } | null = null;

  /**
   * Двойной щелчок по шапке раскрывает окно на всю высоту экрана и обратно.
   *
   * Нужно, когда выделение стоит высоко (субтитры сверху кадра, строка в начале
   * страницы) и для окна остаётся узкая полоска. Раскрытие временное: запомненный
   * размер окна не меняется, следующий разбор откроется как обычно.
   */
  private onHeaderDoubleClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    const panel = this.panel;
    if (!panel || target?.closest('button') || this.docked) return;
    event.preventDefault();
    window.getSelection()?.removeAllRanges();

    this.glide?.cancel();
    this.glide = null;
    const from = panel.getBoundingClientRect();
    this.detachAutoUpdate();

    let top: number;
    let height: number;
    if (this.beforeTall) {
      const saved = this.beforeTall;
      this.beforeTall = null;
      top = clamp(saved.top, 8, window.innerHeight - saved.height - 8);
      height = saved.height;
      panel.style.height = saved.inlineHeight;
      panel.style.maxHeight = saved.maxHeight;
      panel.classList.remove('jpm-tall');
    } else {
      this.beforeTall = {
        top: from.top,
        height: from.height,
        maxHeight: panel.style.maxHeight,
        inlineHeight: panel.style.height,
      };
      top = 8;
      height = window.innerHeight - 16;
      panel.style.height = `${height}px`;
      panel.style.maxHeight = 'none';
      panel.classList.add('jpm-tall');
    }
    panel.style.left = `${Math.round(from.left)}px`;
    panel.style.top = `${Math.round(top)}px`;

    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Плавно, как и переезд: та же длительность и кривая.
    panel.animate(
      [
        { top: `${from.top}px`, height: `${from.height}px` },
        { top: `${top}px`, height: `${panel.getBoundingClientRect().height || height}px` },
      ],
      { duration: 240, easing: 'cubic-bezier(.2,.8,.2,1)' },
    );
  };

  private onResizePointerDown = (event: PointerEvent): void => {
    const panel = this.panel;
    if (event.button !== 0 || !panel) return;
    if (this.docked) return;

    const rect = panel.getBoundingClientRect();
    const startX = event.clientX;
    const startY = event.clientY;

    this.detachAutoUpdate();
    panel.style.maxWidth = 'none';
    panel.style.maxHeight = 'none';

    this.startPointerDrag(
      event,
      (moveEvent) => {
        const widthRoom = Math.min(MAX_WIDTH, window.innerWidth - rect.left - 8);
        const width = clamp(rect.width + moveEvent.clientX - startX, MIN_WIDTH, widthRoom);
        const height = clamp(rect.height + moveEvent.clientY - startY, MIN_HEIGHT, window.innerHeight - rect.top - 8);
        panel.style.width = `${Math.round(width)}px`;
        panel.style.height = `${Math.round(height)}px`;
      },
      () => {
        this.userSize = { width: panel.offsetWidth, height: panel.offsetHeight };
        savePanelSize(this.userSize);
        // Окно стало шире или уже — в строку теперь влезает другое число знаков.
        this.analysis?.refit();
        this.miniView?.refit();
      },
    );
  };

  private position(): void {
    const panel = this.panel;
    if (!panel) return;
    if (this.docked) {
      panel.classList.add('jpm-docked');
      return;
    }

    const hasUserSize = this.userSize !== null;

    // Сторону выбираем один раз при открытии. Пересчитывать её на каждое обновление
    // нельзя: окно растёт по мере разбора и прыгало бы с поля на текст и обратно.
    const room = this.sideRoom();
    const anchor = room ? this.sideAnchor(room.block) : this.virtualAnchor();
    const placement: Placement = room ? (room.side === 'right' ? 'right-start' : 'left-start') : 'bottom-start';
    const fallbacks: Placement[] = room
      ? ['left-start', 'right-start', 'bottom-start', 'top-start']
      : ['top-start', 'bottom-end', 'top-end'];

    const update = (): Promise<void> => {
      // Во время морфинга геометрию держит анимация: пересчёт по промежуточному
      // размеру оставил бы окно сдвинутым, когда анимация закончится.
      if (this.userPlaced || this.positionLocked) return Promise.resolve();
      return computePosition(anchor, panel, {
        strategy: 'fixed',
        placement,
        middleware: [
          offset(room ? SIDE_GAP : 10),
          flip({ padding: 12, fallbackPlacements: fallbacks }),
          shift({ padding: 12 }),
          size({
            padding: 12,
            apply({ availableHeight, elements }) {
              // Высоту окна ограничиваем всегда, в том числе запомненную: сохранена она
              // для большого окна, а открыться тултип может в маленьком кадре плеера.
              // Без этого потолка панель не помещалась в кадр и уезжала за его край.
              const wanted = hasUserSize ? Number.POSITIVE_INFINITY : 560;
              elements.floating.style.maxHeight = `${Math.max(MIN_HEIGHT, Math.min(availableHeight, wanted))}px`;
            },
          }),
        ],
      }).then(({ x, y }) => {
        if (this.userPlaced) return;
        // Последняя страховка от ухода за край. flip переносит панель выше выделения,
        // а shift по умолчанию правит только горизонталь — и когда места сверху не
        // хватало, шапка оказывалась над верхом кадра: окно уже нельзя было ни
        // прочитать, ни перетащить. Если панель выше кадра, прижимаем её к верху —
        // шапка с кнопками и уголок перетаскивания обязаны остаться доступными.
        const rect = panel.getBoundingClientRect();
        this.glideTo(
          Math.round(clamp(x, 8, window.innerWidth - rect.width - 8)),
          Math.round(clamp(y, 8, window.innerHeight - rect.height - 8)),
        );
      });
    };

    this.updatePosition = update;
    this.stopAutoUpdate = autoUpdate(anchor, panel, () => void update());
  }

  /**
   * Пересчёт позиции после того, как содержимое выросло.
   *
   * autoUpdate следит за окном и за якорем, но прибавление карточек к уже открытому
   * окну до него не доходит: панель разрасталась вниз и вправо и вылезала за край —
   * особенно заметно внутри кадра плеера, где окно маленькое и всё лишнее обрезается.
   */
  private reposition(): Promise<void> {
    return this.updatePosition?.() ?? Promise.resolve();
  }

  /* ------------------------------ события ------------------------------ */

  private attachGlobalListeners(): void {
    const add = <K extends keyof DocumentEventMap>(
      target: EventTarget,
      type: K | string,
      handler: EventListener,
      options?: AddEventListenerOptions,
    ): void => {
      target.addEventListener(type, handler, options);
      this.disposers.push(() => target.removeEventListener(type, handler, options));
    };

    add(window, 'keydown', this.onKeyDown as EventListener, { capture: true });
    add(window, 'pointerdown', this.onOutsidePointerDown, { capture: true });
    add(document, 'fullscreenchange', this.onFullscreenChange);
  }

  private stopEvent = (event: Event): void => {
    event.stopPropagation();
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || !this.isOpen) return;
    event.preventDefault();
    event.stopPropagation();
    this.dismiss();
  };

  /** Закрыть по воле пользователя: в боковой панели вместо окна встаёт стартовый экран. */
  private dismiss(): void {
    this.close();
    this.embed?.onClose();
  }

  private onOutsidePointerDown = (event: Event): void => {
    if (!this.isOpen || this.contains(event) || this.docked) return;
    this.close();
  };

  private onFullscreenChange = (): void => {
    if (!this.host) return;
    this.parentFor().append(this.host);
  };

  private onPanelClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;

    const chip = target?.closest<HTMLButtonElement>('[data-ask]');
    if (chip) {
      this.ask(chip.dataset['ask'] ?? '', chip.textContent ?? undefined);
      return;
    }

    const button = target?.closest<HTMLButtonElement>('[data-action]');
    if (!button) return;

    switch (button.dataset['action']) {
      case 'close':
        this.dismiss();
        break;
      case 'retry':
        this.retry();
        break;
      case 'models':
        this.toggleModelMenu();
        break;
      case 'dock': {
        const move = this.params?.toSidePanel;
        if (move) void move().then((ok) => ok && this.close());
        break;
      }
      case 'copy':
        void this.copy();
        break;
      case 'send':
        if (this.streaming) this.abort();
        else this.ask(this.inputEl?.value ?? '');
        break;
      case 'anki':
        this.toggleAnki();
        break;
      case 'history':
        this.toggleHistory();
        break;
      case 'mode':
        void this.switchMode(this.mode === 'mini' ? 'full' : 'mini');
        break;
      case 'mini-browse':
        if (this.existing) void sendAnki({ type: 'anki:browse', noteId: this.existing.noteId });
        break;
      case 'mini-force':
        // Слово в колоде есть, но разбор всё-таки нужен — например, тут другое значение.
        this.miniView?.reset(collapseWhitespace(this.params?.request.selection ?? ''));
        this.requestCard();
        break;
    }
  };

  /* ---------------------------- смена вида ----------------------------- */

  /** Основное содержимое текущего режима: полный разбор или компактная карточка. */
  private mainView(): HTMLElement[] {
    if (this.mode === 'mini') return this.miniView ? [this.miniView.element] : [];
    return [this.sentenceEl, this.bodyEl].filter((el): el is HTMLDivElement => el !== null);
  }

  /** Что сейчас занимает место между шапкой и подвалом. */
  private currentView(): HTMLElement[] {
    if (this.ankiPanel) return [this.ankiPanel.element];
    if (this.historyPanel) return [this.historyPanel.element];
    return this.mainView();
  }

  /**
   * Переключение между разбором и панелями с анимацией: старый вид уезжает,
   * новый въезжает с противоположной стороны. Пока переход идёт, повторные
   * нажатия игнорируются — иначе виды наложились бы друг на друга.
   */
  private swapView(forward: boolean, apply: () => void): void {
    this.animateSwap(this.currentView(), forward, apply, () => this.currentView());
  }

  /**
   * @param leaving  что уезжает
   * @param forward  вперёд (влево) или назад (вправо)
   * @param apply    подмена содержимого — выполняется, когда старое уже скрылось
   * @param entering что показать после подмены
   */
  private animateSwap(
    leaving: HTMLElement[],
    forward: boolean,
    apply: () => void,
    entering: () => HTMLElement[],
  ): void {
    const outClass = forward ? 'jpm-view-out-left' : 'jpm-view-out-right';
    const inClass = forward ? 'jpm-view-in-right' : 'jpm-view-in-left';
    for (const element of leaving) element.classList.add(outClass);

    const panel = this.panel;
    const from = panel ? boxOf(panel) : null;

    this.viewTimer = window.setTimeout(() => {
      void (async () => {
        this.viewTimer = 0;
        for (const element of leaving) element.classList.remove(outClass);
        apply();

        for (const element of entering()) {
          element.classList.add(inClass);
          element.addEventListener('animationend', () => element.classList.remove(inClass), { once: true });
        }

        // У панели Anki и истории своя высота — окно надо переставить под неё.
        // Разница бывает в сотни пикселей (особенно из компактного вида), поэтому
        // коробка доезжает до нового размера, а не перескакивает.
        await this.reposition();
        if (!panel || !from || reducedMotion()) return;

        this.beginMorph();
        try {
          this.positionLocked = true;
          await settled(morphBox(panel, from), TIMING.box + 120);
        } finally {
          this.endMorph();
          void this.reposition();
        }
      })();
    }, 150);
  }

  /* ------------------------------- история ----------------------------- */

  private toggleHistory(): void {
    if (this.viewTimer || this.morphing) return;

    if (this.historyPanel) {
      this.swapView(false, () => {
        this.historyPanel?.element.remove();
        this.historyPanel = null;
        this.historyBtn?.classList.remove('jpm-btn-active');
        this.showMainView();
        this.setSubPanel(false);
      });
      return;
    }
    if (!this.panel) return;

    const wasAnki = this.ankiPanel !== null;
    this.swapView(true, () => {
      if (wasAnki) {
        this.dropAnki();
        this.setAnkiButton(false);
      }
      this.historyPanel = new HistoryPanel();
      this.hideMainView();
      this.panel?.querySelector('.jpm-footer')?.before(this.historyPanel.element);
      this.historyBtn?.classList.add('jpm-btn-active');
      this.setSubPanel(true);
    });
  }

  private hideMainView(): void {
    for (const element of this.mainView()) element.setAttribute('hidden', '');
  }

  private showMainView(): void {
    for (const element of this.mainView()) element.removeAttribute('hidden');
  }

  /** Из панели Anki или истории режим не переключается: сначала нужно вернуться к разбору. */
  private setSubPanel(open: boolean): void {
    if (this.modeBtn) this.modeBtn.disabled = open;
    // Панели Anki и истории нужна обычная ширина: в компактных 360px таблица полей
    // пряталась под чипами слов, и её не было видно без прокрутки.
    if (this.panel) this.panel.dataset['sub'] = open ? 'open' : '';
  }

  /* -------------------------------- Anki ------------------------------- */

  /**
   * Состояние кнопки Anki.
   *
   * Раньше кнопка просто не появлялась, пока AnkiConnect не ответит, и выглядело это
   * так, будто майнинга в расширении нет вовсе. Теперь она видна всегда, но серая,
   * пока Anki не отвечает, и подпись объясняет, чего не хватает.
   */
  private async probeAnki(): Promise<void> {
    const button = this.ankiBtn;
    if (!button) return;

    button.disabled = true;
    button.title = 'Проверяем связь с Anki…';

    let ok = false;
    try {
      const response = (await chrome.runtime.sendMessage({ type: 'anki:status' })) as AnkiResponse | undefined;
      ok = response?.ok === true;
    } catch {
      /* Anki не запущен или расширение перезагружено — кнопка останется серой */
    }

    button.disabled = !ok;
    button.title = ok
      ? 'Собрать карточку для Anki'
      : 'Anki не отвечает: запустите Anki с дополнением AnkiConnect';
  }

  private setAnkiButton(open: boolean): void {
    const label = this.ankiBtn?.querySelector('[data-role="anki-label"]');
    if (label) label.textContent = open ? 'К разбору' : 'Сделать карточку';
    this.ankiBtn?.classList.toggle('jpm-primary-ghost', open);
    const icon = this.ankiBtn?.querySelector('svg');
    if (icon) icon.outerHTML = open ? ICONS.back : ICONS.plus;
  }

  /** Единицы разбора в том виде, в каком их ждёт панель Anki. */
  private units(): CardToken[] {
    return (this.lastAnalysis?.words ?? []).map((word) => ({
      surface: word.surface,
      meaning: word.meaning,
    }));
  }

  private toggleAnki(): void {
    if (this.viewTimer || this.morphing) return;

    if (this.ankiPanel) {
      this.swapView(false, () => {
        this.dropAnki();
        this.showMainView();
        this.setAnkiButton(false);
        this.setSubPanel(false);
      });
      return;
    }
    if (!this.params || !this.panel) return;

    const settings = this.params.settings;
    const wasHistory = this.historyPanel !== null;

    this.swapView(true, () => {
      if (wasHistory) {
        this.historyPanel?.element.remove();
        this.historyPanel = null;
        this.historyBtn?.classList.remove('jpm-btn-active');
      }

      const panel = new AnkiPanel(
        settings,
        { requestCard: (selection, noCache, piece) => this.requestCard(selection, noCache, piece) },
        // Чипы берём из показанного разбора: что видно на экране, то и можно замайнить.
        // Пока разбор печатается, список неполный — панель дополнит его по готовности.
        this.streaming ? [] : this.units(),
        collapseWhitespace(this.params?.request.selection ?? ''),
        this.params?.page ?? localPage(this.params?.timing ?? null),
        this.params?.request.context ?? '',
      );
      this.ankiPanel = panel;

      this.hideMainView();
      this.panel?.querySelector('.jpm-footer')?.before(panel.element);
      this.setAnkiButton(true);
      this.setSubPanel(true);

      // В компактном режиме поля уже получены — повторный запрос был бы тратой впустую.
      // Ровно ради этого мини-вид и ходит за теми же данными, что нужны карточке.
      if (this.existing) panel.markExisting(this.existing);
      if (this.card) panel.setCard(this.card);
      else this.requestCard();
    });
  }

  /** Убирает панель Anki и обрывает её запрос, не трогая остальные виды. */
  private dropAnki(): void {
    this.cardPort?.disconnect();
    this.cardPort = null;
    this.ankiPanel?.dispose();
    this.ankiPanel?.element.remove();
    this.ankiPanel = null;
  }

  /**
   * Отдельный порт: генерация полей не должна обрывать текущий разбор.
   * selection позволяет собрать карточку не на выделенный фрагмент, а на другое
   * слово того же предложения — по клику в списке разобранных единиц.
   */
  /**
   * Компактный режим: сначала спрашиваем Anki, есть ли это слово в колоде.
   *
   * В компактном режиме карточка и есть весь запрос к модели, и если слово уже
   * выучено или ждёт повторения, тратить его незачем: значение и чтение берутся
   * прямо из вашей заметки. Anki не запущен или слова нет — идём к модели как обычно.
   */
  private requestMiniCard(): void {
    const params = this.params;
    if (!params) return;
    if (this.lookupDone || !params.settings.anki.enabled) {
      this.requestCard();
      return;
    }

    this.lookupDone = true;
    this.cardRequested = true;
    if (this.statusEl) this.statusEl.textContent = 'Проверяю колоду Anki…';

    void lookupInAnki(collapseWhitespace(params.request.selection)).then((note) => {
      if (this.params !== params) return;
      if (!note) {
        this.requestCard();
        return;
      }
      this.existing = note;
      if (this.statusEl) this.statusEl.textContent = 'Уже в Anki · запрос к модели не потрачен';
      void this.morphAfter(() => this.miniView?.setExisting(note));
    });
  }

  private requestCard(selection?: string, noCache = false, piece?: string): void {
    if (!this.params) return;
    this.cardPort?.disconnect();

    // Карточка для другого слова предложения — своя; общий ответ по выделенному
    // фрагменту она не замещает, иначе компактный вид показывал бы не то слово.
    const own = !selection && !piece;
    if (own) this.cardRequested = true;
    if (own && this.mode === 'mini' && this.statusEl) this.statusEl.textContent = 'Перевод…';

    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: PORT_NAME });
    } catch {
      const dead = 'Расширение перезагружено — обновите страницу.';
      this.ankiPanel?.setError(dead);
      if (own) {
        this.cardRequested = false;
        this.miniView?.setError(dead);
      }
      return;
    }
    this.cardPort = port;

    port.onMessage.addListener((raw) => {
      const message = raw as ServerMessage;
      if (message.type === 'meta') {
        // В полном виде подвал занят сведениями о разборе — туда эту строку не пускаем.
        if (own && this.mode === 'mini' && this.statusEl) {
          const suffix = message.cached ? ' · из кэша' : '';
          const usage = message.usage ? ` · ${message.usage}` : '';
          this.statusEl.textContent = `${PROVIDERS[message.provider].label} · ${message.model}${suffix}${usage}`;
        }
      } else if (message.type === 'card') {
        this.ankiPanel?.setCard(message.fields);
        if (own) this.setMiniCard(message.fields);
      } else if (message.type === 'error') {
        const text = message.hint ? `${message.message} ${message.hint}` : message.message;
        this.ankiPanel?.setError(text);
        if (own) {
          this.cardRequested = false;
          this.miniView?.setError(message.message);
          if (this.mode === 'mini' && this.statusEl) this.statusEl.textContent = 'Ошибка';
        }
      }
    });

    const base = { ...this.params.request, ...(selection ? { selection } : {}), ...(piece ? { piece } : {}) };
    port.postMessage({ type: 'card', request: noCache ? { ...base, noCache: true } : base });
  }

  /** Готовые поля: их ждут и компактный вид, и панель Anki — запрос на двоих один. */
  private setMiniCard(card: CardFields): void {
    this.card = card;

    // Не в компактном виде карточка просто лежит наготове: откроют Anki — пригодится.
    if (this.mode !== 'mini') {
      this.miniView?.setCard(card);
      return;
    }

    // Идёт смена режима — её анимация и доведёт окно до нужного размера.
    if (this.morphing) {
      this.miniView?.setCard(card);
      return;
    }

    void this.morphAfter(() => {
      this.miniView?.setCard(card);
      // Строки набегают одна за другой: видно, как карточка собирается, а не возникает.
      if (!reducedMotion()) stagger(this.miniView?.rows() ?? [], TIMING.stagger, TIMING.in);
    });
  }

  /**
   * Меняет содержимое и доводит коробку до нового размера анимацией.
   *
   * Нужно там, где окно растёт само по себе — например, когда поля карточки пришли
   * уже после того, как окно встало на место. Без этого карточка «выстреливала» в
   * полную высоту одним кадром.
   */
  private async morphAfter(change: () => void): Promise<void> {
    const panel = this.panel;
    if (!panel || reducedMotion()) {
      change();
      await this.reposition();
      return;
    }

    const from = boxOf(panel);
    // Тот же замок, что и у смены режима: иначе переключение, случившееся посреди
    // этой анимации, считало бы позицию по недоехавшей коробке.
    this.beginMorph();
    try {
      change();
      if (this.userPlaced) this.clampIntoView();
      else await this.reposition();
      if (this.panel !== panel) return;

      this.positionLocked = true;
      await settled(morphBox(panel, from), TIMING.box + 120);
    } finally {
      this.endMorph();
    }
  }

  /* ------------------------------- диалог ------------------------------ */

  /**
   * Пока пишут вопрос, страница не должна ловить одиночные клавиши.
   *
   * Плееры вроде YouTube вешают горячие клавиши на document в фазе перехвата и решают,
   * реагировать ли, по document.activeElement. Из-за Shadow DOM activeElement снаружи
   * ретаргетится на хост — обычный div, — и пробел уходит в «пауза/плей».
   * Остановить событие раньше плеера нельзя: перехват на window обрубил бы ввод и нам.
   * Зато хост можно на время сделать редактируемым — тогда проверка isContentEditable
   * у страницы срабатывает и клавиша остаётся нам. Содержимое Shadow DOM при этом
   * редактируемым не становится: у хоста нет собственных детей в light DOM.
   */
  private onComposerFocus = (): void => {
    this.host?.setAttribute('contenteditable', 'true');
    this.host?.setAttribute('spellcheck', 'false');
  };

  private onComposerBlur = (): void => {
    this.host?.removeAttribute('contenteditable');
    this.host?.removeAttribute('spellcheck');
  };

  private onInputKeyDown = (event: KeyboardEvent): void => {
    // Enter отправляет, Shift+Enter — перенос строки.
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    this.ask(this.inputEl?.value ?? '');
  };

  private autoGrowInput = (): void => {
    const input = this.inputEl;
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 92)}px`;
  };

  /**
   * Заготовки вопросов — по самому разбору, а не общие на все случаи. Пока разбор
   * печатается, стоят общие; когда он готов, заготовки собираются заново:
   * «Зачем здесь って?» про служебное слово, «Кандзи в 音楽観» про сложное слово.
   * Подпись короткая, а в модель уходит полный вопрос — лёгкой модели так понятнее.
   */
  private renderChips(): void {
    const chips = this.chipsEl;
    if (!chips) return;
    chips.replaceChildren(
      ...this.quickAsks().map((item) => {
        const chip = document.createElement('button');
        chip.className = 'jpm-chip';
        chip.dataset['ask'] = item.ask;
        const [before, jp, after] = item.label;
        chip.append(before);
        if (jp) {
          const mark = document.createElement('span');
          mark.className = 'jpm-chip-jp';
          mark.textContent = jp;
          chip.append(mark, after ?? '');
        }
        return chip;
      }),
    );
  }

  private quickAsks(): Array<{ label: [string, string?, string?]; ask: string }> {
    const selection = collapseWhitespace(this.params?.request.selection ?? '');
    const target = truncate(selection, 14);
    const words = this.lastAnalysis?.words ?? [];
    const out: Array<{ label: [string, string?, string?]; ask: string }> = [];

    // Служебное слово или конструкция — самое непонятное в фразе обычно именно оно.
    const grammar = words.find((word) => /част|грамм|конструк|вспомог|связк|оконч|суффикс/i.test(word.kind) && word.surface !== selection);
    if (grammar) {
      out.push({
        label: ['Зачем здесь ', truncate(grammar.surface, 10), '?'],
        ask: `Зачем здесь 「${grammar.surface}」? Что оно добавляет и как звучала бы фраза без него или с близкой заменой?`,
      });
    }
    if (target) {
      out.push({
        label: ['Примеры с ', target],
        ask: `Дай 3 коротких естественных примера с 「${selection}」 в том же значении, с переводом.`,
      });
    }
    // Слово из нескольких кандзи: как знаки складываются в смысл — так оно запоминается.
    const compound = words.find((word) => (word.surface.match(/[一-龯々]/g)?.length ?? 0) >= 2);
    if (compound) {
      out.push({
        label: ['Кандзи в ', truncate(compound.surface, 8)],
        ask: `Разбери кандзи в 「${compound.surface}」: значение каждого знака и как вместе они дают смысл слова. Коротко.`,
      });
    }
    if (out.length < 4) {
      out.push({
        label: ['Как сказать иначе'],
        ask: 'Как ещё можно сказать эту фразу: вежливее, проще или разговорнее? Покажи 2–3 варианта и разницу в оттенке.',
      });
    }
    return out.slice(0, 4);
  }

  /** Задать уточняющий вопрос по текущему фрагменту. */
  private ask(question: string, label?: string): void {
    const text = question.trim();
    if (!text || this.streaming || !this.params) return;

    this.turns.push({ role: 'user', content: text });

    if (this.inputEl) {
      this.inputEl.value = '';
      this.autoGrowInput();
    }
    this.chipsEl?.setAttribute('hidden', '');

    const asked = document.createElement('div');
    asked.className = 'jpm-ask';
    // В ленте — короткая подпись заготовки, а не полный текст, ушедший в модель.
    asked.textContent = label?.trim() || text;
    this.threadEl?.append(asked);

    this.raw = '';
    this.prepareOutput();
    this.scrollToEnd();
    this.startStream({ ...this.params.request, turns: [...this.turns] });
  }

  private abort(): void {
    if (!this.port) return;
    try {
      this.port.postMessage({ type: 'abort' });
    } catch {
      /* порт уже закрыт */
    }
    this.streaming = false;
    this.finishAnswer();
  }

  /** Фиксирует допечатанный ответ в истории и возвращает интерфейс в покой. */
  private finishAnswer(): void {
    this.flushRender();
    this.output?.classList.remove('jpm-caret');
    if (this.raw.trim()) this.turns.push({ role: 'assistant', content: this.raw });
    this.setBusy(false);
  }

  private setBusy(busy: boolean): void {
    if (this.sendBtn) {
      this.sendBtn.innerHTML = busy ? ICONS.stop : ICONS.send;
      this.sendBtn.title = busy ? 'Остановить' : 'Отправить (Enter)';
      this.sendBtn.classList.toggle('jpm-send-stop', busy);
    }
    if (this.inputEl) this.inputEl.disabled = busy;
    // Заготовки предлагаем только один раз — после первого разбора.
    if (!busy && this.turns.length === 1 && this.chipsEl) this.chipsEl.removeAttribute('hidden');
  }

  private scrollToEnd(): void {
    if (this.bodyEl) this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
  }

  private retry(): void {
    if (!this.params || this.streaming || this.morphing) return;

    // В компактном режиме повторять нечего, кроме полей карточки: разбора здесь нет.
    if (this.mode === 'mini') {
      this.card = null;
      this.cardRequested = false;
      this.miniView?.reset(collapseWhitespace(this.params.request.selection));
      // «Повторить» всегда идёт к модели — иначе кнопка возвращала бы тот же ответ из кэша.
      this.requestCard(undefined, true);
      return;
    }

    // Уточняющий вопрос перезапрашиваем без потери диалога, первый разбор — с нуля.
    // noCache: «Повторить» всегда идёт к модели, иначе кнопка возвращала бы тот же ответ.
    if (this.turns.length > 1 && this.turns[this.turns.length - 1]?.role === 'assistant') {
      this.turns.pop();
      this.raw = '';
      if (this.output) this.output.replaceChildren();
      this.startStream({ ...this.params.request, turns: [...this.turns], noCache: true });
      return;
    }

    this.turns = [];
    this.raw = '';
    this.threadEl?.replaceChildren();
    this.showLoading();
    this.startAnalysis({ ...this.params.request, noCache: true });
  }

  /**
   * Меню моделей над подвалом: щелчок по названию модели внизу. Выбор сохраняется
   * в настройки (как на странице настроек) и сразу повторяет разбор новой моделью.
   */
  private toggleModelMenu(): void {
    if (this.modelMenu) {
      this.closeModelMenu();
      return;
    }
    const panel = this.panel;
    const settings = this.params?.settings;
    if (!panel || !settings) return;
    const provider = settings.provider;
    const meta = PROVIDERS[provider];
    const current = settings.providers[provider].model;
    const models = [...new Set([current, ...meta.suggestedModels])];

    const menu = document.createElement('div');
    menu.className = 'jpm-model-menu';
    menu.setAttribute('role', 'menu');
    const head = document.createElement('div');
    head.className = 'jpm-model-head';
    head.textContent = meta.label;
    menu.append(head);
    for (const model of models) {
      const item = document.createElement('button');
      item.className = 'jpm-model-item';
      item.setAttribute('role', 'menuitemradio');
      item.setAttribute('aria-checked', String(model === current));
      item.textContent = model;
      item.addEventListener('click', () => this.pickModel(model));
      menu.append(item);
    }
    const more = document.createElement('button');
    more.className = 'jpm-model-item jpm-model-more';
    more.textContent = 'Другой провайдер или ключ — в настройках';
    more.addEventListener('click', () => {
      this.closeModelMenu();
      chrome.runtime.sendMessage({ type: 'jpm-open-options' }).catch(() => undefined);
    });
    menu.append(more);

    panel.querySelector('.jpm-footer')?.before(menu);
    this.modelMenu = menu;
    this.statusEl?.setAttribute('aria-expanded', 'true');
    // Щелчок мимо меню внутри окна закрывает его (щелчок вне окна и так закрывает окно).
    const away = (event: Event): void => {
      if (this.modelMenu && !event.composedPath().includes(this.modelMenu) && !event.composedPath().includes(this.statusEl!)) {
        this.closeModelMenu();
      }
    };
    panel.addEventListener('pointerdown', away, true);
    this.disposers.push(() => panel.removeEventListener('pointerdown', away, true));
  }

  private closeModelMenu(): void {
    this.modelMenu?.remove();
    this.modelMenu = null;
    this.statusEl?.setAttribute('aria-expanded', 'false');
  }

  private pickModel(model: string): void {
    this.closeModelMenu();
    const settings = this.params?.settings;
    if (!settings) return;
    settings.providers[settings.provider].model = model;
    void saveModel(settings.provider, model)
      .catch(() => undefined)
      .then(() => {
        if (this.streaming) this.stopStream();
        this.retry();
      });
  }

  /** Компактная карточка в буфер обмена: слово, чтение, значение — в том же порядке. */
  private miniText(): string {
    const fragment = collapseWhitespace(this.params?.request.selection ?? '');
    const card = this.card;
    if (!card) return fragment;

    const lines = [[card.surface || fragment, card.surfaceReading || card.reading].filter(Boolean).join(' · ')];
    if (card.meaning) lines.push(decode(card.meaning));
    if (card.term && card.term !== card.surface) lines.push(`словарная форма: ${decode(card.term)}`);
    if (card.conjugation) lines.push(`форма: ${decode(card.conjugation)}`);
    if (card.sentenceTranslation) lines.push('', decode(card.sentenceTranslation));
    return lines.join('\n').trim();
  }

  /** Копируется весь диалог, а не только последний ответ. */
  private transcript(): string {
    if (!this.params) return this.raw;
    if (this.mode === 'mini') return this.miniText();
    const parts: string[] = [`「${this.params.request.context || this.params.request.selection}」`, ''];

    this.turns.forEach((turn, index) => {
      if (turn.role === 'user') parts.push(`> ${turn.content}`, '');
      // Первая реплика модели — сам разбор, его переводим в читаемый вид.
      else parts.push(index === 0 ? analysisToText(parseAnalysis(turn.content, true)) : turn.content, '');
    });

    if (this.streaming && this.raw) {
      parts.push(this.turns.length === 0 ? analysisToText(parseAnalysis(this.raw, true)) : this.raw);
    }
    return parts.join('\n').trim();
  }

  private async copy(): Promise<void> {
    const text = this.transcript();
    if (!text || !this.copyBtn) return;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const helper = document.createElement('textarea');
      helper.value = text;
      helper.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
      document.body.append(helper);
      helper.select();
      document.execCommand('copy');
      helper.remove();
    }

    const button = this.copyBtn;
    button.innerHTML = ICONS.check;
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = window.setTimeout(() => {
      button.innerHTML = ICONS.copy;
    }, 1400);
  }

  /* ------------------------------ стриминг ----------------------------- */

  /** Первый запрос разбора. Флаг нужен, чтобы возврат к полному виду не ходил повторно. */
  private startAnalysis(request: ExplainRequest): void {
    this.analysisRequested = true;
    this.startStream(request);
  }

  /**
   * Обрывает разбор, не записывая недописанный ответ в диалог.
   *
   * Отличается от «Остановить» в блоке вопросов: там половина ответа всё-таки ответ,
   * а здесь мы уходим из режима и кусок разбора только мешал бы при возврате.
   */
  private stopStream(): void {
    if (!this.port) return;
    try {
      this.port.postMessage({ type: 'abort' });
    } catch {
      /* порт уже мёртв */
    }
    this.port.disconnect();
    this.port = null;
    this.streaming = false;
    this.raw = '';
    this.setBusy(false);
  }

  private startStream(request: ExplainRequest, attempt = 0): void {
    this.port?.disconnect();
    this.port = null;

    let port: chrome.runtime.Port;
    try {
      port = chrome.runtime.connect({ name: PORT_NAME });
    } catch {
      this.showError('Расширение было перезагружено.', 'Обновите страницу (F5), чтобы связь восстановилась.');
      return;
    }

    this.streaming = true;
    this.setBusy(true);
    this.port = port;

    port.onMessage.addListener((message) => this.onServerMessage(message as ServerMessage));
    port.onDisconnect.addListener(() => {
      if (this.port !== port) return;
      this.port = null;
      if (this.streaming) {
        this.streaming = false;
        // Обрыв до первого символа ответа — почти всегда фон расширения уснул или
        // перезапустился, пока ждал модель. Один тихий повтор: ответа ещё не было,
        // склеивать нечего и платить дважды не за что.
        if (attempt === 0 && !this.raw) {
          this.startStream(request, 1);
          return;
        }
        this.showError(
          'Соединение с фоновым процессом прервано.',
          'Обычно помогает повторный запрос; если нет — перезагрузите страницу.',
        );
      }
    });

    try {
      port.postMessage({ type: 'explain', request: { ...request, scope: 'sentence' } });
    } catch {
      this.streaming = false;
      this.showError('Не удалось отправить запрос.', 'Перезагрузите страницу и попробуйте снова.');
    }
  }

  private onServerMessage(message: ServerMessage): void {
    switch (message.type) {
      case 'meta':
        logEvent('разбор: модель', { model: message.model, cached: message.cached, fallback: message.fallback, reason: message.reason });
        if (this.statusEl) {
          const suffix = message.cached ? ' · из кэша' : message.fallback
              ? ` · запасная модель${message.reason ? ` (${message.reason})` : ''}`
              : '';
          this.statusEl.textContent = `${PROVIDERS[message.provider].label} · ${message.model}${suffix}`;
        }
        break;

      case 'delta':
        if (this.turns.length > 0 && !this.output) this.prepareOutput();
        this.raw += message.text;
        this.scheduleRender();
        break;

      case 'done':
        this.streaming = false;
        if (this.raw.trim()) {
          this.finishAnswer();
        } else {
          this.showError('Модель вернула пустой ответ.', 'Попробуйте повторить запрос или сменить модель.');
        }
        break;

      case 'error':
        this.streaming = false;
        this.setBusy(false);
        logEvent('разбор: ошибка', { message: message.message, hint: message.hint });
        this.showError(message.message, message.hint);
        break;
    }
  }

  /* ------------------------------ рендеринг ---------------------------- */

  private showLoading(): void {
    if (!this.analysisEl || !this.sentenceBodyEl || !this.alertEl) return;

    this.sentenceBodyEl.replaceChildren();
    this.analysisEl.replaceChildren();
    this.alertEl.innerHTML = '<div class="jpm-skeleton"><span></span><span></span><span></span></div>';
    this.output = null;

    // Предложение показываем сразу, не дожидаясь модели: оно уже есть на странице.
    const request = this.params?.request;
    const sentence = collapseWhitespace(request?.context ?? '') || collapseWhitespace(request?.selection ?? '');
    this.analysis = new AnalysisView(
      this.sentenceBodyEl,
      this.analysisEl,
      sentence,
      collapseWhitespace(request?.selection ?? ''),
    );

    if (this.statusEl) this.statusEl.textContent = 'Запрос…';
  }

  /** Новый блок ответа в ленте вопросов. */
  private prepareOutput(): void {
    if (!this.threadEl) return;

    const output = document.createElement('div');
    output.className = 'jpm-md jpm-answer jpm-caret';
    this.threadEl.append(output);
    this.output = output;
  }

  private scheduleRender(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.flushRender();
    });
  }

  private flushRender(): void {
    if (!this.bodyEl) return;

    if (this.turns.length === 0) {
      // Первый ответ — разбор по словам. Незавершённую последнюю строку пропускаем:
      // карточка появляется целиком и больше не перерисовывается.
      // Список при этом не прокручиваем: читать разбор начинают сверху.
      const analysis = parseAnalysis(this.raw, !this.streaming);
      this.lastAnalysis = analysis;
      this.analysis?.update(analysis);
      // Панель Anki могли открыть, пока разбор ещё печатался — доносим единицы.
      if (!this.streaming) {
        this.ankiPanel?.setUnits(this.units());
        this.renderChips();
      }
      if (hasContent(analysis)) this.alertEl?.replaceChildren();
      this.reposition();
      return;
    }

    // Ответ на вопрос дописывается внизу — за ним имеет смысл следовать.
    const atBottom = this.bodyEl.scrollHeight - this.bodyEl.scrollTop - this.bodyEl.clientHeight < 24;
    if (this.output) renderMarkdown(this.raw, this.output);
    if (atBottom) this.bodyEl.scrollTop = this.bodyEl.scrollHeight;
    this.reposition();
  }

  private showError(message: string, hint?: string): void {
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (!this.alertEl) return;

    // Ошибка на уточняющем вопросе не должна стирать уже полученный разбор.
    if (this.turns.length > 0) this.output?.remove();
    this.output = null;

    const error = document.createElement('div');
    error.className = 'jpm-error';
    error.textContent = message;

    const parts: HTMLElement[] = [error];
    if (hint) {
      const hintEl = document.createElement('div');
      hintEl.className = 'jpm-error-hint';
      hintEl.textContent = hint;
      parts.push(hintEl);
    }

    const settingsLink = document.createElement('button');
    settingsLink.className = 'jpm-error-link';
    settingsLink.textContent = 'Открыть настройки расширения';
    settingsLink.addEventListener('click', () => {
      try {
        chrome.runtime.sendMessage({ type: 'jpm-open-options' }).catch(() => undefined);
      } catch {
        /* контекст расширения недоступен */
      }
    });
    parts.push(settingsLink);

    this.alertEl.replaceChildren(...parts);
    this.scrollToEnd();

    if (this.statusEl) this.statusEl.textContent = 'Ошибка';
  }
}

function hasContent(analysis: Analysis): boolean {
  return Boolean(analysis.translation || analysis.words.length > 0 || analysis.prose);
}

/**
 * Прямоугольник колонки текста, из которой сделано выделение.
 *
 * Поднимаемся от выделения до первого предка, который по размеру похож на колонку,
 * а не на отдельное слово. Именно его края отделяют текст от полей страницы: окно,
 * поставленное за ними, ничего не закрывает.
 */
function textBlockRect(range: Range): DOMRect | null {
  const node = range.commonAncestorContainer;
  let element: Element | null =
    node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;

  for (let depth = 0; element && depth < 8; depth += 1) {
    const rect = element.getBoundingClientRect();
    if (rect.width >= 200 && rect.height >= 24) return rect;
    element = element.parentElement;
  }
  return null;
}

/** Разовый запрос к фону; молчит, если контекст расширения уже мёртв или Anki не ответил. */
async function sendAnki<T>(request: unknown): Promise<T | null> {
  if (!extensionAlive()) return null;
  try {
    const response = (await chrome.runtime.sendMessage(request)) as AnkiResponse<T> | undefined;
    return response?.ok ? response.data : null;
  } catch {
    return null;
  }
}

function lookupInAnki(surface: string): Promise<ExistingNote | null> {
  return sendAnki<ExistingNote | null>({ type: 'anki:lookup', surface }).then((note) => note ?? null);
}

function hostnameOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}
