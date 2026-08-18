import { ApiError, assertOk } from './errors';
import { iterateLines, joinUrl, parseJson } from './stream';
import type { StreamFn } from './types';

interface OllamaChunk {
  message?: { content?: string };
  done?: boolean;
  error?: string;
}

/** Локальный Ollama: POST /api/chat, ответ — NDJSON (по одному JSON на строку). */
export const streamOllama: StreamFn = async ({ config, settings, systemPrompt, messages, signal, onDelta }) => {
  const response = await fetch(joinUrl(config.baseUrl, 'api/chat'), {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: config.model,
      stream: true,
      messages: [{ role: 'system', content: systemPrompt }, ...messages],
      options: {
        temperature: settings.temperature,
        num_predict: settings.maxTokens,
      },
    }),
  });

  await assertOk(response, 'ollama');

  for await (const line of iterateLines(response.body!)) {
    if (!line.trim()) continue;

    const chunk = parseJson<OllamaChunk>(line);
    if (!chunk) continue;
    if (chunk.error) {
      throw new ApiError(
        `Ollama: ${chunk.error}`,
        chunk.error.includes('not found') ? `Скачайте модель: ollama pull ${config.model}` : undefined,
      );
    }

    const text = chunk.message?.content;
    if (text) onDelta(text);
    if (chunk.done) return;
  }
};
