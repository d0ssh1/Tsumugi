import { renderMarkdown } from '../content/tooltip/markdown';
import { PORT_NAME } from '../shared/messages';
import { mapFields } from '../shared/anki-fields';
import {
  DEFAULT_SETTINGS,
  DEFAULT_SYSTEM_PROMPT,
  LEVELS,
  PROVIDERS,
  PROVIDER_IDS,
  loadSettings,
  normalizeSettings,
  saveSettings,
  watchSettings,
} from '../shared/settings';
import type { AnkiResponse, JlptLevel, ProviderId, ServerMessage, Settings } from '../types';
import { ModelPicker } from './model-picker';
import { deleteDict, importDict, listDicts } from '../shared/freq-dict';
import { deletePitchDict, importPitchDict, listPitchDicts } from '../shared/pitch';
import { loadJimaku, saveJimaku, type Failure, type JimakuRequest } from '../shared/jimaku';
import { freshUsage, limitsFor, resetIn, USAGE_KEY, type Usage } from '../shared/quota';
import './options.css';

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Элемент #${id} не найден`);
  return node as T;
}

const ui = {
  provider: el<HTMLSelectElement>('provider'),
  model: el<HTMLInputElement>('model'),
  fallbackModel: el<HTMLInputElement>('fallback-model'),
  apiKeyField: el<HTMLDivElement>('api-key-field'),
  apiKey: el<HTMLInputElement>('api-key'),
  toggleKey: el<HTMLButtonElement>('toggle-key'),
  providerHint: el<HTMLParagraphElement>('provider-hint'),
  baseUrl: el<HTMLInputElement>('base-url'),
  geminiOptions: el<HTMLDivElement>('gemini-options'),
  geminiThinking: el<HTMLInputElement>('gemini-thinking'),
  systemPrompt: el<HTMLTextAreaElement>('system-prompt'),
  resetPrompt: el<HTMLButtonElement>('reset-prompt'),
  temperature: el<HTMLInputElement>('temperature'),
  temperatureValue: el<HTMLSpanElement>('temperature-value'),
  maxTokens: el<HTMLInputElement>('max-tokens'),
  triggerOnSelection: el<HTMLInputElement>('trigger-on-selection'),
  japaneseOnly: el<HTMLInputElement>('japanese-only'),
  hideTranslation: el<HTMLInputElement>('hide-translation'),
  youtubeCopyCaptions: el<HTMLInputElement>('youtube-copy'),
  contextMode: el<HTMLSelectElement>('context-mode'),
  hotkey: el<HTMLInputElement>('hotkey'),
  ocrHotkey: el<HTMLInputElement>('ocr-hotkey'),
  skipHotkey: el<HTMLInputElement>('skip-hotkey'),
  captionLines: el<HTMLSelectElement>('caption-lines'),
  animeLines: el<HTMLSelectElement>('anime-lines'),
  captionAhead: el<HTMLSelectElement>('caption-ahead'),
  captionSeek: el<HTMLSelectElement>('caption-seek'),
  openShortcuts: el<HTMLButtonElement>('open-shortcuts'),
  theme: el<HTMLSelectElement>('theme'),
  fontSize: el<HTMLInputElement>('font-size'),
  fontSizeValue: el<HTMLSpanElement>('font-size-value'),
  level: el<HTMLSelectElement>('level'),
  levelHint: el<HTMLParagraphElement>('level-hint'),
  about: el<HTMLTextAreaElement>('about'),
  ankiEnabled: el<HTMLInputElement>('anki-enabled'),
  ankiUrl: el<HTMLInputElement>('anki-url'),
  ankiTags: el<HTMLInputElement>('anki-tags'),
  ankiDeck: el<HTMLSelectElement>('anki-deck'),
  ankiModel: el<HTMLSelectElement>('anki-model'),
  ankiKeep: el<HTMLInputElement>('anki-keep'),
  ankiAudio: el<HTMLInputElement>('anki-audio'),
  ankiCheck: el<HTMLButtonElement>('anki-check'),
  ankiStatus: el<HTMLParagraphElement>('anki-status'),
  ankiFields: el<HTMLDivElement>('anki-fields'),
  testBtn: el<HTMLButtonElement>('test-btn'),
  testStatus: el<HTMLSpanElement>('test-status'),
  testOutput: el<HTMLDivElement>('test-output'),
  resetAll: el<HTMLButtonElement>('reset-all'),
  saveStatus: el<HTMLSpanElement>('save-status'),
};

let settings: Settings = DEFAULT_SETTINGS;
let activeProvider: ProviderId = DEFAULT_SETTINGS.provider;
let saveTimer = 0;
let statusTimer = 0;

/* ------------------------------- рендеринг ------------------------------ */

function renderProviderSection(): void {
  const meta = PROVIDERS[activeProvider];
  const config = settings.providers[activeProvider];

  ui.model.value = config.model;
  ui.fallbackModel.value = config.fallbackModel;
  ui.baseUrl.value = config.baseUrl;
  ui.apiKey.value = config.apiKey;
  ui.apiKey.placeholder = meta.needsApiKey ? 'Вставьте ключ' : 'Не требуется';
  ui.providerHint.textContent = meta.hint;
  ui.apiKeyField.classList.toggle('hidden', !meta.needsApiKey);
  ui.geminiOptions.classList.toggle('hidden', activeProvider !== 'gemini');

  const options = meta.suggestedModels.map((model) => ({ value: model, note: modelNote(model, meta.defaultModel) }));
  modelPicker.setOptions(options);
  fallbackPicker.setOptions(options);
}

const modelPicker = new ModelPicker(ui.model);
const fallbackPicker = new ModelPicker(ui.fallbackModel, true);

/**
 * Короткая пометка к модели в списке. Только то, что проверено: Lite быстрее, но на
 * сленге и редких словах ошибается заметно чаще (フレネミー она приняла за имя);
 * алиас *-latest не ломается, когда Google выводит конкретную версию.
 */
function modelNote(model: string, defaultModel: string): string {
  const notes: string[] = [];
  if (model === defaultModel) notes.push('по умолчанию');
  if (/^gemini-/.test(model)) {
    if (/lite/.test(model)) notes.push('быстрее, но слабее на сленге и редких словах');
    else if (/pro/.test(model)) notes.push('медленнее, квота меньше');
    if (/-latest$/.test(model)) notes.push('алиас: переживёт смену версии');
    else notes.push('конкретная версия');
  }
  return notes.join(' · ');
}

function render(): void {
  ui.provider.value = settings.provider;
  ui.systemPrompt.value = settings.systemPrompt;
  ui.temperature.value = String(settings.temperature);
  ui.temperatureValue.textContent = settings.temperature.toFixed(2);
  ui.maxTokens.value = String(settings.maxTokens);
  ui.triggerOnSelection.checked = settings.triggerOnSelection;
  ui.japaneseOnly.checked = settings.japaneseOnly;
  ui.hideTranslation.checked = settings.hideTranslation;
  ui.youtubeCopyCaptions.checked = settings.youtubeCopyCaptions;
  ui.contextMode.value = settings.contextMode;
  ui.hotkey.value = settings.hotkey;
  ui.ocrHotkey.value = settings.ocrHotkey;
  ui.skipHotkey.value = settings.skipHotkey;
  ui.captionLines.value = String(settings.captionLines);
  ui.animeLines.value = String(settings.animeLines);
  ui.captionAhead.value = settings.captionAhead ? 'ahead' : 'last';
  ui.captionSeek.value = settings.captionSeek;
  ui.captionAhead.disabled = Math.max(settings.captionLines, settings.animeLines) < 3;
  ui.geminiThinking.checked = settings.disableGeminiThinking;
  ui.theme.value = settings.theme;
  ui.fontSize.value = String(settings.fontSize);
  ui.fontSizeValue.textContent = `${settings.fontSize}px`;
  ui.level.value = settings.level;
  ui.about.value = settings.about;
  ui.ankiEnabled.checked = settings.anki.enabled;
  ui.ankiUrl.value = settings.anki.url;
  ui.ankiTags.value = settings.anki.tags;
  ui.ankiKeep.checked = settings.anki.keepFilledFields;
  ui.ankiAudio.checked = settings.anki.wordAudio;
  renderLevelHint();
  renderProviderSection();
}

function renderLevelHint(): void {
  ui.levelHint.textContent = LEVELS.find((level) => level.id === ui.level.value)?.hint ?? '';
}

/* ------------------------------ сбор данных ----------------------------- */

function collect(): void {
  settings.providers[activeProvider] = {
    apiKey: ui.apiKey.value.trim(),
    model: ui.model.value.trim() || PROVIDERS[activeProvider].defaultModel,
    baseUrl: ui.baseUrl.value.trim() || PROVIDERS[activeProvider].defaultBaseUrl,
    fallbackModel: ui.fallbackModel.value.trim(),
  };

  settings.provider = activeProvider;
  settings.systemPrompt = ui.systemPrompt.value;
  settings.temperature = Number(ui.temperature.value);
  settings.maxTokens = Number(ui.maxTokens.value);
  settings.triggerOnSelection = ui.triggerOnSelection.checked;
  settings.japaneseOnly = ui.japaneseOnly.checked;
  settings.hideTranslation = ui.hideTranslation.checked;
  settings.youtubeCopyCaptions = ui.youtubeCopyCaptions.checked;
  settings.contextMode = ui.contextMode.value === 'block' ? 'block' : 'sentence';
  settings.hotkey = ui.hotkey.value.trim() || DEFAULT_SETTINGS.hotkey;
  settings.ocrHotkey = ui.ocrHotkey.value.trim() || DEFAULT_SETTINGS.ocrHotkey;
  settings.skipHotkey = ui.skipHotkey.value.trim() || DEFAULT_SETTINGS.skipHotkey;
  settings.captionLines = Number(ui.captionLines.value);
  settings.animeLines = Number(ui.animeLines.value);
  settings.captionAhead = ui.captionAhead.value === 'ahead';
  settings.captionSeek = ui.captionSeek.value as Settings['captionSeek'];
  ui.captionAhead.disabled = Math.max(settings.captionLines, settings.animeLines) < 3;
  settings.disableGeminiThinking = ui.geminiThinking.checked;
  settings.theme = ui.theme.value === 'light' ? 'light' : 'dark';
  settings.fontSize = Number(ui.fontSize.value);
  settings.level = ui.level.value as JlptLevel;
  settings.about = ui.about.value;
  settings.anki = {
    enabled: ui.ankiEnabled.checked,
    url: ui.ankiUrl.value.trim() || DEFAULT_SETTINGS.anki.url,
    deck: ui.ankiDeck.value || settings.anki.deck,
    model: ui.ankiModel.value || settings.anki.model,
    tags: ui.ankiTags.value,
    keepFilledFields: ui.ankiKeep.checked,
    wordAudio: ui.ankiAudio.checked,
    // Тумблер записи фразы живёт в панели Anki — здесь его значение только сохраняем.
    sentenceAudio: settings.anki.sentenceAudio,
  };

  settings = normalizeSettings(settings);
}

function setStatus(text: string, tone: 'idle' | 'ok' | 'error' = 'idle'): void {
  ui.saveStatus.textContent = text;
  ui.saveStatus.classList.remove('text-ink-400', 'text-emerald-400', 'text-red-400', 'border-emerald-500/40', 'border-red-500/40', 'border-ink-700');
  if (tone === 'ok') ui.saveStatus.classList.add('text-emerald-400', 'border-emerald-500/40');
  else if (tone === 'error') ui.saveStatus.classList.add('text-red-400', 'border-red-500/40');
  else ui.saveStatus.classList.add('text-ink-400', 'border-ink-700');
}

async function persist(): Promise<void> {
  clearTimeout(saveTimer);
  saveTimer = 0;
  collect();
  try {
    await saveSettings(settings);
    setStatus('Сохранено', 'ok');
  } catch (error) {
    setStatus(`Ошибка сохранения: ${error instanceof Error ? error.message : String(error)}`, 'error');
    return;
  }
  if (statusTimer) clearTimeout(statusTimer);
  statusTimer = window.setTimeout(() => setStatus('Настройки сохраняются автоматически'), 1600);
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void persist(), 350);
}

/**
 * Настройки поменяли в другом месте — в окошке значка или в панели Anki. Эта страница
 * сохраняет их все разом и со старыми значениями в полях вернула бы всё обратно.
 */
function adoptOutside(updated: Settings): void {
  // Своё же сохранение; или здесь прямо сейчас печатают — тогда поля не трогаем.
  if (saveTimer || JSON.stringify(updated) === JSON.stringify(settings)) return;
  settings = updated;
  activeProvider = settings.provider;
  render();
  for (const [select, value] of [[ui.ankiDeck, settings.anki.deck], [ui.ankiModel, settings.anki.model]] as const) {
    if ([...select.options].some((option) => option.value === value)) select.value = value;
  }
}

/* -------------------------------- события ------------------------------- */

function bindEvents(): void {
  const autosave: Array<HTMLElement> = [
    ui.model,
    ui.fallbackModel,
    ui.apiKey,
    ui.baseUrl,
    ui.systemPrompt,
    ui.maxTokens,
    ui.hotkey,
    ui.ocrHotkey,
    ui.skipHotkey,
    ui.captionLines,
    ui.animeLines,
    ui.captionAhead,
    ui.captionSeek,
    ui.triggerOnSelection,
    ui.japaneseOnly,
    ui.hideTranslation,
    ui.youtubeCopyCaptions,
    ui.contextMode,
    ui.geminiThinking,
    ui.about,
    ui.ankiEnabled,
    ui.ankiUrl,
    ui.ankiTags,
    ui.ankiDeck,
    ui.ankiModel,
    ui.ankiKeep,
    ui.ankiAudio,
  ];
  for (const element of autosave) {
    element.addEventListener('input', scheduleSave);
    element.addEventListener('change', scheduleSave);
  }

  ui.provider.addEventListener('change', () => {
    collect(); // сохраняем поля текущего провайдера, прежде чем переключиться
    activeProvider = ui.provider.value as ProviderId;
    settings.provider = activeProvider;
    renderProviderSection();
    scheduleSave();
  });

  ui.temperature.addEventListener('input', () => {
    ui.temperatureValue.textContent = Number(ui.temperature.value).toFixed(2);
    scheduleSave();
  });

  ui.fontSize.addEventListener('input', () => {
    ui.fontSizeValue.textContent = `${ui.fontSize.value}px`;
    scheduleSave();
  });

  ui.theme.addEventListener('change', scheduleSave);

  ui.toggleKey.addEventListener('click', () => {
    const hidden = ui.apiKey.type === 'password';
    ui.apiKey.type = hidden ? 'text' : 'password';
    ui.toggleKey.textContent = hidden ? 'Скрыть' : 'Показать';
  });

  ui.resetPrompt.addEventListener('click', () => {
    ui.systemPrompt.value = DEFAULT_SYSTEM_PROMPT;
    void persist();
  });

  ui.openShortcuts.addEventListener('click', () => {
    void chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
  });

  ui.resetAll.addEventListener('click', () => {
    if (!confirm('Сбросить все настройки, включая сохранённые API-ключи?')) return;
    settings = normalizeSettings({});
    activeProvider = settings.provider;
    render();
    void persist();
    void saveJimaku({ key: '', auto: true }).then(showJimaku);
  });

  ui.level.addEventListener('change', () => {
    renderLevelHint();
    scheduleSave();
  });

  ui.ankiCheck.addEventListener('click', () => void checkAnki());
  ui.ankiModel.addEventListener('change', () => void showMappedFields());

  ui.testBtn.addEventListener('click', () => void runTest());
}

/* ------------------------------ проверка Anki ---------------------------- */

async function ankiCall<T>(request: unknown): Promise<AnkiResponse<T>> {
  const failed: AnkiResponse<T> = {
    ok: false,
    message: 'Фоновый процесс недоступен — перезагрузите расширение.',
  };
  try {
    // Ответа может не быть вовсе: service worker засыпает между «return true» и ответом,
    // и тогда промис резолвится в undefined — без проверки дальше падало на .ok.
    return ((await chrome.runtime.sendMessage(request)) as AnkiResponse<T> | undefined) ?? failed;
  } catch {
    return failed;
  }
}

async function checkAnki(): Promise<void> {
  await persist(); // адрес берётся из сохранённых настроек
  ui.ankiCheck.disabled = true;
  ui.ankiStatus.textContent = 'Соединение…';
  ui.ankiStatus.className = 'hint mt-3';

  const meta = await ankiCall<{ decks: string[]; models: string[] }>({ type: 'anki:meta' });
  ui.ankiCheck.disabled = false;

  if (!meta.ok) {
    ui.ankiStatus.textContent = meta.hint ? `${meta.message} ${meta.hint}` : meta.message;
    ui.ankiStatus.className = 'mt-3 text-[12px] text-red-400';
    ui.ankiFields.classList.add('hidden');
    return;
  }

  fillSelect(ui.ankiDeck, meta.data.decks, settings.anki.deck);
  fillSelect(ui.ankiModel, meta.data.models, settings.anki.model);
  ui.ankiStatus.textContent = `Anki на связи · колод: ${meta.data.decks.length} · типов заметок: ${meta.data.models.length}`;
  ui.ankiStatus.className = 'mt-3 text-[12px] text-emerald-400';

  await showMappedFields();
  await persist();
}

/** Показывает, какие именно поля выбранного типа заметки будут заполнены. */
async function showMappedFields(): Promise<void> {
  const model = ui.ankiModel.value;
  if (!model) return;

  const response = await ankiCall<{ fields: string[] }>({ type: 'anki:fields', model });
  if (!response.ok) return;

  const mapping = mapFields(response.data.fields);
  const rows = response.data.fields.map((field) => {
    const key = mapping.get(field);
    return key
      ? `<div class="flex justify-between gap-3"><span class="text-ink-100">${field}</span><span class="text-emerald-400">${key}</span></div>`
      : `<div class="flex justify-between gap-3 text-ink-600"><span>${field}</span><span>не заполняется</span></div>`;
  });

  ui.ankiFields.innerHTML = `
    <p class="mb-2 text-ink-400">Что расширение запишет в «${model}» (${mapping.size} из ${response.data.fields.length} полей):</p>
    <div class="flex flex-col gap-1 font-mono">${rows.join('')}</div>`;
  ui.ankiFields.classList.remove('hidden');
}

function fillSelect(select: HTMLSelectElement, values: string[], preferred: string): void {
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

/* --------------------------- проверка соединения ------------------------ */

const TEST_SENTENCE = '明日までに終わらせなければならないんです。';
const TEST_FRAGMENT = 'なければならない';

async function runTest(): Promise<void> {
  if (saveTimer) clearTimeout(saveTimer);
  await persist(); // фон читает настройки из storage — сначала фиксируем текущие значения

  ui.testBtn.disabled = true;
  ui.testStatus.textContent = 'Подключение…';
  ui.testStatus.className = 'text-[13px] text-ink-400';
  ui.testOutput.classList.remove('hidden');
  ui.testOutput.textContent = '';

  const started = performance.now();
  let firstTokenAt = 0;
  let answer = '';
  // Кто на самом деле ответил: если основная модель упёрлась в лимит, отвечает запасная,
  // и зелёная надпись без её имени выдавала бы проверку запасной за проверку основной.
  let answeredBy = '';

  await new Promise<void>((resolve) => {
    const port = chrome.runtime.connect({ name: PORT_NAME });
    const finish = (): void => {
      port.disconnect();
      resolve();
    };

    port.onMessage.addListener((raw) => {
      const message = raw as ServerMessage;
      switch (message.type) {
        case 'meta':
          answeredBy = message.fallback
            ? `ответила запасная ${message.model}${message.reason ? ` (${message.reason})` : ''}`
            : `ответила ${message.model}`;
          ui.testStatus.textContent = `${PROVIDERS[message.provider].label} · ${message.model}`;
          break;
        case 'delta':
          if (!firstTokenAt) {
            firstTokenAt = performance.now() - started;
            ui.testStatus.textContent = `Поток пошёл, первый токен через ${Math.round(firstTokenAt)} мс · ${answeredBy}`;
            ui.testStatus.className = 'text-[13px] text-emerald-400';
          }
          answer += message.text;
          renderMarkdown(answer, ui.testOutput);
          break;
        case 'done':
          ui.testStatus.textContent = `Готово · TTFT ${Math.round(firstTokenAt)} мс · всего ${Math.round(
            performance.now() - started,
          )} мс · ${answeredBy}`;
          ui.testStatus.className = answeredBy.startsWith('ответила запасная')
            ? 'text-[13px] text-amber-300'
            : 'text-[13px] text-emerald-400';
          finish();
          break;
        case 'error':
          ui.testStatus.textContent = message.hint ? `${message.message} ${message.hint}` : message.message;
          ui.testStatus.className = 'text-[13px] text-red-400';
          ui.testOutput.classList.add('hidden');
          finish();
          break;
      }
    });

    port.onDisconnect.addListener(() => resolve());
    port.postMessage({
      type: 'explain',
      request: {
        selection: TEST_FRAGMENT,
        context: TEST_SENTENCE,
        pageTitle: 'Проверка соединения',
        url: '',
      },
    });
  });

  ui.testBtn.disabled = false;
}

/* --------------------------------- старт -------------------------------- */

async function init(): Promise<void> {
  ui.provider.replaceChildren(
    ...PROVIDER_IDS.map((id) => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = PROVIDERS[id].label;
      return option;
    }),
  );

  ui.level.replaceChildren(
    ...LEVELS.map((level) => {
      const option = document.createElement('option');
      option.value = level.id;
      option.textContent = level.label;
      return option;
    }),
  );

  settings = await loadSettings();
  activeProvider = settings.provider;
  render();
  bindEvents();
  watchSettings(adoptOutside);

  // Если Anki уже запущен — сразу подтягиваем колоды, чтобы не заставлять жать «Проверить».
  if (settings.anki.enabled) {
    const status = await ankiCall({ type: 'anki:status' });
    if (status.ok) void checkAnki();
  }
}

void init();

/* ------------------------- расход бесплатной квоты ------------------------- */

/**
 * Сколько запросов расширение уже потратило сегодня — по каждой модели и против её
 * суточного лимита. Счёт свой, приблизительный: на тот же ключ могут тратить и другие.
 */
async function showUsage(): Promise<void> {
  const target = document.getElementById('quota-usage');
  if (!target) return;
  const stored = (await chrome.storage.local.get(USAGE_KEY))[USAGE_KEY] as Usage | undefined;
  const usage = freshUsage(stored);
  const parts = Object.entries(usage.models)
    .filter(([, entry]) => entry.day > 0)
    .sort(([, a], [, b]) => b.day - a.day)
    .map(([model, entry]) => {
      const limits = limitsFor(model);
      return limits ? `${model} ${Math.min(entry.day, limits.rpd)}/${limits.rpd}` : `${model} ${entry.day}`;
    });
  target.classList.toggle('hidden', parts.length === 0);
  target.textContent = parts.length
    ? `Сегодня по счёту расширения: ${parts.join(' · ')}. Суточные лимиты сбросятся через ${resetIn()} (полночь по тихоокеанскому времени).`
    : '';
}

void showUsage();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && USAGE_KEY in changes) void showUsage();
});

/* -------------------------- частотные словари -------------------------- */

async function renderDicts(): Promise<void> {
  const list = document.getElementById('freq-list');
  if (!list) return;
  const dicts = await listDicts().catch(() => []);
  list.replaceChildren(
    ...dicts.map((dict) => {
      const item = document.createElement('li');
      item.className = 'flex items-center justify-between gap-3 rounded-lg border border-ink-700 px-3 py-2';
      const text = document.createElement('span');
      text.className = 'text-[13px]';
      text.textContent = `${dict.title}${dict.revision ? ` · ${dict.revision}` : ''} — ${dict.entries.toLocaleString('ru')} слов`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-ghost shrink-0';
      remove.textContent = 'Удалить';
      remove.addEventListener('click', () => {
        remove.disabled = true;
        void deleteDict(dict.id).then(renderDicts);
      });
      item.append(text, remove);
      return item;
    }),
  );
}

{
  const input = document.getElementById('freq-file') as HTMLInputElement | null;
  const status = document.getElementById('freq-status');
  input?.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file || !status) return;
    status.className = 'text-[13px] text-ink-400';
    void importDict(file, (text) => {
      status.textContent = text;
    })
      .then((dict) => {
        status.className = 'text-[13px] text-emerald-400';
        status.textContent = `Готово: «${dict.title}», ${dict.entries.toLocaleString('ru')} слов.`;
        return renderDicts();
      })
      .catch((error: unknown) => {
        status.className = 'text-[13px] text-rose-400';
        status.textContent = error instanceof Error ? error.message : 'Не удалось импортировать словарь.';
      });
  });
  void renderDicts();
}

/* -------------------------- словари интонации -------------------------- */

async function renderPitchDicts(): Promise<void> {
  const list = document.getElementById('pitch-list');
  if (!list) return;
  const dicts = await listPitchDicts().catch(() => []);
  list.replaceChildren(
    ...dicts.map((dict) => {
      const item = document.createElement('li');
      item.className = 'flex items-center justify-between gap-3 rounded-lg border border-ink-700 px-3 py-2';
      const text = document.createElement('span');
      text.className = 'text-[13px]';
      text.textContent = `${dict.title} — ${dict.entries.toLocaleString('ru')} слов`;
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'btn-ghost shrink-0';
      remove.textContent = 'Удалить';
      remove.addEventListener('click', () => {
        remove.disabled = true;
        void deletePitchDict(dict.id).then(renderPitchDicts);
      });
      item.append(text, remove);
      return item;
    }),
  );
}

{
  const input = document.getElementById('pitch-file') as HTMLInputElement | null;
  const status = document.getElementById('pitch-status');
  input?.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file || !status) return;
    status.className = 'text-[13px] text-ink-400';
    void importPitchDict(file, file.name, (text) => {
      status.textContent = text;
    })
      .then((dict) => {
        status.className = 'text-[13px] text-emerald-400';
        status.textContent = `Готово: «${dict.title}», ${dict.entries.toLocaleString('ru')} слов.`;
        return renderPitchDicts();
      })
      .catch((error: unknown) => {
        status.className = 'text-[13px] text-rose-400';
        status.textContent = error instanceof Error ? error.message : 'Не удалось импортировать словарь.';
      });
  });
  void renderPitchDicts();
}

// Словари из сборки ставит фон при первом запуске — когда закончит, списки обновятся.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && 'bundledDicts' in changes) {
    void renderDicts();
    void renderPitchDicts();
  }
});

/* --------------------------- субтитры к аниме --------------------------- */

async function showJimaku(): Promise<void> {
  const saved = await loadJimaku();
  el<HTMLInputElement>('jimaku-key').value = saved.key;
  el<HTMLInputElement>('jimaku-auto').checked = saved.auto;
}

{
  const key = el<HTMLInputElement>('jimaku-key');
  const auto = el<HTMLInputElement>('jimaku-auto');
  const check = el<HTMLButtonElement>('jimaku-check');
  const toggle = el<HTMLButtonElement>('jimaku-toggle');
  const status = el<HTMLParagraphElement>('jimaku-status');
  const save = (): Promise<void> => saveJimaku({ key: key.value, auto: auto.checked });

  void showJimaku();
  key.addEventListener('input', () => {
    status.textContent = '';
    void save();
  });
  auto.addEventListener('change', () => void save());
  toggle.addEventListener('click', () => {
    const hidden = key.type === 'password';
    key.type = hidden ? 'text' : 'password';
    toggle.textContent = hidden ? 'Скрыть' : 'Показать';
  });
  check.addEventListener('click', () => {
    if (!key.value.trim()) {
      status.textContent = 'Сначала вставьте ключ.';
      key.focus();
      return;
    }
    check.disabled = true;
    status.textContent = 'Проверяю…';
    const request: JimakuRequest = { type: 'jimaku:check', key: key.value };
    void chrome.runtime
      .sendMessage(request)
      .then((answer: { ok: true } | Failure | undefined) => {
        status.textContent = answer?.ok ? 'Ключ работает.' : (answer?.message ?? 'Расширение не ответило. Обновите страницу настроек.');
      })
      .catch(() => (status.textContent = 'Расширение не ответило. Обновите страницу настроек.'))
      .finally(() => (check.disabled = false));
  });
  // Из окошка значка приходят прямо сюда; разметка к этому моменту уже на месте.
  if (location.hash === '#jimaku') document.getElementById('jimaku')?.scrollIntoView();
}
