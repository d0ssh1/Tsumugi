import { loadSettings } from '../shared/settings';
import {
  SUBS_PORT,
  type SubsChunk,
  type SubsClientMessage,
  type SubsMeta,
  type SubsPhrase,
  type SubsServerMessage,
} from '../shared/subtitle-fix';
import { ApiError, assertOk, isRetryable } from './providers/errors';
import { describeError } from './providers';
import { learnFromRefusal, markExhausted, modelOrder } from './providers/fallback';
import { checkQuota, recordRequest } from './providers/quota';
import { joinUrl, parseJson } from './providers/stream';
import type { Settings } from '../types';

/**
 * Исправление субтитров: Gemini слушает отрывок видео прямо по ссылке YouTube и
 * переписывает текст строк дорожки.
 *
 * Видео Google забирает сам — расширению не нужно ни скачивать его, ни проигрывать.
 * Кадры для этой задачи не нужны, поэтому их берётся очень мало (раз в 10 секунд,
 * в низком разрешении): почти весь счёт токенов — это звук, 32 токена в секунду.
 */

/** Кадров в секунду: модели хватает звука, кадры нужны разве что для надписей. */
const FPS = 0.1;

function clock(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(s).padStart(2, '0')}`;
}

const SYSTEM = `Ты расшифровываешь японскую речь из видео для изучающих японский.
Тебе дают отрывок видео и автоматические субтитры YouTube к нему. Автосубтитры часто ошибаются: путают слова на слух, коверкают имена и названия, не ставят знаков препинания. Бывает сбито и их время: кусок текста появляется разом раньше или позже, чем его говорят, а потом строк нет совсем.
Твоя задача — послушать звук и записать, что на самом деле сказано и когда. Автосубтитры — только подсказка; главное — звук.

Как писать текст:
- Ровно то, что произносится, без пересказа, сокращений и перевода. Ничего не добавляй от себя.
- Обычная японская орфография: кандзи там, где их обычно пишут, кана там, где пишут каной. Без пробелов между японскими словами.
- Знаки препинания: 、 。 ？ ！ — как в аккуратных японских субтитрах.
- Слова-паразиты и междометия (えー, あの, まあ) оставляй, если они отчётливо звучат.
- Имена, названия каналов и иностранные слова пиши так, как они написаны в названии и описании видео (например, латиницей), если они там есть.
- Если в строках только музыка или шум без речи — не выдавай для них фразу.

Как разбивать:
- Фраза — законченное предложение или его естественная часть до паузы, не длиннее примерно 40 знаков. Длинное предложение дели на части по паузам, после запятой.
- У каждой фразы start и end — когда она начинает и перестаёт звучать, в секундах от начала ВСЕГО видео (не отрывка), с десятыми долями. Определяй время по звуку.
- Фразы идут по порядку и не перекрываются.
- Только речь внутри отрывка. Фразу, оборванную на границе отрывка, записывай только ту её часть, что звучит внутри.`;

function userPrompt(meta: SubsMeta, chunk: SubsChunk): string {
  const lines = chunk.lines.map((line) => `[${line.start.toFixed(1)}] ${line.text}`).join('\n');
  return `Видео: «${meta.title}»${meta.channel ? `, канал «${meta.channel}»` : ''}.
${meta.description ? `Начало описания:\n${meta.description}\n` : ''}
Отрывок видео — с ${clock(chunk.start)} по ${clock(chunk.end)}, то есть с ${chunk.start.toFixed(1)} по ${chunk.end.toFixed(1)} секунды от начала видео.

Автосубтитры этого отрывка (время начала в секундах от начала видео, текст):
${lines || '(автосубтитров здесь нет)'}

Верни фразы для всего отрывка.`;
}

interface GeminiResponse {
  candidates?: Array<{ content?: { parts?: Array<{ text?: string; thought?: boolean }> }; finishReason?: string }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; totalTokenCount?: number };
}

/**
 * Варианты запроса — от самого экономного к самому простому. Поколения Gemini по-разному
 * принимают параметры «мышления» и видео; на незнакомый параметр приходит 400 без
 * генерации, и тогда пробуем следующий вариант.
 */
const VARIANTS: Array<{ thinking: Record<string, unknown> | null; lean: boolean }> = [
  { thinking: { thinkingLevel: 'low' }, lean: true },
  { thinking: { thinkingBudget: 0 }, lean: true },
  { thinking: null, lean: true },
  { thinking: null, lean: false },
];

async function fixChunk(
  settings: Settings,
  model: string,
  meta: SubsMeta,
  chunk: SubsChunk,
  signal: AbortSignal,
): Promise<{ phrases: SubsPhrase[]; tokens?: number }> {
  const config = settings.providers.gemini;
  const url = joinUrl(config.baseUrl, `models/${encodeURIComponent(model)}:generateContent`);

  const send = (variant: (typeof VARIANTS)[number]): Promise<Response> =>
    fetch(url, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': config.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [
          {
            role: 'user',
            parts: [
              {
                fileData: { fileUri: `https://www.youtube.com/watch?v=${meta.videoId}` },
                videoMetadata: {
                  startOffset: `${Math.floor(chunk.start)}s`,
                  endOffset: `${Math.ceil(chunk.end)}s`,
                  ...(variant.lean ? { fps: FPS } : {}),
                },
              },
              { text: userPrompt(meta, chunk) },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 16384,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              phrases: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    start: { type: 'NUMBER' },
                    end: { type: 'NUMBER' },
                    text: { type: 'STRING' },
                  },
                  required: ['start', 'end', 'text'],
                },
              },
            },
            required: ['phrases'],
          },
          ...(variant.lean ? { mediaResolution: 'MEDIA_RESOLUTION_LOW' } : {}),
          ...(variant.thinking ? { thinkingConfig: variant.thinking } : {}),
        },
      }),
    });

  let response!: Response;
  for (const variant of VARIANTS) {
    response = await send(variant);
    if (response.status !== 400 && response.status !== 429) void recordRequest(model);
    if (response.status !== 400) break;
    // Видео недоступно — это не про параметры, перебирать незачем.
    const body = await response.clone().text().catch(() => '');
    if (/fetch|url|video|unavailable|private/i.test(body) && !/Unknown name|Invalid JSON payload|not supported/i.test(body)) {
      throw new ApiError(
        'Gemini не смог открыть это видео.',
        'Получается только с публичными видео YouTube: скрытые по ссылке, приватные и с ограничением по возрасту Google не отдаёт.',
      );
    }
  }
  await assertOk(response, 'gemini');

  const data = (await response.json()) as GeminiResponse;
  if (data.promptFeedback?.blockReason) {
    throw new ApiError(`Gemini не стал обрабатывать видео (${data.promptFeedback.blockReason}).`);
  }
  const text = (data.candidates?.[0]?.content?.parts ?? [])
    .filter((part) => !part.thought)
    .map((part) => part.text ?? '')
    .join('');
  const parsed = parseJson<{ phrases?: unknown }>(text);
  if (!parsed || !Array.isArray(parsed.phrases)) {
    const reason = data.candidates?.[0]?.finishReason;
    throw new ApiError(`Gemini вернул непонятный ответ${reason && reason !== 'STOP' ? ` (${reason})` : ''}.`);
  }
  const tokens = data.usageMetadata?.totalTokenCount;
  return { phrases: validPhrases(parsed.phrases), ...(tokens ? { tokens } : {}) };
}

/**
 * Фразы с осмысленным временем, по порядку. Насколько время точное, здесь не решить:
 * его сверяют с автосубтитрами на странице (content/subs-align.ts).
 */
export function validPhrases(raw: unknown[]): SubsPhrase[] {
  const phrases: SubsPhrase[] = [];
  for (const item of raw) {
    const phrase = item as { start?: unknown; end?: unknown; text?: unknown };
    const start = Number(phrase.start);
    const end = Number(phrase.end);
    const text = typeof phrase.text === 'string' ? phrase.text.replace(/\s+/g, ' ').trim() : '';
    if (!Number.isFinite(start) || start < 0 || !text) continue;
    phrases.push({ start, end: Number.isFinite(end) && end > start ? end : start + Math.max(1, text.length / 8), text });
  }
  return phrases.sort((a, b) => a.start - b.start);
}

/** Один кусок с перебором моделей цепочки — как у распознавания кадра. */
async function fixWithFallback(
  settings: Settings,
  meta: SubsMeta,
  chunk: SubsChunk,
  signal: AbortSignal,
): Promise<{ phrases: SubsPhrase[]; model: string; tokens?: number }> {
  const config = settings.providers.gemini;
  const { order } = await modelOrder(config.model, config.fallbackModel);
  let lastError: unknown;
  for (const [index, model] of order.entries()) {
    if (index < order.length - 1) {
      const gate = await checkQuota(model, signal);
      if (!gate.go) {
        if (gate.reason === 'суточный') void markExhausted(model);
        continue;
      }
    }
    try {
      return { ...(await fixChunk(settings, model, meta, chunk, signal)), model };
    } catch (error) {
      if (signal.aborted) throw error;
      lastError = error;
      learnFromRefusal(model, error);
      if (!isRetryable(error)) throw error;
    }
  }
  throw lastError;
}

export function watchSubtitleFix(): void {
  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== SUBS_PORT) return;
    const controller = new AbortController();
    let alive = true;
    const post = (message: SubsServerMessage): void => {
      if (!alive) return;
      try {
        port.postMessage(message);
      } catch {
        alive = false;
        controller.abort();
      }
    };
    port.onDisconnect.addListener(() => {
      alive = false;
      controller.abort();
    });
    port.onMessage.addListener((raw) => {
      const message = raw as SubsClientMessage;
      if (message.type === 'abort') controller.abort();
      else if (message.type === 'fix') void run(message.meta, message.chunks, controller.signal, post);
    });
  });
}

async function run(
  meta: SubsMeta,
  chunks: SubsChunk[],
  signal: AbortSignal,
  post: (message: SubsServerMessage) => void,
): Promise<void> {
  // Ожидание ответа событием расширения не считается — без этого фон засыпает посреди куска.
  const timer = setInterval(() => void chrome.runtime.getPlatformInfo().catch(() => undefined), 20_000);
  try {
    const settings = await loadSettings();
    if (settings.provider !== 'gemini' || !settings.providers.gemini.apiKey) {
      post({
        type: 'error',
        message: 'Исправление субтитров работает только с Google Gemini.',
        hint: 'Выберите Gemini и вставьте ключ в настройках расширения.',
      });
      return;
    }
    let failures = 0;
    for (const chunk of chunks) {
      if (signal.aborted) return;
      try {
        const result = await fixWithFallback(settings, meta, chunk, signal);
        post({
          type: 'chunk',
          index: chunk.index,
          phrases: result.phrases,
          model: result.model,
          ...(result.tokens ? { tokens: result.tokens } : {}),
        });
      } catch (error) {
        if (signal.aborted) return;
        const { message, hint } = describeError(error, 'gemini');
        // Неверный ключ или исчерпанная квота не пройдут и на следующем куске.
        failures += 1;
        if (!isRetryable(error) || failures >= 2) {
          post({ type: 'error', message, ...(hint ? { hint } : {}) });
          return;
        }
        post({ type: 'chunk-error', index: chunk.index, message });
      }
    }
    post({ type: 'done' });
  } finally {
    clearInterval(timer);
  }
}

