/** Построчное чтение потока ответа (общая база для SSE и NDJSON). */
export async function* iterateLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        yield line;
        newline = buffer.indexOf('\n');
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) yield buffer.replace(/\r$/, '');
  } finally {
    reader.releaseLock();
  }
}

export interface SseEvent {
  event: string | undefined;
  data: string;
}

/** Разбор text/event-stream по спецификации SSE (data:, event:, комментарии). */
export async function* iterateSse(body: ReadableStream<Uint8Array>): AsyncGenerator<SseEvent> {
  let dataLines: string[] = [];
  let eventName: string | undefined;

  const flush = (): SseEvent | null => {
    if (dataLines.length === 0) return null;
    const event: SseEvent = { event: eventName, data: dataLines.join('\n') };
    dataLines = [];
    eventName = undefined;
    return event;
  };

  for await (const line of iterateLines(body)) {
    if (line === '') {
      const event = flush();
      if (event) yield event;
      continue;
    }
    if (line.startsWith(':')) continue; // heartbeat/комментарий

    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');

    if (field === 'data') dataLines.push(value);
    else if (field === 'event') eventName = value;
  }

  const tail = flush();
  if (tail) yield tail;
}

export function parseJson<T>(raw: string): T | null {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Склейка базового URL и пути без дублирования слэшей. */
export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}
