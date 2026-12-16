/**
 * Исправление субтитров YouTube моделью: общие типы фона, страницы и окошка значка.
 *
 * Тайминги берутся из дорожки самого YouTube — они точные. Модель слушает видео и
 * переписывает только текст: строки дорожки нумеруются, и модель отвечает фразами
 * «с такой-то строки по такую-то — вот что там на самом деле сказано».
 */

/** Порт, по которому страница отдаёт фону куски видео и получает исправленный текст. */
export const SUBS_PORT = 'tsumugi-subs';

/** Строка исходной дорожки — то, что видит модель. */
export interface SubsLine {
  start: number;
  end: number;
  text: string;
}

/** Фраза от модели: строки from..to (номера внутри куска, с нуля) и что в них сказано. */
export interface SubsPhrase {
  from: number;
  to: number;
  text: string;
}

/** Сведения о видео, которые помогают модели с именами и названиями. */
export interface SubsMeta {
  videoId: string;
  title: string;
  channel: string;
  description: string;
}

/** Кусок видео для одного запроса. */
export interface SubsChunk {
  index: number;
  /** Границы отрывка в секундах от начала видео. */
  start: number;
  end: number;
  lines: SubsLine[];
}

export type SubsClientMessage = { type: 'fix'; meta: SubsMeta; chunks: SubsChunk[] } | { type: 'abort' };

export type SubsServerMessage =
  | { type: 'chunk'; index: number; phrases: SubsPhrase[]; model: string; tokens?: number }
  | { type: 'chunk-error'; index: number; message: string }
  | { type: 'done' }
  | { type: 'error'; message: string; hint?: string };

/** Сообщения окошка значка странице. */
export const SUBS_MESSAGE = 'tsumugi:subs';

export type SubsOp = { op: 'status' } | { op: 'fix' } | { op: 'stop' } | { op: 'use'; fixed: boolean };

export type SubsCommand = SubsOp & { type: typeof SUBS_MESSAGE };

export type SubsState =
  /** Не страница видео YouTube. */
  | 'no-video'
  /** Дорожки нет: субтитры в плеере выключены. */
  | 'no-track'
  /** Дорожка не японская. */
  | 'not-japanese'
  | 'idle'
  | 'working'
  | 'fixed';

export interface SubsStatus {
  state: SubsState;
  /** Показываются ли сейчас исправленные субтитры. */
  active: boolean;
  done: number;
  total: number;
  /** Длина видео по дорожке, секунды. */
  seconds: number;
  /** Сколько кусков не удалось исправить в последний раз. */
  failed: number;
  error?: string;
}
