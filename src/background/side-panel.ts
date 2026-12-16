import { loadSettings, watchSettings } from '../shared/settings';
import { SIDE_PANEL_PORT, type PanelJob } from '../shared/messages';
import type { PanelLayout } from '../types';

/**
 * Боковая панель Chrome (как у asbplayer): страница сужается, разбор стоит рядом с ней.
 *
 * Панель — страница расширения, она держит порт с фоном. Через порт фон и узнаёт,
 * открыта ли панель в этом окне, и передаёт ей выделения из вкладок. Если панель
 * закрыта, фон пробует открыть её сам; не вышло — content script покажет обычное окно.
 */

const ports = new Map<number, chrome.runtime.Port>();
/** Выделение, пришедшее, пока панель открывалась: отдадим, как только она подключится. */
const pending = new Map<number, PanelJob>();
/** Окна, где панель уже открывается: второй вызов open() там не нужен и не пройдёт. */
const opening = new Set<number>();

/**
 * Вид окна держим в памяти: панель открывают в ответ на хоткей или пункт меню, и
 * читать настройки из хранилища там некогда — жест пользователя пропал бы за ожиданием.
 */
let layout: PanelLayout = 'float';
void loadSettings().then((settings) => {
  layout = settings.layout;
});
watchSettings((settings) => {
  layout = settings.layout;
});

/**
 * Хоткей Alt+Q и пункт контекстного меню — настоящие жесты пользователя, в них Chrome
 * разрешает открыть панель. Открываем сразу, а выделение придёт следом от вкладки.
 */
export function openSidePanelForGesture(windowId: number | undefined): void {
  if (layout !== 'dock' || windowId === undefined || ports.has(windowId)) return;
  opening.add(windowId);
  try {
    void chrome.sidePanel.open({ windowId }).catch(() => opening.delete(windowId));
  } catch {
    opening.delete(windowId);
  }
}

export function watchSidePanels(): void {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== SIDE_PANEL_PORT) return;
    let windowId: number | null = null;
    port.onMessage.addListener((message: { type?: string; windowId?: number }) => {
      if (message?.type !== 'hello' || typeof message.windowId !== 'number') return;
      windowId = message.windowId;
      ports.set(windowId, port);
      opening.delete(windowId);
      const job = pending.get(windowId);
      pending.delete(windowId);
      if (job) port.postMessage(job);
    });
    port.onDisconnect.addListener(() => {
      if (windowId !== null && ports.get(windowId) === port) ports.delete(windowId);
    });
  });
}

/**
 * Передать выделение в панель окна вкладки. Ответ — удалось ли.
 *
 * chrome.sidePanel.open разрешён только в ответ на действие пользователя, поэтому
 * зовётся сразу, без единого await до него: иначе Chrome сочтёт, что жест уже прошёл.
 */
export function sendToSidePanel(job: Omit<PanelJob, 'type' | 'tabId' | 'frameId'>, sender: chrome.runtime.MessageSender, respond: (ok: boolean) => void): void {
  const tab = sender.tab;
  if (!tab?.id || tab.windowId === undefined) {
    respond(false);
    return;
  }
  const message: PanelJob = { type: 'explain', ...job, tabId: tab.id, frameId: sender.frameId ?? 0 };
  const port = ports.get(tab.windowId);
  if (port) {
    try {
      port.postMessage(message);
      respond(true);
      return;
    } catch {
      ports.delete(tab.windowId);
    }
  }
  pending.set(tab.windowId, message);
  // Панель уже открывается по хоткею — выделение дождётся её подключения.
  if (opening.has(tab.windowId)) {
    respond(true);
    return;
  }
  let opened: Promise<void>;
  try {
    opened = chrome.sidePanel.open({ windowId: tab.windowId });
  } catch {
    pending.delete(tab.windowId);
    respond(false);
    return;
  }
  opened.then(
    () => respond(true),
    () => {
      pending.delete(tab.windowId);
      respond(false);
    },
  );
}
