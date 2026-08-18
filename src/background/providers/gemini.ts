import { ApiError, assertOk } from './errors';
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
 * thinkingBudget: 0 сильно снижает время до первого токена, но принимается не всеми моделями
 * (например, gemini-flash-lite-latest отвечает 400, а pro требует бюджет > 0).
 * Поэтому параметр добавляется опционально, а на 400 запрос повторяется без него.
 */
// pro требует бюджет > 0, lite-модели отвечают 400 на сам параметр.
// Лишний 400 — это лишний круг к серверу, а при жёстких квотах каждый запрос на счету.
const NO_ZERO_THINKING = /pro|lite|thinking/i;

export const streamGemini: StreamFn = async ({ config, settings, systemPrompt, messages, signal, onDelta }) => {
  if (!config.apiKey) {
    throw new ApiError('Не указан API-ключ.', 'Получите ключ в Google AI Studio и вставьте его в настройках.');
  }

  const url = `${joinUrl(config.baseUrl, `models/${encodeURIComponent(config.model)}:streamGenerateContent`)}?alt=sse`;

  const request = (withThinkingConfig: boolean): Promise<Response> => {
    const generationConfig: Record<string, unknown> = {
      temperature: settings.temperature,
      maxOutputTokens: settings.maxTokens,
    };
    if (withThinkingConfig) generationConfig['thinkingConfig'] = { thinkingBudget: 0 };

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

  const wantsFastMode = settings.disableGeminiThinking && !NO_ZERO_THINKING.test(config.model);
  let response = await request(wantsFastMode);

  // Модель не приняла thinkingConfig — повторяем без него, чтобы не показывать пользователю 400.
  if (!response.ok && response.status === 400 && wantsFastMode) {
    response = await request(false);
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
