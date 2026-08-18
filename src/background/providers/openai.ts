import { ApiError, assertOk } from './errors';
import { iterateSse, joinUrl, parseJson } from './stream';
import type { StreamFn } from './types';

interface ChatChunk {
  choices?: Array<{ delta?: { content?: string | null }; finish_reason?: string | null }>;
  error?: { message?: string };
}

/** OpenAI и любые совместимые сервисы: POST {baseUrl}/chat/completions, SSE. */
export const streamOpenAI: StreamFn = async ({ config, settings, systemPrompt, messages, signal, onDelta }) => {
  if (!config.apiKey) {
    throw new ApiError('Не указан API-ключ.', 'Откройте настройки расширения и вставьте ключ.');
  }

  const response = await fetch(joinUrl(config.baseUrl, 'chat/completions'), {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      stream: true,
      temperature: settings.temperature,
      max_tokens: settings.maxTokens,
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
    }),
  });

  await assertOk(response, 'openai');

  for await (const { data } of iterateSse(response.body!)) {
    if (data === '[DONE]') return;

    const chunk = parseJson<ChatChunk>(data);
    if (!chunk) continue;
    if (chunk.error?.message) throw new ApiError(`OpenAI-совместимый API: ${chunk.error.message}`);

    const delta = chunk.choices?.[0]?.delta?.content;
    if (typeof delta === 'string' && delta) onDelta(delta);
  }
};
