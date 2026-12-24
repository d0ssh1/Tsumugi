import { appendHistory } from '../shared/history';
import { CONTEXT_MENU_ID, EXPLAIN_COMMAND, PORT_NAME } from '../shared/messages';
import { buildUserPrompt } from '../shared/prompt';
import {
  DEFAULT_SETTINGS,
  PROVIDER_IDS,
  composeChatPrompt,
  composeSystemPrompt,
  loadSettings,
  normalizeSettings,
  saveSettings,
} from '../shared/settings';
import type {
  AnkiRequest,
  AnkiResponse,
  ClientMessage,
  ExplainRequest,
  ProviderId,
  ServerMessage,
  TriggerMessage,
} from '../types';
import {
  ankiAddNote,
  ankiBrowse,
  ankiFields,
  ankiLookup,
  ankiMeta,
  ankiStoreMedia,
  ankiUpdateLatest,
  ankiVersion,
} from './anki';
import { cacheKey, readCache, writeCache } from './cache';
import { generateCard } from './card';
import { describeError } from './providers';
import { ocrFrame } from './ocr';
import { UNCOUNTED_ENDINGS, candidatesWithLemma } from '../shared/deinflect';
import { listDicts, lookup } from '../shared/freq-dict';
import { lookupPitch } from '../shared/pitch';
import { openSidePanelForGesture, sendToSidePanel, watchSidePanels } from './side-panel';
import { installBundledDicts } from './bundled-dicts';
import { handleJimaku, watchMoves } from './jimaku';
import { watchSubtitleFix } from './subtitle-fix';
import { streamWithFallback } from './providers/fallback';
import { usageNote } from './providers/quota';

/* ------------------------------------------------------------------ */
/* Установка: значения по умолчанию + контекстное меню                 */
/* ------------------------------------------------------------------ */

/** Ключ можно один раз положить в .env.local (VITE_DEFAULT_API_KEY) — он попадёт в storage при установке. */
const SEED_API_KEY = (import.meta.env['VITE_DEFAULT_API_KEY'] as string | undefined) ?? '';
const SEED_PROVIDER = (import.meta.env['VITE_DEFAULT_PROVIDER'] as string | undefined) ?? '';

/**
 * @param firstInstall onInstalled срабатывает и на обновление, и на перезагрузку
 *   расширения. Провайдер из .env.local подставляем только при первой установке —
 *   иначе выбор в настройках сбрасывался после каждой пересборки.
 */
async function bootstrapSettings(firstInstall: boolean): Promise<void> {
  const stored = await chrome.storage.local.get('settings');
  const settings = normalizeSettings(stored['settings']);

  if (firstInstall && SEED_PROVIDER && PROVIDER_IDS.includes(SEED_PROVIDER as ProviderId)) {
    settings.provider = SEED_PROVIDER as ProviderId;
  }
  const target = settings.providers[settings.provider];
  if (SEED_API_KEY && !target.apiKey) {
    target.apiKey = SEED_API_KEY;
  }

  await saveSettings(settings);
}

chrome.runtime.onInstalled.addListener((details) => {
  void bootstrapSettings(details.reason === chrome.runtime.OnInstalledReason.INSTALL);

  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: 'Разобрать грамматику: «%s»',
      contexts: ['selection'],
    });
  });
});

// Словари из сборки (npm run dicts) ставятся сами; уже установленные пропускаются сразу.
void installBundledDicts(keepAlive);

// Щелчок по значку открывает окошко быстрых настроек (popup.html), а не всю страницу.

// Боковая панель с разбором: какие окна её держат открытой и что ей передать.
watchSidePanels();
watchSubtitleFix();

/* ------------------------------------------------------------------ */
/* Разовые запросы: настройки и Anki                                   */
/* ------------------------------------------------------------------ */

watchMoves();

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  const type = (message as { type?: string })?.type;

  if (type === 'jpm-open-options') {
    void chrome.runtime.openOptionsPage();
    return false;
  }

  // Опенинг пропускают на странице, а плеер лежит во фрейме: передаём всем фреймам вкладки.
  if (type === 'tsumugi:skip-opening') {
    if (_sender.tab?.id !== undefined) void chrome.tabs.sendMessage(_sender.tab.id, { type }).catch(() => undefined);
    return false;
  }

  // Частота слов из импортированных словарей Yomitan — без модели.
  if (type === 'freq:lookup') {
    const words = (message as { words?: Array<{ surface: string; reading: string; lemma?: { term: string; reading: string } }> }).words ?? [];
    void Promise.all([
      listDicts().catch(() => []),
      Promise.all(
        words.map((word) =>
          UNCOUNTED_ENDINGS.has(word.surface.trim())
            ? Promise.resolve(null)
            : lookup(candidatesWithLemma(word.surface, word.reading, word.lemma)).catch(() => null),
        ),
      ),
    ]).then(
      // Число словарей: без них бейдж не нужен вовсе, а «не нашлось» — это уже про само слово.
      ([dicts, hits]) => sendResponse({ ok: true, hits, dicts: dicts.length }),
      () => sendResponse({ ok: false, hits: [] }),
    );
    return true;
  }

  // Выделение для боковой панели (настройка «Панель справа»).
  if (type === 'panel:explain') {
    const { request, job, hasTiming, canCut } = message as { request: ExplainRequest; job: number; hasTiming: boolean; canCut?: boolean };
    sendToSidePanel({ request, job, hasTiming, canCut: Boolean(canCut) }, _sender, (ok) => sendResponse({ ok }));
    return true;
  }

  // Интонация словарной формы — из словаря интонации (Kanjium и т. п.).
  if (type === 'pitch:lookup') {
    const words = (message as { words?: Array<{ surface: string; reading: string; lemma?: { term: string; reading: string } }> }).words ?? [];
    void Promise.all(words.map((word) => lookupPitch(candidatesWithLemma(word.surface, word.reading, word.lemma)).catch(() => null))).then(
      (hits) => sendResponse({ ok: true, hits }),
      () => sendResponse({ ok: false, hits: [] }),
    );
    return true;
  }

  // Субтитры к аниме: поиск на Jimaku и память о выбранном.
  if (handleJimaku(message, _sender, sendResponse)) return true;

  if (type === 'ocr:frame') {
    void handleOcr(message as { dataUrl: string; better?: boolean }).then(sendResponse);
    return true;
  }

  if (typeof type === 'string' && type.startsWith('anki:')) {
    void handleAnki(message as AnkiRequest).then(sendResponse);
    return true; // ответ придёт асинхронно
  }

  return false;
});

async function handleOcr({ dataUrl, better }: { dataUrl: string; better?: boolean }): Promise<{ ok: true; lines: string[]; model: string } | { ok: false; message: string; hint?: string }> {
  const settings = await loadSettings().catch(() => DEFAULT_SETTINGS);
  const release = keepAlive();
  try {
    return { ok: true, ...(await ocrFrame(settings, dataUrl, better)) };
  } catch (error) {
    const { message, hint } = describeError(error, settings.provider);
    return hint ? { ok: false, message, hint } : { ok: false, message };
  } finally {
    release();
  }
}

async function handleAnki(request: AnkiRequest): Promise<AnkiResponse> {
  const settings = await loadSettings().catch(() => DEFAULT_SETTINGS);
  const { url, tags, keepFilledFields } = settings.anki;

  try {
    switch (request.type) {
      case 'anki:status':
        return { ok: true, data: { version: await ankiVersion(url) } };
      case 'anki:meta':
        return { ok: true, data: await ankiMeta(url) };
      case 'anki:fields':
        return { ok: true, data: { fields: await ankiFields(url, request.model) } };
      case 'anki:add': {
        const noteId = await ankiAddNote(url, { ...request.note, tags: parseTags(tags) });
        return { ok: true, data: { noteId, created: true } };
      }
      case 'anki:update': {
        const result = await ankiUpdateLatest(url, { ...request.note, tags: parseTags(tags) }, keepFilledFields);
        return { ok: true, data: { ...result, created: false } };
      }
      case 'anki:browse':
        await ankiBrowse(url, request.noteId);
        return { ok: true, data: null };
      case 'anki:lookup':
        return { ok: true, data: await ankiLookup(url, settings.anki.model, request.surface) };
      case 'anki:media': {
        const base64 = request.dataUrl.slice(request.dataUrl.indexOf(',') + 1);
        const stored = await ankiStoreMedia(url, request.filename, base64);
        return { ok: true, data: { filename: stored } };
      }
    }
  } catch (error) {
    const { message, hint } = describeError(error, settings.provider);
    return hint ? { ok: false, message, hint } : { ok: false, message };
  }
}

function parseTags(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((tag) => tag.trim())
    .filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* Триггеры: хоткей и контекстное меню -> content script               */
/* ------------------------------------------------------------------ */

function notifyTab(tabId: number, message: TriggerMessage, frameId?: number): void {
  const options = typeof frameId === 'number' ? { frameId } : undefined;
  chrome.tabs.sendMessage(tabId, message, options ?? {}).catch(() => {
    // Вкладка без content script (chrome://, интернет-магазин расширений, PDF) — молча игнорируем.
  });
}

chrome.commands.onCommand.addListener((command, activeTab) => {
  if (command !== EXPLAIN_COMMAND) return;
  // Боковую панель — сразу, пока длится жест; разбор придёт в неё от вкладки.
  openSidePanelForGesture(activeTab?.windowId);
  chrome.tabs.query({ active: true, lastFocusedWindow: true }, ([tab]) => {
    if (tab?.id !== undefined) notifyTab(tab.id, { type: 'jpm-trigger' });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || tab?.id === undefined) return;
  openSidePanelForGesture(tab.windowId);
  notifyTab(tab.id, { type: 'jpm-trigger', selectionText: info.selectionText }, info.frameId);
});

/* ------------------------------------------------------------------ */
/* Стриминг ответа модели через chrome.runtime.Port                    */
/* ------------------------------------------------------------------ */

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;

  let controller: AbortController | null = null;
  let alive = true;

  const post = (message: ServerMessage): void => {
    if (!alive) return;
    try {
      port.postMessage(message);
    } catch {
      // Порт уже закрыт (вкладка/тултип исчезли) — прекращаем работу.
      alive = false;
      controller?.abort();
    }
  };

  port.onDisconnect.addListener(() => {
    alive = false;
    controller?.abort();
  });

  port.onMessage.addListener((raw) => {
    const message = raw as ClientMessage;

    if (message.type === 'abort') {
      controller?.abort();
      return;
    }
    if (message.type !== 'explain' && message.type !== 'card') return;

    // Новый запрос по тому же порту отменяет предыдущий (кнопка «Повторить»).
    controller?.abort();
    const current = new AbortController();
    controller = current;

    if (message.type === 'card') void runCard(message.request, current, post);
    else void run(message.request, current, post);
  });
});

/**
 * Не даёт фону расширения уснуть, пока ждём модель.
 *
 * Chrome останавливает service worker после ~30 секунд без событий расширения. Ожидание
 * сети таким событием не считается: длинный блок или «думающая» модель молчат дольше, и
 * порт рвался посреди разбора («Соединение с фоновым процессом прервано»). Любой вызов
 * API расширения продлевает жизнь — дёргаем самый дешёвый раз в 20 секунд.
 */
function keepAlive(): () => void {
  const timer = setInterval(() => void chrome.runtime.getPlatformInfo().catch(() => undefined), 20_000);
  return () => clearInterval(timer);
}

async function runCard(
  request: ExplainRequest,
  controller: AbortController,
  post: (message: ServerMessage) => void,
): Promise<void> {
  const settings = await loadSettings().catch(() => DEFAULT_SETTINGS);
  const release = keepAlive();
  try {
    const { fields, cached, model } = await generateCard(request, settings, controller.signal);
    if (controller.signal.aborted) return;
    // Компактный режим показывает это в подвале: видно, стоил ли повтор запроса.
    post({ type: 'meta', provider: settings.provider, model, cached });
    post({ type: 'card', fields });
  } catch (error) {
    if (controller.signal.aborted) return;
    const { message, hint } = describeError(error, settings.provider);
    post(hint ? { type: 'error', message, hint } : { type: 'error', message });
  } finally {
    release();
  }
}

async function run(
  request: ExplainRequest,
  controller: AbortController,
  post: (message: ServerMessage) => void,
): Promise<void> {
  const settings = await loadSettings().catch(() => DEFAULT_SETTINGS);
  const providerId = settings.provider;
  const config = settings.providers[providerId];
  const isFollowUp = (request.turns?.length ?? 0) > 0;
  // Разбор идёт записями по строкам, уточняющий вопрос — обычным текстом.
  const systemPrompt = isFollowUp
    ? composeChatPrompt(settings)
    : composeSystemPrompt(settings, request.scope ?? 'sentence');

  // Кэшируем только первый разбор: уточняющие вопросы уникальны, кэшировать их незачем.
  const key = isFollowUp ? '' : cacheKey(request, settings, systemPrompt);
  if (key && !request.noCache) {
    const cached = await readCache(key);
    if (cached) {
      post({ type: 'meta', provider: providerId, model: cached.model, cached: true });
      post({ type: 'delta', text: cached.text });
      post({ type: 'done' });
      // Поднимаем запись наверх истории: фрагмент только что смотрели.
      void appendHistory({
        selection: request.selection,
        context: request.context,
        answer: cached.text,
        model: cached.model,
        provider: providerId,
        pageTitle: request.pageTitle,
        url: request.url,
      });
      return;
    }
  }

  post({ type: 'meta', provider: providerId, model: config.model });

  const messages = [{ role: 'user' as const, content: buildUserPrompt(request) }, ...(request.turns ?? [])];
  let answer = '';

  // Пословный разбор с подробными пояснениями длиннее сплошного текста: на маленьком
  // лимите последние слова обрывались на середине строки и не доезжали до интерфейса.
  const budget = isFollowUp ? settings : { ...settings, maxTokens: Math.max(settings.maxTokens, 2600) };

  const release = keepAlive();
  let fellBack: string | undefined;
  try {
    const usedModel = await streamWithFallback({
      provider: providerId,
      settings: budget,
      config,
      // Профиль ученика и правила оформления подмешиваются к пользовательскому промпту.
      systemPrompt,
      messages,
      signal: controller.signal,
      onDelta: (text) => {
        answer += text;
        post({ type: 'delta', text });
      },
      onFallback: (model, reason) => {
        fellBack = reason;
        post({ type: 'meta', provider: providerId, model, fallback: true, reason });
      },
    });

    if (controller.signal.aborted) return;
    // Суточный лимит ответившей модели на исходе — предупреждаем заранее, в подвале.
    const usage = providerId === 'gemini' ? await usageNote(usedModel) : undefined;
    if (usage) {
      post({
        type: 'meta',
        provider: providerId,
        model: usedModel,
        ...(fellBack !== undefined ? { fallback: true, reason: fellBack } : {}),
        usage,
      });
    }
    post({ type: 'done' });
    if (key && answer.trim()) {
      void writeCache({ key, text: answer, model: usedModel, provider: providerId });
      void appendHistory({
        selection: request.selection,
        context: request.context,
        answer,
        model: usedModel,
        provider: providerId,
        pageTitle: request.pageTitle,
        url: request.url,
      });
    }
  } catch (error) {
    if (controller.signal.aborted) return; // отмена — не ошибка
    const { message, hint } = describeError(error, providerId);
    post(hint ? { type: 'error', message, hint } : { type: 'error', message });
  } finally {
    release();
  }
}
