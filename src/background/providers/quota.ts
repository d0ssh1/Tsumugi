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

/* ------------------- что сказал сам Google: пауза после отказа ------------------- */

const COOLDOWN_KEY = 'modelCooldown';

async function readCooldowns(): Promise<Record<string, number>> {
  try {
    const stored = (await chrome.storage.session.get(COOLDOWN_KEY))[COOLDOWN_KEY] as Record<string, number> | undefined;
    const now = Date.now();
    return Object.fromEntries(Object.entries(stored ?? {}).filter(([, until]) => until > now));
  } catch {
    return {};
  }
}

/**
 * Google отказал по минутному лимиту (или не сказал, по какому) — до названного им
 * срока модель не трогаем. Иначе каждый следующий разбор снова тратил бы время на
 * заведомый отказ, прежде чем перейти к запасной.
 */
export function rememberCooldown(model: string, seconds: number | undefined): Promise<void> {
  return locked(async () => {
    const current = await readCooldowns();
    current[model] = Date.now() + Math.min(Math.max(seconds ?? 30, 1), 120) * 1000;
    try {
      await chrome.storage.session.set({ [COOLDOWN_KEY]: current });
    } catch {
      /* не запомнилось — один лишний отказ, не больше */
    }
  });
}

/**
 * Google сказал, что суточный лимит выбран: подтягиваем наш счёт к правде. Тогда и
 * строка расхода в настройках не будет показывать «12/20», когда на деле 20 из 20.
 */
export function syncExhausted(model: string): Promise<void> {
  const limits = limitsFor(model);
  if (!limits) return Promise.resolve();
  return locked(async () => {
    const usage = await read();
    const entry = (usage.models[model] ??= { day: 0, recent: [] });
    entry.day = Math.max(entry.day, limits.rpd);
    try {
      await chrome.storage.local.set({ [USAGE_KEY]: usage });
    } catch {
      /* счёт останется прежним — модель всё равно отложена до сброса */
    }
  });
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
const SHORT_WAIT = 2_000;

export type Gate = { go: true } | { go: false; reason: 'суточный' | 'минутный' };

/**
 * Можно ли сейчас обращаться к модели, не нарываясь на 429.
 *
 * Если суточный лимит по нашему счёту выбран — пропускаем модель. Если выбран минутный,
 * но окно освободится в пределах двух секунд, тихо ждём: это дешевле, чем отвечать
 * запасной моделью. Последнюю модель цепочки всё равно пробуем — счёт приблизительный.
 */
export async function checkQuota(model: string, signal?: AbortSignal): Promise<Gate> {
  // Сначала то, что сказал сам Google: его отказ точнее нашего счёта.
  const cooldown = (await readCooldowns())[model];
  let wait = cooldown ? cooldown - Date.now() : 0;

  const limits = limitsFor(model);
  const usage = limits ? (await read()).models[model] : undefined;
  if (limits && usage) {
    if (usage.day >= limits.rpd) return { go: false, reason: 'суточный' };
    if (usage.recent.length >= limits.rpm) {
      const oldest = Math.min(...usage.recent.slice(-limits.rpm));
      wait = Math.max(wait, oldest + 60_000 - Date.now() + 250);
    }
  }
  if (wait <= 0) return { go: true };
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
