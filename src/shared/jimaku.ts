import type { PageInfo, Watched } from './episode';
import type { RankedFile, SubFile, SubSource } from './subtitle-files';

/**
 * Субтитры к аниме с Jimaku: что говорят друг другу страница, фон и окошко значка.
 *
 * Страница (content/anime-subs.ts) знает, что за видео открыто, и показывает строки. Фон
 * (background/jimaku.ts) ходит на сайт и хранит найденное. Окошко (popup/anime.ts) —
 * только кнопки: закроется оно посреди загрузки — ничего не потеряется.
 */

export const JIMAKU_URL = 'https://jimaku.cc';
/** Где лежат ключ и настройки подбора: отдельно от остальных, чтобы ключ не попадал в отчёты. */
export const JIMAKU_KEY = 'jimaku';

export interface JimakuSettings {
  key: string;
  /** Следующие серии уже выбранного сериала подбирать без вопросов. */
  auto: boolean;
}

export async function loadJimaku(): Promise<JimakuSettings> {
  const stored = (await chrome.storage.local.get(JIMAKU_KEY))[JIMAKU_KEY] as Partial<JimakuSettings> | undefined;
  return { key: typeof stored?.key === 'string' ? stored.key.trim() : '', auto: stored?.auto !== false };
}

export async function saveJimaku(settings: JimakuSettings): Promise<void> {
  await chrome.storage.local.set({ [JIMAKU_KEY]: { key: settings.key.trim(), auto: settings.auto } });
}

/** Раздел Jimaku — сериал, сезон или фильм. */
export interface Entry {
  id: number;
  name: string;
  japanese: string;
  english: string;
  anime: boolean;
}

/** Реплика в хранилище: начало, конец, текст. */
export type PackedCue = [start: number, end: number, text: string];

/** Субтитры, выбранные для одной серии на одной странице. */
export interface SavedSubs {
  at: number;
  on: boolean;
  /** Страница и серия, как их определило расширение. */
  page: string;
  site: string;
  title: string;
  /** Названия со страницы, похожие на раздел: по ним узнаётся следующая серия. */
  aliases: string[];
  season: number | null;
  episode: number | null;
  /** Длина видео, секунды; 0 — ещё не известна. */
  duration: number;
  entry: Entry;
  file: SubFile;
  source: SubSource | null;
  /** Номер серии в имени файла: на сайте и на Jimaku счёт бывает разным. */
  fileEpisode: number | null;
  /** На сколько секунд субтитры сдвинуты: больше нуля — показываются позже. */
  offset: number;
  /** По длине файл подходит к видео. */
  fits: boolean;
  /** Подобраны без участия человека. */
  auto: boolean;
  cues: PackedCue[];
}

/** Что известно о сериале по прошлым сериям. */
export interface KnownSeries {
  entry: Entry;
  /** Имя файла прошлой серии: следующую берём из того же релиза. */
  like: string;
  /** Номер серии на Jimaku минус номер на сайте. */
  shift: number;
  /** Сдвиг времени на этом сайте. */
  offset: number;
  on: boolean;
  /** Номер прошлой серии, как он определился на странице. */
  last: number | null;
}

export type JimakuErrorCode = 'no-key' | 'bad-key' | 'limit' | 'network' | 'not-found' | 'bad-file';
export interface Failure {
  ok: false;
  code: JimakuErrorCode;
  message: string;
}

export interface LoadedFile {
  file: SubFile;
  source: SubSource | null;
  fileEpisode: number | null;
  fits: boolean;
  cues: PackedCue[];
}

export type PickResult =
  | ({ ok: true; done: true; entry: Entry; matched: string } & LoadedFile)
  /** Уверенности нет — выбирает человек: раздел или файл в нём. */
  | { ok: true; done: false; entries: Entry[]; entry?: Entry; files?: RankedFile[]; note: string };

export type JimakuRequest =
  | { type: 'jimaku:pick'; watched: Watched; site: string; duration: number; anime: boolean; known?: KnownSeries }
  | { type: 'jimaku:search'; query: string; season: number | null; anime: boolean }
  | { type: 'jimaku:files'; entryId: number; site: string; season: number | null; episode: number | null; like?: string }
  | { type: 'jimaku:load'; file: SubFile; duration: number }
  | { type: 'jimaku:check'; key: string }
  | { type: 'jimaku:find'; page: string; url: string; watched: Watched; duration: number }
  | { type: 'jimaku:save'; record: SavedSubs; url: string }
  /** Кто открыт в самой вкладке: плеер может стоять во фрейме с другого сайта. */
  | { type: 'jimaku:page' };

export interface SearchResult {
  ok: true;
  entries: Entry[];
}
export interface FilesResult {
  ok: true;
  files: RankedFile[];
}
export interface LoadResult extends LoadedFile {
  ok: true;
}
/** Архив: внутри несколько серий, нужно выбрать файл. */
export interface ArchiveResult {
  ok: true;
  files: RankedFile[];
}
export interface FindResult {
  saved: SavedSubs | null;
  series: KnownSeries | null;
  auto: boolean;
}

/** Ключ хранения: страница и серия. Номер нужен там, где у всех серий один адрес. */
export function episodeKey(page: string, watched: { season: number | null; episode: number | null }): string {
  return `${page}#s${watched.season ?? ''}e${watched.episode ?? ''}`;
}

/* ------------------------- окошко значка ↔ страница ------------------------- */

export const ANIME_MESSAGE = 'tsumugi:anime';

export type AnimeOp =
  /** Спросить всех: у какого фрейма главное видео. Отвечают отдельным сообщением AnimeHere. */
  | { op: 'who'; nonce: string }
  | { op: 'status' }
  | { op: 'pick'; title: string; season: number | null; episode: number | null; anime: boolean }
  /** @param typed раздел нашли по названию, вписанному руками. */
  | { op: 'apply'; entry: Entry; file: SubFile; typed: boolean }
  | { op: 'use'; on: boolean }
  | { op: 'offset'; value: number }
  /** Эта реплика звучит сейчас. */
  | { op: 'align'; index: number };

export type AnimeCommand = AnimeOp & { type: typeof ANIME_MESSAGE };

export interface AnimeHere {
  type: 'tsumugi:anime-here';
  nonce: string;
  /** Площадь видео на странице: из нескольких фреймов нужен самый крупный. */
  area: number;
}

export interface AnimeStatus {
  site: string;
  watched: Watched;
  /** Похоже на серию аниме: окошко предлагает субтитры само. */
  anime: boolean;
  busy: boolean;
  error: Failure | null;
  /** Подбор не уверен — ждёт выбора человека. */
  choice: Extract<PickResult, { done: false }> | null;
  record: Omit<SavedSubs, 'cues'> | null;
  /** Реплики вокруг текущего места: по ним подгоняют время. */
  around: Array<{ index: number; start: number; text: string; now: boolean }>;
}

/** Фон просит страницу рассказать о себе (для фрейма с плеером). */
export const DESCRIBE_MESSAGE = 'tsumugi:describe';
/** Фон сообщает фреймам: у вкладки сменился адрес или заголовок. */
export const MOVED_MESSAGE = 'tsumugi:moved';
export type { PageInfo };
