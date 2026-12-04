/**
 * Учёт запросов к бесплатному Gemini — чтобы не упираться в лимиты вслепую.
 *
 * Квота у Google своя у каждой модели: запросов в минуту (RPM) и в сутки (RPD).
 * Сутки кончаются в полночь по тихоокеанскому времени — тогда счётчики обнуляются.
 * Наш счёт приблизительный: тот же ключ могут тратить другие программы, а алиас
 * (`gemini-flash-latest`) и полное имя модели Google считает вместе. Поэтому настоящий
 * отказ 429 по-прежнему обрабатывается, а счётчик только помогает его не дожидаться.
 */

export const USAGE_KEY = 'geminiUsage';

export interface ModelUsage {
  /** Запросов за текущие тихоокеанские сутки. */
  day: number;
  /** Время запросов за последнюю минуту, мс. */
  recent: number[];
}

export interface Usage {
  /** Тихоокеанская дата, к которой относятся счётчики, YYYY-MM-DD. */
  date: string;
  models: Record<string, ModelUsage>;
}

export interface Limits {
  rpm: number;
  rpd: number;
}

/**
 * Лимиты бесплатного уровня по семейству модели (как их показывает AI Studio).
 * У неизвестных моделей лимит не угадываем — для них только честный счёт.
 */
export function limitsFor(model: string): Limits | null {
  const name = model.toLowerCase();
  if (!name.startsWith('gemini')) return null;
  if (name.includes('lite')) return { rpm: 15, rpd: 500 };
  if (name.includes('flash')) return { rpm: 5, rpd: 20 };
  return null;
}

/** Текущая дата по тихоокеанскому времени. */
export function pacificDate(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/** Счётчики, приведённые к текущему моменту: прошлые сутки и старше минуты — отброшены. */
export function freshUsage(stored: Usage | undefined, now = Date.now()): Usage {
  const date = pacificDate(new Date(now));
  const models: Record<string, ModelUsage> = {};
  for (const [model, usage] of Object.entries(stored?.models ?? {})) {
    models[model] = {
      day: stored?.date === date ? usage.day : 0,
      recent: usage.recent.filter((time) => now - time < 60_000),
    };
  }
  return { date, models };
}

/** Через сколько часов и минут сбросятся суточные лимиты — для подписи в настройках. */
export function resetIn(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(now);
  const get = (type: string): number => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const left = 24 * 60 - (get('hour') * 60 + get('minute'));
  const hours = Math.floor(left / 60);
  const minutes = left % 60;
  return hours > 0 ? `${hours} ч ${minutes} мин` : `${minutes} мин`;
}
