import type { ExplainRequest } from '../types';

/**
 * Боковая панель Chrome (как у asbplayer): страница сужается, разбор стоит рядом с ней.
 *
 * Панель — страница расширения, она держит порт с фоном. Через порт фон и узнаёт,
 * открыта ли панель в этом окне, и передаёт ей выделения из вкладок. Если панель
 * закрыта, фон пробует открыть её сам; не вышло — content script покажет обычное окно.
 */

export const SIDE_PANEL_PORT = 'tsumugi-side-panel';

/** Что уходит в панель: фраза и адрес фрейма, у которого панель попросит кадр и звук. */
export interface PanelJob {
  type: 'explain';
  request: ExplainRequest;
  tabId: number;
  frameId: number;
  job: number;
  hasTiming: boolean;
}

const ports = new Map<number, chrome.runtime.Port>();
/** Выделение, пришедшее, пока панель открывалась: отдадим, как только она подключится. */
const pending = new Map<number, PanelJob>();

export function watchSidePanels(): void {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== SIDE_PANEL_PORT) return;
    let windowId: number | null = null;
    port.onMessage.addListener((message: { type?: string; windowId?: number }) => {
      if (message?.type !== 'hello' || typeof message.windowId !== 'number') return;
      windowId = message.windowId;
      ports.set(windowId, port);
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
  let opening: Promise<void>;
  try {
    opening = chrome.sidePanel.open({ windowId: tab.windowId });
  } catch {
    pending.delete(tab.windowId);
    respond(false);
    return;
  }
  opening.then(
    () => respond(true),
    () => {
      pending.delete(tab.windowId);
      respond(false);
    },
  );
}
