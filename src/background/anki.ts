import { ApiError } from './providers/errors';
import type { AnkiNoteDraft } from '../types';

interface AnkiEnvelope<T> {
  result: T;
  error: string | null;
}

/**
 * Все обращения идут отсюда, из service worker: у него Origin вида chrome-extension://…,
 * который AnkiConnect пропускает. Тот же запрос со страницы (например, с youtube.com)
 * вернул бы 403 по CORS.
 */
async function invoke<T>(url: string, action: string, params: Record<string, unknown> = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, version: 6, params }),
    });
  } catch {
    throw new ApiError(
      'Anki не отвечает.',
      'Запустите Anki с установленным дополнением AnkiConnect и проверьте адрес в настройках.',
    );
  }

  if (response.status === 403) {
    throw new ApiError(
      'AnkiConnect отклонил запрос (403).',
      'Добавьте адрес расширения в webCorsOriginList в настройках дополнения AnkiConnect.',
    );
  }
  if (!response.ok) {
    throw new ApiError(`AnkiConnect ответил ошибкой ${response.status}.`);
  }

  const envelope = (await response.json()) as AnkiEnvelope<T>;
  if (envelope.error) throw new ApiError(`Anki: ${envelope.error}`);
  return envelope.result;
}

export async function ankiVersion(url: string): Promise<number> {
  return invoke<number>(url, 'version');
}

export async function ankiMeta(url: string): Promise<{ decks: string[]; models: string[] }> {
  const [decks, models] = await Promise.all([
    invoke<string[]>(url, 'deckNames'),
    invoke<string[]>(url, 'modelNames'),
  ]);
  return { decks: decks.sort(), models: models.sort() };
}

export async function ankiFields(url: string, model: string): Promise<string[]> {
  return invoke<string[]>(url, 'modelFieldNames', { modelName: model });
}

export async function ankiAddNote(url: string, note: AnkiNoteDraft): Promise<number> {
  const noteId = await invoke<number | null>(url, 'addNote', {
    note: {
      deckName: note.deck,
      modelName: note.model,
      fields: note.fields,
      tags: note.tags,
      options: { allowDuplicate: false, duplicateScope: 'deck' },
    },
  });

  if (noteId === null) {
    throw new ApiError(
      'Anki не создал заметку.',
      'Обычно это дубликат по первому полю — попробуйте «Дополнить последнюю» или измените целевое слово.',
    );
  }
  return noteId;
}

interface NoteInfo {
  noteId: number;
  modelName: string;
  fields: Record<string, { value: string; order: number }>;
}

/**
 * Дописывает данные в последнюю добавленную заметку (её обычно только что создал
 * Yomitan или asbplayer). Пустые поля заполняются, заполненные по умолчанию не трогаются —
 * чтения и питч из Yomitan точнее того, что может предложить модель.
 */
export async function ankiUpdateLatest(
  url: string,
  note: AnkiNoteDraft,
  keepFilled: boolean,
): Promise<{ noteId: number; written: string[] }> {
  const ids = await invoke<number[]>(url, 'findNotes', { query: 'added:1' });
  if (ids.length === 0) {
    throw new ApiError(
      'За последние сутки в Anki нет новых заметок.',
      'Сначала создайте карточку в Yomitan или asbplayer, либо нажмите «Создать карточку».',
    );
  }

  const noteId = Math.max(...ids);
  const [info] = await invoke<NoteInfo[]>(url, 'notesInfo', { notes: [noteId] });
  if (!info) throw new ApiError('Не удалось прочитать последнюю заметку.');

  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(note.fields)) {
    const existing = info.fields[name];
    if (!existing) continue; // поля нет в этом типе заметки
    if (keepFilled && existing.value.trim()) continue;
    fields[name] = value;
  }

  if (Object.keys(fields).length === 0) {
    throw new ApiError(
      'В последней заметке нечего заполнять.',
      'Все подходящие поля уже заполнены. Снимите галочку «не трогать заполненные поля» или создайте новую карточку.',
    );
  }

  await invoke<null>(url, 'updateNoteFields', { note: { id: noteId, fields } });
  if (note.tags.length > 0) {
    await invoke<null>(url, 'addTags', { notes: [noteId], tags: note.tags.join(' ') }).catch(() => null);
  }

  return { noteId, written: Object.keys(fields) };
}

export async function ankiBrowse(url: string, noteId: number): Promise<void> {
  await invoke<number[]>(url, 'guiBrowse', { query: `nid:${noteId}` });
}

/** Кладёт кадр в медиатеку Anki и возвращает имя файла для тега <img>. */
export async function ankiStoreMedia(url: string, filename: string, base64: string): Promise<string> {
  return invoke<string>(url, 'storeMediaFile', { filename, data: base64 });
}
