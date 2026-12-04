import type { ProviderId } from '../../types';
import { ApiError, isRetryable } from './errors';
import { getProviderStream } from './index';
import { checkQuota, rememberCooldown, syncExhausted } from './quota';
import type { StreamParams } from './types';

export interface FallbackParams extends StreamParams {
  provider: ProviderId;
  /** Сообщить, что дальше отвечает запасная модель, — чтобы подпись в подвале не врала. */
  onFallback?: (model: string, reason: string) => void;
}

/** Запасные модели через запятую: у бесплатного Gemini квота своя у каждой модели. */
export function fallbackList(value: string): string[] {
  return value
    .split(/[,\s]+/)
    .map((model) => model.trim())
    .filter(Boolean);
}

/* ---------------------- модели с исчерпанным суточным лимитом ---------------------- */

const EXHAUSTED_KEY = 'exhaustedModels';

/** Миллисекунды до полуночи по тихоокеанскому времени — тогда Google сбрасывает суточные квоты. */
function untilPacificMidnight(now = new Date()): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const passed = get('hour') * 3600 + get('minute') * 60 + get('second');
  return (24 * 3600 - passed) * 1000;
}

async function readExhausted(): Promise<Record<string, number>> {
  try {
    const stored = (await chrome.storage.session.get(EXHAUSTED_KEY))[EXHAUSTED_KEY] as Record<string, number> | undefined;
    const now = Date.now();
    return Object.fromEntries(Object.entries(stored ?? {}).filter(([, until]) => until > now));
  } catch {
    return {};
  }
}

/**
 * Запоминаем модель, у которой кончился суточный лимит, до его сброса. Без этого каждый
 * разбор сначала получал отказ от неё и только потом шёл к запасной. Память — на сессию
 * браузера: service worker засыпает, а storage.session переживает его перезапуски.
 */
export async function markExhausted(model: string): Promise<void> {
  try {
    const current = await readExhausted();
    current[model] = Date.now() + untilPacificMidnight();
    await chrome.storage.session.set({ [EXHAUSTED_KEY]: current });
  } catch {
    /* не запомнилось — просто ещё раз получим отказ */
  }
}

/**
 * Порядок моделей: основная, затем запасные. Модели с исчерпанным суточным лимитом
 * уходят в конец — их пробуем, только если остальные тоже не ответили.
 */
export async function modelOrder(main: string, fallbacks: string): Promise<{ order: string[]; skipped: string[] }> {
  const all = [...new Set([main, ...fallbackList(fallbacks)].filter(Boolean))];
  const exhausted = await readExhausted();
  const fresh = all.filter((model) => !(model in exhausted));
  const tired = all.filter((model) => model in exhausted);
  return { order: [...fresh, ...tired], skipped: tired };
}

/**
 * Запоминаем, что ответил Google на отказ, — чтобы следующий запрос не спрашивал
 * заведомо занятую модель. Суточный лимит — до полуночи по тихоокеанскому времени,
 * минутный — на названный им срок.
 */
export function learnFromRefusal(model: string, error: unknown): void {
  if (!(error instanceof ApiError) || error.status !== 429) return;
  if (error.quota === 'суточный') {
    void markExhausted(model);
    void syncExhausted(model);
  } else {
    void rememberCooldown(model, error.retryAfter);
  }
}

function reasonOf(error: unknown): string {
  const status = error instanceof ApiError ? error.status : undefined;
  if (status === 429) {
    const quota = error instanceof ApiError ? error.quota : undefined;
    return quota ? `${quota} лимит основной` : 'лимит основной';
  }
  if (status === 503) return 'основная перегружена';
  return 'сбой основной';
}

/**
 * Поток с цепочкой запасных моделей.
 *
 * Квота считается для каждой модели отдельно, поэтому на 429 и сбоях сервиса следующая
 * модель обычно ещё жива. Переключаемся, только если предыдущая не успела напечатать
 * ни символа: склеивать два разных ответа нельзя.
 *
 * @returns модель, которая в итоге ответила
 */
export async function streamWithFallback(params: FallbackParams): Promise<string> {
  const { provider, config, signal, onDelta, onFallback } = params;
  const stream = getProviderStream(provider);
  const { order, skipped } = await modelOrder(config.model, config.fallbackModel);
  let received = false;

  const run = (model: string): Promise<void> =>
    stream({
      ...params,
      config: { ...config, model },
      onDelta: (text) => {
        received = true;
        onDelta(text);
      },
    });

  // Основная модель отложена до сброса лимита — честно говорим, почему отвечает другая.
  let reason = skipped.includes(config.model) ? 'суточный лимит основной' : '';
  let lastError: unknown;

  for (const [index, model] of order.entries()) {
    // Бесплатный Gemini: если по счётчику лимит модели уже выбран, не тратим запрос
    // на заведомый отказ. Последнюю модель цепочки пробуем всё равно.
    if (provider === 'gemini' && index < order.length - 1) {
      const gate = await checkQuota(model, signal);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (!gate.go) {
        if (gate.reason === 'суточный') void markExhausted(model);
        if (!reason && model === config.model) reason = `${gate.reason} лимит основной`;
        continue;
      }
    }
    if (model !== config.model && (index > 0 || reason)) onFallback?.(model, reason || 'сбой основной');
    try {
      await run(model);
      return model;
    } catch (error) {
      lastError = error;
      learnFromRefusal(model, error);
      const canContinue = isRetryable(error) && !received && !signal.aborted && index < order.length - 1;
      if (!canContinue) throw error;
      if (!reason) reason = reasonOf(error);
    }
  }
  throw lastError;
}
