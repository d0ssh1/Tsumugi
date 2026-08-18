import { collapseWhitespace, containsJapanese } from '../shared/japanese';
import { DEFAULT_SETTINGS, loadSettings, watchSettings } from '../shared/settings';
import type { Settings, TriggerMessage } from '../types';
import { captureContext } from './context';
import { ExplainTooltip } from './tooltip';

/* Content script выполняется во всех фреймах; каждый фрейм обслуживает своё выделение. */

let settings: Settings = DEFAULT_SETTINGS;
const tooltip = new ExplainTooltip();
const pointer = { x: window.innerWidth / 2, y: window.innerHeight / 2 };
let lastTriggerAt = 0;

void loadSettings()
  .then((loaded) => {
    settings = loaded;
  })
  .catch(() => undefined);

watchSettings((updated) => {
  settings = updated;
});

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

/** Хоткей без выделения: берём текстовый блок под курсором (типичный случай — строка субтитров). */
function rangeUnderPointer(): Range | null {
  const element = deepElementFromPoint(pointer.x, pointer.y);
  if (!element) return null;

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

  tooltip.open({
    request: {
      selection: captured.selection,
      context: captured.context,
      pageTitle: document.title,
      url: location.href,
    },
    settings,
    range: range.cloneRange(),
    point: { ...pointer },
  });
  return true;
}

/** Явный вызов: хоткей или контекстное меню. Молчать здесь нельзя — показываем подсказку. */
function triggerFromUserAction(): void {
  if (throttled()) return;

  const range = currentSelectionRange() ?? rangeUnderPointer();
  if (range && explain(range, 'explicit')) return;

  tooltip.showHint(
    currentSelectionRange()
      ? 'Не удалось прочитать выделение на этой странице.'
      : 'Нечего разбирать: выделите фрагмент или наведите курсор на строку с японским текстом.',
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

document.addEventListener(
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
    const hotkey = parseHotkey(settings.hotkey);
    if (!hotkey || !matchesHotkey(event, hotkey)) return;

    event.preventDefault();
    event.stopPropagation();
    triggerFromUserAction();
  },
  true,
);

try {
  chrome.runtime.onMessage.addListener((message: unknown) => {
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
console.debug(`[JP Mnemonic] content script активен, хоткей ${DEFAULT_SETTINGS.hotkey}`);
