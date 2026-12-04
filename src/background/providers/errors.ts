import type { ProviderId } from '../../types';
import { PROVIDERS } from '../../shared/settings';

/** Ошибка с человекочитаемым текстом и подсказкой, что делать. */
export class ApiError extends Error {
  readonly hint: string | undefined;
  /** HTTP-код, если ошибка пришла от API: по нему решаем, пробовать ли запасную модель. */
  readonly status: number | undefined;
  /** Какой лимит кончился, если API это сказал: «суточный», «в минуту». */
  readonly quota: string | undefined;
  /** Через сколько секунд Google разрешил повторить (retryDelay из ответа 429). */
  readonly retryAfter: number | undefined;

  constructor(message: string, hint?: string, status?: number, quota?: string, retryAfter?: number) {
    super(message);
    this.name = 'ApiError';
    this.hint = hint;
    this.status = status;
    this.quota = quota;
    this.retryAfter = retryAfter;
  }
}

/**
 * Gemini в ответе 429 называет исчерпанную квоту (…PerDay… или …PerMinute…) и когда
 * повторить. Суточный лимит не пройдёт за минуту, и это стоит сказать прямо.
 */
function quotaOf(body: string): { kind?: string; retry?: string } {
  const kind = /PerDay/i.test(body) ? 'суточный' : /PerMinute/i.test(body) ? 'в минуту' : undefined;
  const retry = /"retryDelay"\s*:\s*"(\d+)(?:\.\d+)?s"/.exec(body)?.[1];
  return { kind, retry };
}

/** Стоит ли повторить запрос другой моделью: лимиты и временные сбои сервиса. */
export function isRetryable(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 429 || error.status === 503 || error.status === 500);
}

/** Достаёт текст ошибки из типовых JSON-обёрток разных провайдеров. */
export function extractApiMessage(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return '';
  try {
    const json: unknown = JSON.parse(trimmed);
    const seen = new Set<unknown>();
    const walk = (node: unknown, depth: number): string => {
      if (depth > 4 || node === null || typeof node !== 'object' || seen.has(node)) return '';
      seen.add(node);
      const record = node as Record<string, unknown>;
      if (typeof record['message'] === 'string') return record['message'];
      if (typeof record['error'] === 'string') return record['error'];
      for (const key of ['error', 'detail', 'details', 'data']) {
        const found = walk(record[key], depth + 1);
        if (found) return found;
      }
      return '';
    };
    const message = walk(json, 0);
    if (message) return message;
  } catch {
    /* тело не JSON — вернём как есть ниже */
  }
  return trimmed.slice(0, 300);
}

/** Бросает ApiError с понятным сообщением, если ответ не 2xx. */
export async function assertOk(response: Response, provider: ProviderId): Promise<void> {
  if (response.ok && response.body) return;

  if (response.ok && !response.body) {
    throw new ApiError('Сервер вернул пустой ответ без потока данных.', 'Проверьте, что модель поддерживает streaming.');
  }

  const raw = await response.text().catch(() => '');
  const detail = extractApiMessage(raw);
  const label = PROVIDERS[provider].label;

  switch (response.status) {
    case 400:
      throw new ApiError(
        `${label}: некорректный запрос (400).${detail ? ` ${detail}` : ''}`,
        'Обычно это неверное имя модели или недопустимые параметры генерации.',
      );
    case 401:
      throw new ApiError(
        `${label}: ключ не принят (401).${detail ? ` ${detail}` : ''}`,
        'Откройте настройки расширения и проверьте API-ключ.',
      );
    case 403:
      throw new ApiError(
        `${label}: доступ запрещён (403).${detail ? ` ${detail}` : ''}`,
        'Ключ может быть отозван, ограничен по IP/домену или не иметь доступа к этой модели.',
      );
    case 404:
      throw new ApiError(
        `${label}: эндпоинт или модель не найдены (404).${detail ? ` ${detail}` : ''}`,
        'Проверьте базовый URL и точное имя модели в настройках.',
      );
    case 413:
      throw new ApiError(`${label}: слишком большой запрос (413).`, 'Выделите фрагмент покороче или уменьшите контекст до «предложения».');
    case 429: {
      const { kind, retry } = quotaOf(raw);
      const which = kind ? ` ${kind}` : '';
      const wait = kind === 'суточный' ? ' Суточный лимит Google сбрасывает в полночь по тихоокеанскому времени.' : retry ? ` Повторить можно через ${retry} с.` : '';
      throw new ApiError(
        `${label}: исчерпан${which} лимит запросов (429).`,
        `Квота считается отдельно для каждой модели — укажите запасную модель в настройках или подождите сброса.${wait}`,
        429,
        kind,
        retry ? Number(retry) : undefined,
      );
    }
    case 500:
    case 502:
    case 503:
    case 504:
      throw new ApiError(
        `${label}: сбой на стороне сервиса (${response.status}).${detail ? ` ${detail}` : ''}`,
        'Попробуйте повторить запрос через несколько секунд.',
        response.status,
      );
    default:
      throw new ApiError(
        `${label}: ошибка ${response.status}.${detail ? ` ${detail}` : ''}`,
        undefined,
        response.status,
      );
  }
}

/** Приводит любое исключение (сеть, CORS, abort) к паре «сообщение + подсказка». */
export function describeError(error: unknown, provider: ProviderId): { message: string; hint?: string } {
  if (error instanceof ApiError) {
    return error.hint ? { message: error.message, hint: error.hint } : { message: error.message };
  }

  if (error instanceof DOMException && error.name === 'AbortError') {
    return { message: 'Запрос отменён.' };
  }

  if (error instanceof TypeError) {
    // fetch бросает TypeError на сетевых сбоях, DNS, отказе TLS и CORS.
    if (provider === 'ollama') {
      return {
        message: 'Не удалось подключиться к локальному Ollama.',
        hint: 'Запустите `ollama serve` и разрешите расширению доступ: OLLAMA_ORIGINS=chrome-extension://*',
      };
    }
    return {
      message: 'Сеть недоступна или запрос заблокирован.',
      hint: 'Проверьте интернет, VPN/прокси и корректность базового URL в настройках.',
    };
  }

  return { message: error instanceof Error ? error.message : String(error) };
}
