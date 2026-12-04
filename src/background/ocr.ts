import { ApiError, assertOk, isRetryable } from './providers/errors';
import { markExhausted, modelOrder } from './providers/fallback';
import { checkQuota, recordRequest } from './providers/quota';
import { joinUrl, parseJson } from './providers/stream';
import type { Settings } from '../types';

/**
 * Распознавание вшитых субтитров по кадру видео.
 *
 * Читает Flash Lite: с японским текстом на картинке она справляется отлично, а её
 * бесплатная квота (500 запросов в сутки) на порядок больше, чем у Flash. Сам разбор
 * потом идёт обычным путём, основной моделью.
 */
const OCR_MODEL = 'gemini-flash-lite-latest';

const OCR_PROMPT = `На картинке — нижняя часть кадра видео с японскими субтитрами, вшитыми в изображение.
Выпиши текст субтитров построчно, ровно как он написан: те же знаки, та же разбивка на строки, те же знаки препинания.
Не добавляй ничего от себя и ничего не исправляй. Английские слова в субтитрах бывают — их выписывай латиницей как есть, а японские знаки латиницей не заменяй.
Не выписывай: фуригану (мелкие чтения над кандзи), логотипы и водяные знаки, надписи на предметах и одежде, элементы интерфейса.
Если субтитров на картинке нет, верни пустой список.`;

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>;
  promptFeedback?: { blockReason?: string };
}

async function recognize(settings: Settings, model: string, base64: string, mime: string): Promise<string[]> {
  const config = settings.providers.gemini;
  const url = joinUrl(config.baseUrl, `models/${encodeURIComponent(model)}:generateContent`);

  const send = (thinking: Record<string, unknown> | null): Promise<Response> =>
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.apiKey },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ inlineData: { mimeType: mime, data: base64 } }, { text: OCR_PROMPT }] }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 1024,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: { lines: { type: 'ARRAY', items: { type: 'STRING' } } },
            required: ['lines'],
          },
          ...(thinking ? { thinkingConfig: thinking } : {}),
        },
      }),
    });

  // Как и в разборе: «мышление» на чтение текста не нужно, а параметр у поколений разный.
  let response!: Response;
  for (const thinking of [{ thinkingLevel: 'low' }, { thinkingBudget: 0 }, null]) {
    response = await send(thinking);
    if (response.status !== 400 && response.status !== 429) void recordRequest(model);
    if (response.status !== 400) break;
  }
  await assertOk(response, 'gemini');

  const data = (await response.json()) as GeminiResponse;
  if (data.promptFeedback?.blockReason) {
    throw new ApiError(`Gemini не стал читать кадр (${data.promptFeedback.blockReason}).`);
  }
  const text = (data.candidates?.[0]?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? '')
    .join('');
  const parsed = parseJson<{ lines?: unknown }>(text);
  const lines = Array.isArray(parsed?.lines) ? parsed.lines : [];
  return lines
    .filter((line): line is string => typeof line === 'string')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/**
 * Строки субтитров с картинки. На лимите пробует следующие модели цепочки.
 * @param better перечитать моделью посильнее: начинаем с основной, а не с Lite.
 */
export async function ocrFrame(
  settings: Settings,
  dataUrl: string,
  better = false,
): Promise<{ lines: string[]; model: string }> {
  if (settings.provider !== 'gemini') {
    throw new ApiError(
      'Распознавание кадра пока работает только с Google Gemini.',
      'Выберите провайдера Gemini в настройках расширения.',
    );
  }
  const config = settings.providers.gemini;
  if (!config.apiKey) throw new ApiError('Не указан API-ключ Gemini.', 'Вставьте ключ в настройках расширения.');

  const match = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl);
  if (!match) throw new ApiError('Не удалось прочитать кадр.');
  const [, mime = 'image/jpeg', base64 = ''] = match;

  const { order } = better
    ? await modelOrder(config.model, `${config.fallbackModel},${OCR_MODEL}`)
    : await modelOrder(OCR_MODEL, `${config.fallbackModel},${config.model}`);
  let lastError: unknown;
  for (const [index, model] of order.entries()) {
    // По нашему счёту лимит модели выбран — сразу к следующей, не тратя запрос на отказ.
    if (index < order.length - 1) {
      const gate = await checkQuota(model);
      if (!gate.go) {
        if (gate.reason === 'суточный') void markExhausted(model);
        continue;
      }
    }
    try {
      return { lines: await recognize(settings, model, base64, mime), model };
    } catch (error) {
      lastError = error;
      if (error instanceof ApiError && error.status === 429 && error.quota === 'суточный') void markExhausted(model);
      if (!isRetryable(error)) throw error;
    }
  }
  throw lastError;
}
