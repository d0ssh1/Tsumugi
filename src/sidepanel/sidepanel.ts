import { DEBUG_MESSAGE, eventLog, watchErrors, type DebugRequest } from '../shared/debug';
import { formatWhen, loadHistory } from '../shared/history';
import { collapseWhitespace, truncate } from '../shared/japanese';
import { DEFAULT_SETTINGS, loadSettings, normalizeSettings, saveSettings, STORAGE_KEY, watchSettings } from '../shared/settings';
import type { HistoryEntry, Settings } from '../types';
import { parseAnalysis } from '../content/tooltip/analysis';
import { remotePage } from '../content/page-bridge';
import { ExplainTooltip } from '../content/tooltip/tooltip';
import { SIDE_PANEL_PORT, type PanelJob } from '../shared/messages';
import './sidepanel.css';

/**
 * Боковая панель Chrome: сайт сужается, разбор стоит рядом с ним.
 *
 * Пока ничего не выделяли — стартовый экран: как вызвать разбор и последние разборы.
 * Выделения приходят из вкладок через фон (side-panel.ts); разбор рисует то же окно,
 * что и поверх сайта, только встроенное в панель.
 */

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Элемент #${id} не найден`);
  return node as T;
}

const ui = {
  start: el<HTMLDivElement>('start'),
  slot: el<HTMLDivElement>('panel'),
  recent: el<HTMLElement>('recent'),
  recentList: el<HTMLUListElement>('recent-list'),
  hotkey: el<HTMLSpanElement>('hotkey'),
  ocrHotkey: el<HTMLSpanElement>('ocr-hotkey'),
  waySelect: el<HTMLLIElement>('way-select'),
  options: el<HTMLButtonElement>('open-options'),
  toFloat: el<HTMLButtonElement>('to-float'),
};

let settings: Settings = DEFAULT_SETTINGS;

const tooltip = new ExplainTooltip({
  container: ui.slot,
  onClose: () => showStart(),
});

function showStart(): void {
  ui.slot.hidden = true;
  ui.start.hidden = false;
  void renderRecent();
}

function showPanel(): void {
  ui.start.hidden = true;
  ui.slot.hidden = false;
}

/* ------------------------------ стартовый экран ------------------------------ */

function keycaps(target: HTMLElement, combo: string): void {
  target.replaceChildren(
    ...combo
      .split('+')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const key = document.createElement('span');
        key.className = 'key';
        key.textContent = part;
        return key;
      }),
  );
}

function applySettings(next: Settings): void {
  settings = next;
  document.documentElement.dataset['theme'] = next.theme;
  keycaps(ui.hotkey, next.hotkey);
  keycaps(ui.ocrHotkey, next.ocrHotkey);
  ui.waySelect.hidden = !next.triggerOnSelection;
}

async function renderRecent(): Promise<void> {
  const entries = (await loadHistory().catch(() => [] as HistoryEntry[])).slice(0, 5);
  ui.recent.hidden = entries.length === 0;
  ui.recentList.replaceChildren(
    ...entries.map((entry) => {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'recent-item';

      const jp = document.createElement('span');
      jp.className = 'recent-jp';
      jp.textContent = truncate(collapseWhitespace(entry.selection), 40);
      const when = document.createElement('span');
      when.className = 'recent-when';
      when.textContent = formatWhen(entry.at);
      const top = document.createElement('span');
      top.className = 'recent-top';
      top.append(jp, when);

      const ru = document.createElement('span');
      ru.className = 'recent-ru';
      ru.textContent = truncate(parseAnalysis(entry.answer, true).translation.replace(/\*\*/g, ''), 90);

      button.append(top, ru);
      // Разбор из истории лежит в кэше — откроется сразу и без нового запроса к модели.
      button.addEventListener('click', () => {
        showPanel();
        tooltip.open({
          request: { selection: entry.selection, context: entry.context, pageTitle: entry.pageTitle, url: entry.url },
          settings,
          range: null,
          point: { x: 0, y: 0 },
          page: remotePage(null),
        });
      });
      item.append(button);
      return item;
    }),
  );
}

ui.options.addEventListener('click', () => void chrome.runtime.openOptionsPage());

// Вернуться к окну у текста: панель больше не нужна — закрываем её.
ui.toFloat.addEventListener('click', () => {
  void (async () => {
    const stored = normalizeSettings((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);
    stored.layout = 'float';
    await saveSettings(stored);
    window.close();
  })();
});

/* ------------------------------ связь с фоном ------------------------------ */

function connect(windowId: number): void {
  const port = chrome.runtime.connect({ name: SIDE_PANEL_PORT });
  port.postMessage({ type: 'hello', windowId });
  port.onMessage.addListener((job: PanelJob) => {
    if (job?.type !== 'explain') return;
    showPanel();
    tooltip.open({
      request: job.request,
      settings,
      range: null,
      point: { x: 0, y: 0 },
      page: remotePage({ tabId: job.tabId, frameId: job.frameId, job: job.job, hasTiming: job.hasTiming, canCut: job.canCut }),
    });
  });
  // Фон перезапустился (service worker засыпает) — подключаемся заново.
  port.onDisconnect.addListener(() => window.setTimeout(() => connect(windowId), 300));
}

// Разбор здесь — отдельная страница: свой журнал отдаём в отчёт для отладки по запросу.
watchErrors();
chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  const request = message as DebugRequest | null;
  if (request?.type === DEBUG_MESSAGE && request.op === 'log') sendResponse(eventLog());
  return false;
});

watchSettings(applySettings);
void loadSettings().then((loaded) => {
  applySettings(loaded);
  void renderRecent();
});
void chrome.windows.getCurrent().then((window) => {
  if (window.id !== undefined) connect(window.id);
});
