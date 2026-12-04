import { freshUsage, limitsFor, USAGE_KEY, type Usage } from '../../shared/quota';

/**
 * Счётчик запросов на стороне фона. Хранится в storage.local: переживает и засыпание
 * service worker'а, и перезапуск браузера — суточная квота Google тоже их переживает.
 */

/** Последовательная очередь записей: параллельные запросы не должны затирать друг друга. */
let chain: Promise<unknown> = Promise.resolve();

function locked<T>(task: () => Promise<T>): Promise<T> {
  const next = chain.then(task, task);
  chain = next.catch(() => undefined);
  return next;
}

async function read(): Promise<Usage> {
  try {
    return freshUsage((await chrome.storage.local.get(USAGE_KEY))[USAGE_KEY] as Usage | undefined);
  } catch {
    return freshUsage(undefined);
  }
}

/** Засчитать запрос, который дошёл до модели. */
export function recordRequest(model: string): Promise<void> {
  return locked(async () => {
    const usage = await read();
    const entry = (usage.models[model] ??= { day: 0, recent: [] });
    entry.day += 1;
    entry.recent.push(Date.now());
    try {
      await chrome.storage.local.set({ [USAGE_KEY]: usage });
    } catch {
      /* не записалось — счёт станет чуть оптимистичнее, 429 всё равно поймаем */
    }
  });
}

/** Сколько ждать освобождения минутного лимита, если он уже выбран. */
const SHORT_WAIT = 5_000;

export type Gate = { go: true } | { go: false; reason: 'суточный' | 'минутный' };

/**
 * Можно ли сейчас обращаться к модели, не нарываясь на 429.
 *
 * Если суточный лимит по нашему счёту выбран — пропускаем модель. Если выбран минутный,
 * но окно освободится в пределах пары секунд, тихо ждём: это дешевле, чем отвечать
 * запасной моделью. Последнюю модель цепочки всё равно пробуем — счёт приблизительный.
 */
export async function checkQuota(model: string, signal?: AbortSignal): Promise<Gate> {
  const limits = limitsFor(model);
  if (!limits) return { go: true };
  const usage = (await read()).models[model];
  if (!usage) return { go: true };
  if (usage.day >= limits.rpd) return { go: false, reason: 'суточный' };
  if (usage.recent.length < limits.rpm) return { go: true };

  const oldest = Math.min(...usage.recent.slice(-limits.rpm));
  const wait = oldest + 60_000 - Date.now() + 250;
  if (wait > SHORT_WAIT) return { go: false, reason: 'минутный' };
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, Math.max(0, wait));
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  return { go: true };
}

/** Короткая пометка для подвала, когда суточный лимит модели подходит к концу. */
export async function usageNote(model: string): Promise<string | undefined> {
  const limits = limitsFor(model);
  if (!limits) return undefined;
  const day = (await read()).models[model]?.day ?? 0;
  if (day < limits.rpd * 0.75) return undefined;
  return `${Math.min(day, limits.rpd)}/${limits.rpd} за сутки`;
}
