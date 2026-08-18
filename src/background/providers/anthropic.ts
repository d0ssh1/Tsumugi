import { ApiError, assertOk } from './errors';
import { iterateSse, joinUrl, parseJson } from './stream';
import type { StreamFn } from './types';

interface AnthropicEvent {
  type?: string;
  delta?: { type?: string; text?: string };
  error?: { type?: string; message?: string };
}

/** Anthropic Messages API: POST {baseUrl}/messages, SSE с событиями content_block_delta. */
export const streamAnthropic: StreamFn = async ({ config, settings, systemPrompt, messages, signal, onDelta }) => {
  if (!config.apiKey) {
    throw new ApiError('Не указан API-ключ.', 'Откройте настройки расширения и вставьте ключ Anthropic.');
  }

  const response = await fetch(joinUrl(config.baseUrl, 'messages'), {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
      // Anthropic отклоняет запросы из браузерного окружения без этого заголовка.
      'anthropic-dangerous-direct-browser-access': 'true',
    },
    body: JSON.stringify({
      model: config.model,
      stream: true,
      max_tokens: settings.maxTokens,
      temperature: settings.temperature,
      system: systemPrompt,
      messages,
    }),
  });

  await assertOk(response, 'anthropic');

  for await (const { event, data } of iterateSse(response.body!)) {
    const payload = parseJson<AnthropicEvent>(data);
    if (!payload) continue;

    const type = payload.type ?? event;
    if (type === 'error') {
      throw new ApiError(`Anthropic: ${payload.error?.message ?? 'неизвестная ошибка потока'}`);
    }
    if (type === 'message_stop') return;
    if (type === 'content_block_delta' && payload.delta?.type === 'text_delta' && payload.delta.text) {
      onDelta(payload.delta.text);
    }
  }
};
