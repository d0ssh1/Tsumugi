import type { Settings } from '../types';

/**
 * Отчёт для отладки: что происходило до того, как что-то пошло не так.
 *
 * Журнал — короткая память о событиях расширения на этой странице: пришла дорожка,
 * сменились строки, открыли разбор, модель ответила ошибкой. Живёт только в памяти
 * вкладки и никуда не отправляется. По кнопке он вместе со снимком состояния
 * сохраняется файлом на компьютер — дальше им распоряжается сам пользователь.
 *
 * Ключей API и заметки о себе в отчёте нет: настройки переписываются по списку, а не
 * копируются целиком, поэтому новое секретное поле в отчёт само не попадёт.
 */

const LIMIT = 400;

export interface DebugEvent {
  /** Время по часам, чтобы сопоставить с рассказом «это было только что». */
  at: string;
  /** Место в видео, секунды. */
  video?: number;
  what: string;
  data?: unknown;
}

export const DEBUG_MESSAGE = 'tsumugi:debug';
/** snapshot — страница, log — журнал боковой панели. */
export type DebugRequest = { type: typeof DEBUG_MESSAGE; op: 'snapshot' | 'log' };

export type DebugReport = Record<string, unknown>;

const events: DebugEvent[] = [];

export function logEvent(what: string, data?: unknown): void {
  const time = document.querySelector('video')?.currentTime;
  events.push({
    at: new Date().toISOString(),
    ...(time !== undefined ? { video: round(time) } : {}),
    what,
    ...(data !== undefined ? { data } : {}),
  });
  if (events.length > LIMIT) events.splice(0, events.length - LIMIT);
}

export function eventLog(): DebugEvent[] {
  return [...events];
}

export function round(value: number, digits = 2): number {
  return Number(value.toFixed(digits));
}

/** Необработанные ошибки нашего кода; ошибки самой страницы нас не касаются. */
export function watchErrors(): void {
  let own = '';
  try {
    own = chrome.runtime.getURL('');
  } catch {
    return;
  }
  window.addEventListener('error', (event) => {
    if (event.filename?.startsWith(own)) logEvent('ошибка кода', { message: event.message, stack: String((event.error as Error | null)?.stack ?? '').slice(0, 1200) });
  });
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason as Error | undefined;
    if (String(reason?.stack ?? '').includes(own)) logEvent('ошибка кода', { message: reason?.message, stack: String(reason?.stack).slice(0, 1200) });
  });
}

export function safeSettings(settings: Settings): Record<string, unknown> {
  const provider = settings.providers[settings.provider];
  return {
    provider: settings.provider,
    model: provider?.model,
    fallbackModel: provider?.fallbackModel,
    hasKey: Boolean(provider?.apiKey),
    promptLength: settings.systemPrompt.length,
    temperature: settings.temperature,
    maxTokens: settings.maxTokens,
    triggerOnSelection: settings.triggerOnSelection,
    japaneseOnly: settings.japaneseOnly,
    hideTranslation: settings.hideTranslation,
    youtubeCopyCaptions: settings.youtubeCopyCaptions,
    contextMode: settings.contextMode,
    hotkey: settings.hotkey,
    ocrHotkey: settings.ocrHotkey,
    skipHotkey: settings.skipHotkey,
    captionLines: settings.captionLines,
    animeLines: settings.animeLines,
    captionAhead: settings.captionAhead,
    captionSeek: settings.captionSeek,
    disableGeminiThinking: settings.disableGeminiThinking,
    theme: settings.theme,
    layout: settings.layout,
    fontSize: settings.fontSize,
    level: settings.level,
    anki: {
      enabled: settings.anki.enabled,
      model: settings.anki.model,
      keepFilledFields: settings.anki.keepFilledFields,
      wordAudio: settings.anki.wordAudio,
      sentenceAudio: settings.anki.sentenceAudio,
    },
  };
}

/** Адрес без лишнего: в параметрах чужих сайтов бывают личные метки и токены. */
export function safeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const video = /(^|\.)youtube(-nocookie)?\.com$/.test(parsed.hostname) ? parsed.searchParams.get('v') : null;
    return `${parsed.origin}${parsed.pathname}${video ? `?v=${video}` : ''}`;
  } catch {
    return '';
  }
}

/** Журнал боковой панели Chrome — она живёт отдельной страницей. Закрыта — пусто. */
export async function sidePanelLog(): Promise<DebugEvent[]> {
  try {
    const answer = await Promise.race([
      chrome.runtime.sendMessage<DebugRequest, DebugEvent[] | undefined>({ type: DEBUG_MESSAGE, op: 'log' }),
      new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), 700)),
    ]);
    return Array.isArray(answer) ? answer : [];
  } catch {
    return [];
  }
}

/** Сохранить отчёт файлом в загрузки. Возвращает имя файла. */
export function saveReport(report: DebugReport): string {
  const two = (value: number): string => String(value).padStart(2, '0');
  const now = new Date();
  const stamp = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`;
  const name = `tsumugi-debug-${stamp}.json`;
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 1)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 10000);
  return name;
}
