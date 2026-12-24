import { watchErrors } from '../shared/debug';
import { collapseWhitespace, containsJapanese } from '../shared/japanese';
import { DEFAULT_SETTINGS, loadSettings, watchSettings } from '../shared/settings';
import type { Settings, TriggerMessage } from '../types';
import { animeActive, handleAnimeMessage, initAnimeSubs, onAnimeChange } from './captions/anime-subs';
import { cueTiming, isCaptionNode } from './captions/caption-history';
import { CaptionLines } from './captions/caption-lines';
import { arrowStep, isTyping } from './captions/caption-seek';
import { trackTiming } from './captions/caption-track';
import { captureContext } from './context';
import { handleDebugRequest } from './debug-report';
import { FrameOcr } from './captions/frame-ocr';
import { PAGE_MESSAGE, PageJobs, type PageRequest, type PageResponse } from './page-bridge';
import { SKIP_MESSAGE, askFrames, skipOpening } from './captions/skip-opening';
import { IS_YOUTUBE } from './stage';
import { fixActive, handleSubsCommand, initSubtitleFix, isSubsCommand, onFixChange } from './captions/subtitle-fix';
import { ExplainTooltip, type OpenParams } from './tooltip/tooltip';

/* Content script выполняется во всех фреймах; каждый фрейм обслуживает своё выделение. */

watchErrors();

let settings: Settings = DEFAULT_SETTINGS;
const tooltip = new ExplainTooltip();
// Фразы, разобранные в боковой панели: панель просит по ним кадр и запись звука.
const pageJobs = new PageJobs();
// Пока открыт разбор строки из распознанного кадра, сами строки не прячем.
const frameOcr = new FrameOcr({
  keep: () => tooltip.isOpen,
  pick: (range) => {
    if (!throttled()) explain(range, 'explicit');
  },
});
// Несколько строк субтитров YouTube сразу — пока открыт разбор, они не сдвигаются.
const captionLines = new CaptionLines(() => tooltip.isOpen);

const pointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
let lastTriggerAt = 0;

void loadSettings()
  .then((loaded) => {
    settings = loaded;
    applyCaptionCopy();
    applyCaptionLines();
  })
  .catch(() => undefined);

watchSettings((updated) => {
  settings = updated;
  applyCaptionCopy();
  applyCaptionLines();
});

/* ------------------------- субтитры YouTube ---------------------------- */

/**
 * Выделение субтитров YouTube.
 *
 * Плеер ставит субтитрам user-select: none, а нажатие мыши на них забирает себе —
 * начинает перетаскивать окно субтитров, а щелчок ставит видео на паузу. Другие
 * расширения включают выделение один раз при загрузке страницы и промахиваются:
 * YouTube — одностраничное приложение, субтитры и плеер пересоздаются позже, и
 * правило не доставалось новым элементам.
 *
 * Поэтому обе части сделаны так, чтобы не зависеть от времени:
 * - стиль — это правило в <head>, а не атрибут на элементах: оно само действует на
 *   любые субтитры, сколько бы раз плеер их ни пересоздал;
 * - нажатия перехватываются на window в фазе перехвата — раньше любого обработчика
 *   плеера. Распространение обрываем, но действие по умолчанию не отменяем, поэтому
 *   браузер начинает обычное выделение текста.
 */
const CAPTION_SELECTOR = '.ytp-caption-segment, .caption-visual-line, .captions-text, .ytp-caption-window-container .caption-window';
const CAPTION_STYLE_ID = 'jpm-youtube-captions';
const CAPTION_EVENTS = ['mousedown', 'pointerdown', 'click', 'dblclick', 'dragstart'] as const;

function onCaptionPointer(event: Event): void {
  const target = event.target as Element | null;
  const node = target instanceof Element ? target : (target as Node | null)?.parentElement;
  if (!node?.closest?.('.ytp-caption-segment, .caption-visual-line, .caption-window')) return;
  event.stopPropagation();
  // Окно субтитров помечено как перетаскиваемое: вместо выделения Chrome тащил его
  // «призрачную» копию, а на неё реагировали цели сброса других расширений.
  if (event.type === 'dragstart') event.preventDefault();
}

let captionCopyOn = false;

function applyCaptionCopy(): void {
  if (!IS_YOUTUBE) return;
  const want = settings.youtubeCopyCaptions;
  if (want === captionCopyOn) return;
  captionCopyOn = want;

  if (want) {
    const style = document.createElement('style');
    style.id = CAPTION_STYLE_ID;
    style.textContent = `${CAPTION_SELECTOR} { user-select: text !important; -webkit-user-select: text !important; cursor: text !important; pointer-events: auto !important; -webkit-user-drag: none !important; }`;
    (document.head ?? document.documentElement).append(style);
    for (const type of CAPTION_EVENTS) window.addEventListener(type, onCaptionPointer, true);
  } else {
    document.getElementById(CAPTION_STYLE_ID)?.remove();
    for (const type of CAPTION_EVENTS) window.removeEventListener(type, onCaptionPointer, true);
  }
}

/** Самая длинная реплика больше рядов не занимает. */
const SOLO_ROWS = 4;

function applyCaptionLines(): void {
  // Субтитры к аниме смотрят как обычные: одна реплика, и та пропадает, когда её договорили.
  // Соседние строки там подсказывают, что скажут дальше, поэтому число строк у них своё.
  if (animeActive()) {
    captionLines.setCount(settings.animeLines || SOLO_ROWS, settings.captionAhead, settings.animeLines === 0);
    return;
  }
  if (!IS_YOUTUBE) {
    captionLines.setCount(0);
    return;
  }
  // Исправленный текст есть только в своей панели: родные субтитры плеера показывают
  // исходную дорожку. Поэтому при «Как в плеере» панель всё равно включается — на две строки.
  const count = settings.captionLines || (fixActive() ? 2 : 0);
  captionLines.setCount(count, settings.captionAhead);
}

/** Клавиши, нажатие которых забрали себе: плеер не должен увидеть и отпускание. */
const takenKeys = new Set<string>();

// Перехват на window — раньше плеера: иначе он сам перемотал бы ещё на 5 секунд. Очередь
// занимает keys-first.js до загрузки страницы; без него (старая вкладка) слушаем сами.
// На других сайтах стрелки берём, только пока показываем свои субтитры. Netflix от
// перемотки не через свой плеер обрывает показ с ошибкой — там стрелки остаются ему.
if (!/(^|\.)netflix\.com$/.test(location.hostname)) {
  const take = (event: KeyboardEvent): void => {
    takenKeys.add(event.code);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  const onKey = (event: KeyboardEvent): void => {
    if (event.type === 'keydown') {
      takenKeys.delete(event.code);
      const skip = parseHotkey(settings.skipHotkey);
      if (skip && matchesHotkey(event, skip) && !isTyping(event) && !tooltip.contains(event)) {
        // Удержание не повторяем: полторы минуты за раз хватит.
        if (event.repeat) return take(event);
        captionLines.release();
        if (skipOpening(settings.skipHotkey)) return take(event);
        askFrames();
        return;
      }
      if (!IS_YOUTUBE && !animeActive()) return;
      if (settings.captionSeek === 'off' || tooltip.contains(event)) return;
      const step = arrowStep(event);
      if (step === 0 || !captionLines.seek(step, settings.captionSeek, event.repeat)) return;
      take(event);
    } else if (takenKeys.has(event.code)) {
      take(event);
      if (event.type === 'keyup') takenKeys.delete(event.code);
    }
  };
  const first = (globalThis as { tsumugiKeys?: { handle: ((event: KeyboardEvent) => void) | null } }).tsumugiKeys;
  if (first) first.handle = onKey;
  else for (const type of ['keydown', 'keypress', 'keyup'] as const) window.addEventListener(type, onKey, true);
}

if (IS_YOUTUBE && window === window.top) {
  onFixChange(applyCaptionLines);
  initSubtitleFix();
}

onAnimeChange(applyCaptionLines);
initAnimeSubs();

/* ------------------------------- хоткей ------------------------------- */

interface Hotkey {
  alt: boolean;
  ctrl: boolean;
  shift: boolean;
  meta: boolean;
  key: string;
  /** Для латинских букв/цифр сверяем event.code — иначе хоткей ломается на кириллической раскладке. */
  code: string | null;
}

function parseHotkey(value: string): Hotkey | null {
  const parts = value
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (parts.length === 0) return null;

  const hotkey: Hotkey = { alt: false, ctrl: false, shift: false, meta: false, key: '', code: null };

  for (const part of parts) {
    if (part === 'alt' || part === 'option') hotkey.alt = true;
    else if (part === 'ctrl' || part === 'control') hotkey.ctrl = true;
    else if (part === 'shift') hotkey.shift = true;
    else if (part === 'meta' || part === 'cmd' || part === 'command' || part === 'win') hotkey.meta = true;
    else hotkey.key = part;
  }

  if (!hotkey.key) return null;
  if (/^[a-z]$/.test(hotkey.key)) hotkey.code = `Key${hotkey.key.toUpperCase()}`;
  else if (/^[0-9]$/.test(hotkey.key)) hotkey.code = `Digit${hotkey.key}`;
  return hotkey;
}

function matchesHotkey(event: KeyboardEvent, hotkey: Hotkey): boolean {
  if (event.altKey !== hotkey.alt || event.ctrlKey !== hotkey.ctrl) return false;
  if (event.shiftKey !== hotkey.shift || event.metaKey !== hotkey.meta) return false;
  return hotkey.code ? event.code === hotkey.code : event.key.toLowerCase() === hotkey.key;
}

/* ------------------------- поиск текста под курсором ------------------- */

/** elementFromPoint с погружением в открытые Shadow DOM страницы. */
function deepElementFromPoint(x: number, y: number): Element | null {
  let element = document.elementFromPoint(x, y);
  for (let depth = 0; depth < 8; depth += 1) {
    const shadow = (element as Element & { shadowRoot?: ShadowRoot | null })?.shadowRoot;
    if (!shadow) break;
    const inner = shadow.elementFromPoint(x, y);
    if (!inner || inner === element) break;
    element = inner;
  }
  return element;
}

/**
 * Интерфейс, текст которого разбирать не нужно: кнопки, меню, вкладки, панель плеера.
 * Без этого фильтра хоткей над видео забирал подписи YouTube вроде «329 オフライン».
 */
const UI_TEXT =
  'button, [role="button"], [role="menuitem"], [role="tab"], [role="slider"], [role="tooltip"], [aria-hidden="true"], ' +
  'ytd-menu-renderer, ytd-segmented-like-dislike-button-renderer, #top-level-buttons-computed, ytd-badge-supported-renderer';
const PLAYER = '.html5-video-player, .ytp-chrome-bottom, .ytp-chrome-top';

function isInterfaceText(element: Element): boolean {
  // Полоса распознанного текста в полноэкранном режиме живёт внутри плеера — это текст, не интерфейс.
  if (element.closest('[data-tsumugi-ocr], .tsumugi-cap-box')) return false;
  if (element.closest(UI_TEXT)) return true;
  // Внутри плеера текстом считаем только субтитры — остальное там подписи кнопок и счётчики.
  return Boolean(element.closest(PLAYER)) && !isCaptionNode(element);
}

/** Курсор над картинкой видео — тогда хоткей без выделения распознаёт кадр. */
function pointerOverVideo(): boolean {
  for (const video of Array.from(document.querySelectorAll('video'))) {
    const rect = video.getBoundingClientRect();
    if (rect.width < 120 || rect.height < 80) continue;
    if (pointer.x >= rect.left && pointer.x <= rect.right && pointer.y >= rect.top && pointer.y <= rect.bottom) {
      return true;
    }
  }
  return false;
}

/** Хоткей без выделения: берём текстовый блок под курсором (типичный случай — строка субтитров). */
function rangeUnderPointer(): Range | null {
  const element = deepElementFromPoint(pointer.x, pointer.y);
  if (!element || isInterfaceText(element)) return null;

  let candidate: Element | null = element;
  for (let depth = 0; candidate && depth < 4; depth += 1) {
    const text = collapseWhitespace(candidate.textContent ?? '');
    if (text.length >= 2 && text.length <= 240 && containsJapanese(text)) {
      const range = document.createRange();
      range.selectNodeContents(candidate);
      return range;
    }
    candidate = candidate.parentElement;
  }
  return null;
}

/* ------------------------------- триггер ------------------------------- */

function currentSelectionRange(): Range | null {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  return range.toString().trim() ? range : null;
}

/** Защита от двойного срабатывания: глобальная команда + внутристраничный хоткей. */
function throttled(): boolean {
  const now = Date.now();
  if (now - lastTriggerAt < 250) return true;
  lastTriggerAt = now;
  return false;
}

type TriggerSource = 'selection' | 'explicit';

function explain(range: Range, source: TriggerSource): boolean {
  const captured = captureContext(range, settings.contextMode);
  if (!captured.selection) return false;

  // Фильтр по японскому нужен только для автопоказа: если пользователь сам нажал
  // хоткей или пункт меню, он хочет разбор именно этого фрагмента, каким бы он ни был.
  if (source === 'selection' && settings.japaneseOnly && !containsJapanese(captured.selection)) {
    return false;
  }

  show({
    request: {
      selection: captured.selection,
      context: captured.context,
      before: captured.before,
      after: captured.after,
      pageTitle: document.title,
      url: location.href,
    },
    settings,
    range: range.cloneRange(),
    point: { ...pointer },
    // Тайминг фиксируем сразу: пока открыта панель, видео может уйти дальше.
    // Берём его всегда: тумблер записи живёт в панели и его могут включить уже там.
    // Точные границы фразы — из дорожки плеера, если она есть; иначе — из истории экрана.
    // Вшитые субтитры, распознанные с кадра: границы фразы найдутся по самому кадру.
    timing: isCaptionNode(range.commonAncestorContainer)
      ? (trackTiming(captured.context, captured.context) ?? cueTiming())
      : inOcrStrip(range)
        ? frameOcr.timing(captured.context)
        : null,
  });
  return true;
}

/**
 * Разбор — в боковую панель, если она выбрана в настройках, иначе окном у текста.
 * Панель не открылась (вкладка без окна, старый Chrome) — окно у текста, а не тишина.
 */
function show(params: OpenParams): void {
  if (settings.layout !== 'dock') {
    tooltip.open(params);
    return;
  }
  tooltip.close();
  const job = pageJobs.add(params.timing ?? null);
  const send = (): Promise<boolean> =>
    chrome.runtime
      .sendMessage({ type: 'panel:explain', request: params.request, job, hasTiming: Boolean(params.timing), canCut: Boolean(params.timing?.marks) })
      .then((response: { ok?: boolean } | undefined) => Boolean(response?.ok))
      .catch(() => false);
  // Открыть панель Chrome разрешает только прямо в ответ на действие пользователя, а
  // выделение им не всегда считается. Тогда — окно у текста с кнопкой «В боковую панель».
  void send().then((ok) => {
    if (!ok) tooltip.open({ ...params, toSidePanel: send });
  });
}

function inOcrStrip(range: Range): boolean {
  const node = range.commonAncestorContainer;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return Boolean(element?.closest('[data-tsumugi-ocr]'));
}

/** Явный вызов: хоткей или контекстное меню. Молчать здесь нельзя — показываем подсказку. */
function triggerFromUserAction(): void {
  if (throttled()) return;

  const selected = currentSelectionRange();
  const range = selected ?? rangeUnderPointer();
  if (range && explain(range, 'explicit')) return;

  // Над видео без выделения и без субтитров-текста под курсором — значит, субтитры вшиты
  // в картинку: тот же хоткей распознаёт кадр, второй запоминать не нужно.
  if (!selected && pointerOverVideo()) {
    void frameOcr.trigger().then((problem) => {
      if (problem) tooltip.showHint(problem, settings, { ...pointer });
    });
    return;
  }

  tooltip.showHint(
    currentSelectionRange()
      ? 'Не удалось прочитать выделение на этой странице.'
      : 'Нечего разбирать: выделите фрагмент, наведите курсор на строку с японским текстом или на видео со вшитыми субтитрами.',
    settings,
    { ...pointer },
  );
}

/* ------------------------------- слушатели ----------------------------- */

document.addEventListener(
  'pointermove',
  (event) => {
    pointer.x = event.clientX;
    pointer.y = event.clientY;
  },
  { capture: true, passive: true },
);

/**
 * Автопоказ должен срабатывать только на НОВОЕ выделение. Без этого флага любой клик
 * по странице, который не сбрасывает старое выделение (например, по картинке или
 * по пустому месту в плеере), снова открывал разбор — выглядело как «залипший хоткей».
 */
let selectionChanged = false;
document.addEventListener(
  'selectionchange',
  () => {
    selectionChanged = true;
  },
  { passive: true },
);

// На window и в фазе захвата: панель строк субтитров глушит нажатия там же, чтобы они
// не доходили до плеера, — слушатель, добавленный раньше, всё равно успевает сработать.
window.addEventListener(
  'mouseup',
  (event) => {
    if (!settings.triggerOnSelection || event.button !== 0) return;
    if (tooltip.contains(event)) return;

    // Выделение фиксируется после mouseup, а selectionchange браузер рассылает асинхронно —
    // поэтому и флаг, и сам диапазон проверяем уже внутри задержки.
    window.setTimeout(() => {
      if (!selectionChanged) return;
      selectionChanged = false;
      const range = currentSelectionRange();
      if (range && !throttled()) explain(range, 'selection');
    }, 10);
  },
  true,
);

window.addEventListener(
  'keydown',
  (event) => {
    if (event.repeat || tooltip.contains(event)) return;

    const ocrHotkey = parseHotkey(settings.ocrHotkey);
    if (ocrHotkey && matchesHotkey(event, ocrHotkey)) {
      event.preventDefault();
      event.stopPropagation();
      void frameOcr.trigger().then((problem) => {
        if (problem) tooltip.showHint(problem, settings, { ...pointer });
      });
      return;
    }

    const hotkey = parseHotkey(settings.hotkey);
    if (!hotkey || !matchesHotkey(event, hotkey)) return;

    event.preventDefault();
    event.stopPropagation();
    triggerFromUserAction();
  },
  true,
);

try {
  chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    if (isSubsCommand(message)) {
      if (!IS_YOUTUBE || window !== window.top) return false;
      return handleSubsCommand(message, sendResponse);
    }
    const anime = handleAnimeMessage(message, sendResponse);
    if (anime !== null) return anime;
    const debug = handleDebugRequest(message, sendResponse);
    if (debug !== null) return debug;
    const page = message as PageRequest;
    if (page?.type === PAGE_MESSAGE) return pageJobs.handle(page, sendResponse as (response: PageResponse) => void);

    if ((message as { type?: string })?.type === SKIP_MESSAGE) {
      skipOpening(settings.skipHotkey);
      return false;
    }

    const trigger = message as TriggerMessage;
    if (trigger?.type !== 'jpm-trigger') return false;

    triggerFromUserAction();
    return false;
  });
} catch {
  /* контекст расширения уже отобран — хоткей и меню работать не будут до перезагрузки страницы */
}

// Страница выгружается/уходит в bfcache — снимаем слушатели и закрываем порт.
window.addEventListener('pagehide', () => tooltip.close());

// Маркер для диагностики: если в консоли страницы этой строки нет — content script не внедрён
// (обычно вкладку открыли до установки расширения и её нужно перезагрузить).
console.debug(`[Tsumugi] content script активен, хоткей ${DEFAULT_SETTINGS.hotkey}`);
