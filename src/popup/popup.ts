import { loadSettings, normalizeSettings, saveSettings, STORAGE_KEY } from '../shared/settings';
import type { PanelLayout, Settings } from '../types';
import '../options/options.css';
import './popup.css';

/**
 * Окошко по щелчку на значок расширения: то, что переключают на ходу, — вид окна
 * разбора, автозапуск, спойлер перевода, Anki, тема, строки субтитров. Остальное —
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
  trigger: el<HTMLInputElement>('trigger'),
  hideTranslation: el<HTMLInputElement>('hide-translation'),
  anki: el<HTMLInputElement>('anki'),
  light: el<HTMLInputElement>('light'),
  captionLines: el<HTMLSelectElement>('caption-lines'),
  options: el<HTMLButtonElement>('open-options'),
  openPanel: el<HTMLButtonElement>('open-panel'),
};

function render(settings: Settings): void {
  for (const button of ui.layout) {
    const on = button.dataset['layout'] === settings.layout;
    button.setAttribute('aria-checked', String(on));
    button.tabIndex = on ? 0 : -1;
  }
  ui.openPanel.hidden = settings.layout !== 'dock';
  ui.trigger.checked = settings.triggerOnSelection;
  ui.hideTranslation.checked = settings.hideTranslation;
  ui.anki.checked = settings.anki.enabled;
  ui.light.checked = settings.theme === 'light';
  ui.captionLines.value = String(settings.captionLines);
}

/** Правка поверх свежих настроек: страница настроек могла поменять их, пока окошко открыто. */
async function update(change: (settings: Settings) => void): Promise<void> {
  const settings = normalizeSettings((await chrome.storage.local.get(STORAGE_KEY))[STORAGE_KEY]);
  change(settings);
  await saveSettings(settings);
  render(settings);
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
ui.trigger.addEventListener('change', () => void update((s) => void (s.triggerOnSelection = ui.trigger.checked)));
ui.hideTranslation.addEventListener('change', () => void update((s) => void (s.hideTranslation = ui.hideTranslation.checked)));
ui.anki.addEventListener('change', () => void update((s) => void (s.anki.enabled = ui.anki.checked)));
ui.light.addEventListener('change', () => void update((s) => void (s.theme = ui.light.checked ? 'light' : 'dark')));
ui.captionLines.addEventListener('change', () => void update((s) => void (s.captionLines = Number(ui.captionLines.value))));
ui.options.addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
  window.close();
});

ui.version.textContent = `v${chrome.runtime.getManifest().version}`;
void loadSettings().then(render);
