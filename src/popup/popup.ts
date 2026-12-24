import { DEBUG_MESSAGE, safeSettings, saveReport, sidePanelLog, type DebugReport, type DebugRequest } from '../shared/debug';
import { loadSettings, normalizeSettings, saveSettings, STORAGE_KEY } from '../shared/settings';
import { SUBS_MESSAGE, type SubsOp, type SubsStatus } from '../shared/subtitle-fix';
import type { CaptionSeek, PanelLayout, Settings } from '../types';
import { initAnime } from './anime';
import { attachMenu } from './menu';
import '../options/options.css';
import './popup.css';

/**
 * Окошко по щелчку на значок расширения: то, что переключают на ходу, — вид окна
 * разбора, автозапуск, спойлер перевода, строки субтитров и стрелки. Остальное —
 * на странице «Все настройки».
 */

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Элемент #${id} не найден`);
  return node as T;
}

const ui = {
  version: el<HTMLSpanElement>('version'),
  layout: [...document.querySelectorAll<HTMLButtonElement>('[data-layout]')],
  trigger: [...document.querySelectorAll<HTMLButtonElement>('[data-trigger]')],
  hideTranslation: el<HTMLInputElement>('hide-translation'),
  captionLines: el<HTMLSelectElement>('caption-lines'),
  captionSeek: el<HTMLSelectElement>('caption-seek'),
  skipHotkey: el<HTMLElement>('skip-hotkey'),
  options: el<HTMLButtonElement>('open-options'),
  openPanel: el<HTMLButtonElement>('open-panel'),
};

const menus = [attachMenu(ui.captionLines), attachMenu(ui.captionSeek)];
const keys = (hotkey: string): string => hotkey.split('+').join(' + ');

/** У субтитров к аниме своё число строк; на YouTube, пока их нет, — строки его дорожки. */
let youtube = false;
let animeOn = false;
let last: Settings | null = null;
const forAnime = (): boolean => animeOn || !youtube;

function render(settings: Settings): void {
  last = settings;
  for (const button of ui.layout) button.setAttribute('aria-checked', String(button.dataset['layout'] === settings.layout));
  for (const button of ui.trigger) {
    button.setAttribute('aria-checked', String((button.dataset['trigger'] === 'on') === settings.triggerOnSelection));
    // Выключенное – не «никогда»: разбор ждёт сочетания клавиш, его и называем.
    if (button.dataset['trigger'] === 'off') button.textContent = `По ${keys(settings.hotkey)}`;
  }
  ui.openPanel.hidden = settings.layout !== 'dock';
  ui.hideTranslation.checked = settings.hideTranslation;
  const first = ui.captionLines.options[0]!;
  first.text = forAnime() ? 'Одна' : 'Как на YouTube';
  first.dataset['note'] = forAnime() ? '' : 'Обычные субтитры плеера';
  ui.captionLines.value = String(forAnime() ? settings.animeLines : settings.captionLines);
  ui.captionSeek.value = settings.captionSeek;
  ui.skipHotkey.textContent = keys(settings.skipHotkey);
  for (const menu of menus) menu.refresh();
}

/**
 * Правка поверх свежих настроек: страница настроек могла поменять их, пока окошко открыто.
 * Правки идут по очереди: два быстрых щелчка иначе прочитали бы одно и то же, и первый пропал бы.
 */
let queue: Promise<void> = Promise.resolve();
function update(change: (settings: Settings) => void): Promise<void> {
  const next = queue.then(async () => {
    const settings = normalizeSettings((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);
    change(settings);
    await saveSettings(settings);
    render(settings);
  });
  queue = next.catch(() => undefined);
  return next;
}

// Окно узнаём заранее: открыть боковую панель Chrome разрешает только прямо в ответ на
// щелчок, и любое ожидание перед вызовом этот жест бы «потеряло».
let windowId: number | undefined;
void chrome.windows.getCurrent().then((window) => {
  windowId = window.id;
});

/** Открыть панель и закрыть окошко: оно встало бы поверх только что открытой панели. */
function openPanel(saving: Promise<void> = Promise.resolve()): void {
  if (windowId === undefined) return;
  void chrome.sidePanel
    .open({ windowId })
    .then(() => saving)
    .then(() => window.close())
    .catch(() => undefined);
}

ui.openPanel.addEventListener('click', () => openPanel());

for (const button of ui.layout) {
  button.addEventListener('click', () => {
    const layout = button.dataset['layout'] as PanelLayout;
    // Панель открываем первым делом, пока длится щелчок; окошко закроется после сохранения.
    const saving = update((settings) => {
      settings.layout = layout;
    });
    if (layout === 'dock') openPanel(saving);
  });
}
// Значение берём сразу, в момент щелчка: пока правка ждёт очереди, render() вернёт прежнее.
for (const button of ui.trigger) {
  button.addEventListener('click', () => void update((s) => void (s.triggerOnSelection = button.dataset['trigger'] === 'on')));
}
ui.hideTranslation.addEventListener('change', () => {
  const on = ui.hideTranslation.checked;
  void update((s) => void (s.hideTranslation = on));
});
ui.captionLines.addEventListener('change', () => {
  const count = Number(ui.captionLines.value);
  const key = forAnime() ? 'animeLines' : 'captionLines';
  void update((s) => void (s[key] = count));
});
ui.captionSeek.addEventListener('change', () => {
  const seek = ui.captionSeek.value as CaptionSeek;
  void update((s) => void (s.captionSeek = seek));
});
ui.options.addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
  window.close();
});

/* ------------------------- субтитры видео ------------------------- */

const subs = {
  section: el<HTMLElement>('subs'),
  note: el<HTMLParagraphElement>('subs-note'),
  cost: el<HTMLParagraphElement>('subs-cost'),
  switcher: el<HTMLDivElement>('subs-switch'),
  progress: el<HTMLDivElement>('subs-progress'),
  fix: el<HTMLButtonElement>('subs-fix'),
  stop: el<HTMLButtonElement>('subs-stop'),
  refix: el<HTMLButtonElement>('subs-refix'),
  confirm: el<HTMLDivElement>('subs-confirm'),
  confirmText: el<HTMLParagraphElement>('subs-confirm-text'),
  confirmOk: el<HTMLButtonElement>('subs-confirm-ok'),
  confirmCancel: el<HTMLButtonElement>('subs-confirm-cancel'),
  error: el<HTMLParagraphElement>('subs-error'),
};

let tabId: number | undefined;
let pollTimer = 0;

function plural(n: number, one: string, few: string, many: string): string {
  const tens = n % 100;
  const units = n % 10;
  if (tens >= 11 && tens <= 14) return many;
  if (units === 1) return one;
  if (units >= 2 && units <= 4) return few;
  return many;
}

/** Прикидка расхода: звук — 32 токена в секунду, редкие кадры и текст строк — ещё немного. */
function costNote(status: SubsStatus, left: number): string {
  const minutes = Math.max(1, Math.round(status.seconds / 60));
  const share = status.total > 0 ? left / status.total : 1;
  const tokens = Math.max(1, Math.round((status.seconds * share * 45) / 1000));
  const what = `${left} ${plural(left, 'запрос', 'запроса', 'запросов')}, около ${tokens} тыс. токенов`;
  return left < status.total ? `Осталось ${what}` : `${minutes} ${plural(minutes, 'минута', 'минуты', 'минут')} – ${what}`;
}

function renderSubs(status: SubsStatus | null): void {
  if (!status || status.state === 'no-video') {
    subs.section.hidden = true;
    return;
  }
  subs.section.hidden = false;
  const left = Math.max(0, status.total - status.done);
  subs.switcher.hidden = status.done === 0;
  for (const button of subs.switcher.querySelectorAll<HTMLButtonElement>('[data-subs]')) {
    const on = (button.dataset['subs'] === 'fixed') === status.active;
    button.setAttribute('aria-checked', String(on));
  }
  subs.progress.hidden = status.state !== 'working';
  subs.progress.classList.toggle('is-waiting', status.state === 'working' && status.done === 0);
  const bar = subs.progress.querySelector('span');
  if (bar) bar.style.width = `${status.total ? Math.max(6, (status.done / status.total) * 100) : 0}%`;
  subs.stop.hidden = status.state !== 'working';
  subs.refix.hidden = !(status.state === 'fixed' && left === 0) || !subs.confirm.hidden;
  if (status.state !== 'fixed') subs.confirm.hidden = true;
  subs.fix.hidden = !(status.state === 'idle' || (status.state === 'fixed' && left > 0));
  subs.fix.querySelector('span')!.textContent = status.state === 'fixed' ? 'Исправить остальное' : 'Исправить субтитры';
  subs.cost.textContent = '';
  subs.refix.dataset['requests'] = String(status.total);
  subs.error.hidden = !status.error;
  subs.error.textContent = status.error ?? '';

  switch (status.state) {
    case 'no-track':
      subs.note.textContent = 'Включите в плеере японские субтитры – подойдут и автоматические. Из них берутся тайминги.';
      break;
    case 'not-japanese':
      subs.note.textContent = 'Сейчас в плеере не японские субтитры. Выберите японские – подойдут и автоматические.';
      break;
    case 'working':
      subs.note.textContent =
        status.done === 0
          ? 'Gemini слушает видео. Первый кусок будет готов примерно через минуту'
          : `Готово ${status.done} из ${status.total}. Исправленное уже на экране`;
      break;
    case 'fixed':
      subs.note.textContent = left > 0 ? `Исправлено ${status.done} из ${status.total}` : '';
      // Ошибка важнее расхода, а места на оба сообщения нет.
      subs.cost.textContent = left === 0 ? 'Текст переписан по звуку' : status.error ? '' : costNote(status, left);
      break;
    default:
      subs.note.textContent = 'Автосубтитры часто ошибаются. Gemini прослушает видео и перепишет текст.';
      subs.cost.textContent = status.error ? '' : costNote(status, left);
  }
}

async function sendSubs(command: SubsOp): Promise<SubsStatus | null> {
  if (tabId === undefined) return null;
  try {
    return (await chrome.tabs.sendMessage(tabId, { type: SUBS_MESSAGE, ...command }, { frameId: 0 })) as SubsStatus;
  } catch {
    return null;
  }
}

async function refreshSubs(command: SubsOp = { op: 'status' }): Promise<void> {
  const status = await sendSubs(command);
  renderSubs(status);
  window.clearTimeout(pollTimer);
  if (status?.state === 'working') pollTimer = window.setTimeout(() => void refreshSubs(), 1000);
}

subs.fix.addEventListener('click', () => void refreshSubs({ op: 'fix' }));
subs.stop.addEventListener('click', () => void refreshSubs({ op: 'stop' }));
// Подтверждение прямо в блоке, а не системным окном: исправление заново тратит квоту.
subs.refix.addEventListener('click', () => {
  const requests = Number(subs.refix.dataset['requests'] ?? 0);
  subs.confirmText.innerHTML = `Исправить заново? Это ещё <b>${requests} ${plural(requests, 'запрос', 'запроса', 'запросов')}</b> к Gemini, сохранённое исправление заменится новым.`;
  subs.confirm.hidden = false;
  subs.refix.hidden = true;
  subs.confirmOk.focus();
});
subs.confirmCancel.addEventListener('click', () => {
  subs.confirm.hidden = true;
  subs.refix.hidden = false;
});
subs.confirmOk.addEventListener('click', () => {
  subs.confirm.hidden = true;
  void refreshSubs({ op: 'refix' });
});
for (const button of subs.switcher.querySelectorAll<HTMLButtonElement>('[data-subs]')) {
  button.addEventListener('click', () => void refreshSubs({ op: 'use', fixed: button.dataset['subs'] === 'fixed' }));
}

void chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  youtube = /^https:\/\/(www|m|music)\.youtube\.com\//.test(tab?.url ?? '');
  document.body.classList.toggle('is-youtube', youtube);
  if (last) render(last);
  if (!tab?.id || !/^https:\/\/(www|m)\.youtube\.com\/watch/.test(tab.url ?? '')) return;
  tabId = tab.id;
  void refreshSubs();
});

/* ------------------------- отчёт для отладки ------------------------- */

const debug = {
  open: el<HTMLButtonElement>('debug-open'),
  form: el<HTMLFormElement>('debug-form'),
  comment: el<HTMLInputElement>('debug-comment'),
  cancel: el<HTMLButtonElement>('debug-cancel'),
  note: el<HTMLParagraphElement>('debug-note'),
};
const DEBUG_NOTE = 'Файл останется на компьютере: адрес страницы, субтитры, последние разборы и журнал. Ключей API в нём нет.';
/** Снимок страницы делаем сразу, по нажатию: пока пишут пояснение, видео уйдёт дальше. */
let shot: Promise<DebugReport | null> | null = null;

async function takeShot(): Promise<DebugReport | null> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return null;
  try {
    return (
      (await chrome.tabs.sendMessage<DebugRequest, DebugReport | null>(tab.id, { type: DEBUG_MESSAGE, op: 'snapshot' }, { frameId: 0 })) ?? null
    );
  } catch {
    return null;
  }
}

function closeDebug(): void {
  shot = null;
  debug.form.hidden = true;
  debug.open.hidden = false;
  debug.comment.value = '';
}

debug.open.addEventListener('click', () => {
  shot = takeShot();
  debug.note.textContent = DEBUG_NOTE;
  debug.open.hidden = true;
  debug.form.hidden = false;
  debug.comment.focus();
  // Окошко ниже 600 px не растёт — форму внизу нужно показать целиком.
  debug.form.scrollIntoView({ block: 'end' });
});
debug.cancel.addEventListener('click', closeDebug);
debug.form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!shot) return;
  const pending = shot;
  shot = null;
  void (async () => {
    // Страница не ответила (служебная вкладка, расширение обновили) — отчёт всё равно полезен.
    const report: DebugReport = (await pending) ?? {
      page: 'страница не ответила: расширение там не работает или его обновили без перезагрузки вкладки',
      at: new Date().toISOString(),
      version: chrome.runtime.getManifest().version,
      browser: navigator.userAgent,
      settings: safeSettings(await loadSettings()),
    };
    report['comment'] = debug.comment.value.trim();
    report['sidePanelLog'] = await sidePanelLog();
    const name = saveReport(report);
    debug.note.textContent = `Сохранено в загрузки: ${name}`;
    window.setTimeout(closeDebug, 2500);
  })();
});

initAnime((on) => {
  if (animeOn === on) return;
  animeOn = on;
  if (last) render(last);
});
ui.version.textContent = `v${chrome.runtime.getManifest().version}`;
void loadSettings().then(render);
