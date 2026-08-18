/**
 * Готовая человеческая озвучка слова — тот же публичный источник, которым по умолчанию
 * пользуется Yomitan. Синтез не нужен: это настоящая запись носителя.
 *
 * Когда записи нет, сервис отвечает 200 и отдаёт всегда один и тот же файл-заглушку.
 * Отличаем его по размеру и отпечатку, иначе в каждую карточку попадала бы тишина.
 */
const ENDPOINT = 'https://assets.languagepod101.com/dictionary/japanese/audiomp3.php';
const PLACEHOLDER_SIZE = 52288;
const PLACEHOLDER_SHA256 = 'ae6398b5a27bc8c0a771df6c907ade794be15518174773c58c7c7ddd17098906';

async function sha256(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

export interface WordAudio {
  /** data:audio/mpeg;base64,… — для предпрослушивания и отправки в Anki. */
  dataUrl: string;
  bytes: number;
}

async function tryFetch(word: string, kana: string): Promise<WordAudio | null> {
  const url = `${ENDPOINT}?kanji=${encodeURIComponent(word)}&kana=${encodeURIComponent(kana || word)}`;

  try {
    const response = await fetch(url);
    if (!response.ok) return null;

    const buffer = await response.arrayBuffer();
    if (buffer.byteLength < 1000) return null;
    if (buffer.byteLength === PLACEHOLDER_SIZE && (await sha256(buffer)) === PLACEHOLDER_SHA256) {
      return null; // записи для этого слова не существует
    }

    return { dataUrl: `data:audio/mpeg;base64,${toBase64(buffer)}`, bytes: buffer.byteLength };
  } catch {
    return null;
  }
}

/** Возвращает null, если записи для слова нет. Ошибки сети не критичны — просто нет звука. */
export async function fetchWordAudio(term: string, reading: string): Promise<WordAudio | null> {
  const word = term.trim();
  const kana = reading.trim();
  if (!word) return null;

  const direct = await tryFetch(word, kana);
  if (direct) return direct;

  // У する-глаголов запись обычно лежит на именной основе: 決意する записи не имеет, 決意 — имеет.
  if (word.endsWith('する') && word.length > 2) {
    return tryFetch(word.slice(0, -2), kana.endsWith('する') ? kana.slice(0, -2) : kana);
  }

  return null;
}
