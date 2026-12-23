/**
 * Минимальное чтение zip — ровно настолько, чтобы открыть словарь Yomitan.
 *
 * Словари Yomitan — обычные zip с JSON внутри, сжатые deflate или без сжатия.
 * Распаковывает браузер сам (DecompressionStream), так что сторонняя библиотека
 * не нужна. Zip64, шифрование и прочую экзотику словари не используют.
 */

export interface ZipEntry {
  name: string;
  read: () => Promise<string>;
  /** Содержимое без перевода в текст: у субтитров кодировка бывает любой. */
  bytes: () => Promise<Uint8Array>;
}

/** Имена без пометки UTF-8 пишут в кодировке системы: у японских архивов это Shift-JIS. */
function decodeName(raw: Uint8Array): string {
  for (const encoding of ['utf-8', 'shift_jis']) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(raw);
    } catch {
      /* пробуем следующую */
    }
  }
  return new TextDecoder().decode(raw);
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export function readZip(buffer: ArrayBuffer): ZipEntry[] {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  // Конец центрального каталога: сигнатура 0x06054b50 в последних 64 КБ.
  let end = -1;
  for (let at = buffer.byteLength - 22; at >= Math.max(0, buffer.byteLength - 65_557); at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error('Это не zip-архив.');

  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];

  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('Архив повреждён.');
    const method = view.getUint16(at + 10, true);
    const compressed = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = decodeName(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;

    const content = async (): Promise<Uint8Array> => {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + compressed);
      if (method === 0) return data;
      if (method === 8) return inflate(data);
      throw new Error(`Неизвестное сжатие в архиве (${method}).`);
    };
    entries.push({ name, bytes: content, read: async () => decoder.decode(await content()) });
  }
  return entries;
}
