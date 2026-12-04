import { ApiError, assertOk } from './errors';
import { recordRequest } from './quota';
import { iterateSse, joinUrl, parseJson } from './stream';
import type { StreamFn } from './types';

interface GeminiChunk {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean }> };
    finishReason?: string;
  }>;
  promptFeedback?: { blockReason?: string };
  error?: { message?: string };
}

/**
 * Как у модели выключается «мышление».
 *
 * Названия параметров у Gemini разошлись по поколениям: модели 3.x принимают
 * `thinkingLevel`, модели 2.x — `thinkingBudget: 0`, и каждая отвечает 400 на чужой
 * параметр. Угадывать по имени модели нельзя — именно на этом всё и сломалось:
 * Google переставил алиас `*-latest` на новое поколение, имя осталось прежним,
 * параметр стал другим, и быстрый режим молча перестал работать. Время до первого
 * токена при этом выросло втрое (замер: 6272 мс против 2008 мс на одной модели).
 *
 * Поэтому способ подбирается запросом и запоминается: 400 на параметр приходит без
 * генерации, стоит доли секунды и случается один раз на модель.
 */
type FastMode = 'level' | 'budget' | 'off';

/** Порядок перебора: сначала то, что принимают актуальные поколения. */
const FAST_ORDER: FastMode[] = ['level', 'budget', 'off'];

const learned = new Map<string, FastMode>();

export const streamGemini: StreamFn = async ({ config, settings, systemPrompt, messages, signal, onDelta }) => {
  if (!config.apiKey) {
    throw new ApiError('Не указан API-ключ.', 'Получите ключ в Google AI Studio и вставьте его в настройках.');
  }

  const url = `${joinUrl(config.baseUrl, `models/${encodeURIComponent(config.model)}:streamGenerateContent`)}?alt=sse`;

  const request = (mode: FastMode): Promise<Response> => {
    const generationConfig: Record<string, unknown> = {
      temperature: settings.temperature,
      maxOutputTokens: settings.maxTokens,
    };
    // «none» ни одна модель не принимает, минимум — «low»; у 2.x минимум это бюджет 0.
    if (mode === 'level') generationConfig['thinkingConfig'] = { thinkingLevel: 'low' };
    else if (mode === 'budget') generationConfig['thinkingConfig'] = { thinkingBudget: 0 };

    return fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.apiKey,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        // У Gemini роль ассистента называется model.
        contents: messages.map((message) => ({
          role: message.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: message.content }],
        })),
        generationConfig,
      }),
    });
  };

  const fast = settings.disableGeminiThinking;
  // Запомненный способ идёт первым, остальные остаются в запасе: поколение под
  // алиасом может смениться в любой момент, и подбор обязан пережить это сам.
  const remembered = fast ? learned.get(config.model) : undefined;
  const queue: FastMode[] = !fast
    ? ['off']
    : remembered
      ? [remembered, ...FAST_ORDER.filter((mode) => mode !== remembered)]
      : FAST_ORDER;

  let response!: Response;
  for (const mode of queue) {
    response = await request(mode);
    // 400 на параметр и 429 квоту не тратят; всё остальное дошло до модели.
    if (response.status !== 400 && response.status !== 429) void recordRequest(config.model);
    if (response.ok) {
      if (fast) learned.set(config.model, mode);
      break;
    }
    // 400 означает «такой параметр модель не принимает»; остальное — настоящая ошибка,
    // и перебирать дальше нельзя: лимит или неверный ключ от смены параметра не пройдут.
    if (response.status !== 400) break;
  }

  await assertOk(response, 'gemini');

  let received = false;

  for await (const { data } of iterateSse(response.body!)) {
    const chunk = parseJson<GeminiChunk>(data);
    if (!chunk) continue;
    if (chunk.error?.message) throw new ApiError(`Gemini: ${chunk.error.message}`);

    if (chunk.promptFeedback?.blockReason) {
      throw new ApiError(
        `Gemini заблокировал запрос (${chunk.promptFeedback.blockReason}).`,
        'Попробуйте другой фрагмент или смените модель.',
      );
    }

    const candidate = chunk.candidates?.[0];
    for (const part of candidate?.content?.parts ?? []) {
      if (part.thought) continue; // «размышления» модели не показываем
      if (part.text) {
        received = true;
        onDelta(part.text);
      }
    }

    if (candidate?.finishReason && candidate.finishReason !== 'STOP' && !received) {
      throw new ApiError(
        `Gemini прервал генерацию: ${candidate.finishReason}.`,
        candidate.finishReason === 'MAX_TOKENS'
          ? 'Увеличьте лимит токенов в настройках или отключите «мышление» модели.'
          : undefined,
      );
    }
  }
};
