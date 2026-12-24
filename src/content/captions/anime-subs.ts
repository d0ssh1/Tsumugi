import { logEvent, round } from '../../shared/debug';
import { identify, looksLikeAnime, pageKey, seriesPath, similarity, siteOf, type PageInfo, type Watched } from '../../shared/episode';
import {
  ANIME_MESSAGE,
  DESCRIBE_MESSAGE,
  MOVED_MESSAGE,
  episodeKey,
  type AnimeCommand,
  type AnimeHere,
  type AnimeStatus,
  type Entry,
  type Failure,
  type FindResult,
  type JimakuRequest,
  type KnownSeries,
  type LoadedFile,
  type LoadResult,
  type PickResult,
  type SavedSubs,
} from '../../shared/jimaku';
import { SOURCE_NAMES } from '../../shared/subtitle-files';
import { extensionAlive } from '../../shared/messages';
import { setExternalCues, type TrackCue } from './caption-track';
import { reportPart } from '../debug-report';
import { pageInfo } from '../page-info';
import { IS_YOUTUBE, mainVideo, mainVideoArea, setStage } from '../stage';

/**
 * Субтитры с Jimaku поверх любого видео.
 *
 * Работает в том фрейме, где стоит плеер. Узнаёт, какая серия открыта; если субтитры для
 * неё уже выбирали — показывает их сразу, без сети. Если выбирали для прошлых серий этого
 * сериала — сам берёт следующий файл того же релиза с тем же сдвигом времени.
 *
 * В сеть без просьбы ходит только ради уже знакомого сериала: названия остальных страниц
 * никуда не отправляются.
 */

const TICK_MS = 1000;
/** После смены адреса или видео заголовки обновляются не сразу — присматриваемся столько. */
const WATCH_MS = 15_000;
/** Сам подбираю серию, только когда страница столько времени не меняется. */
const SETTLE_MS = 2500;
const NOTE_MS = 6000;
/** Видео заметно короче субтитров — это реклама перед серией. */
const AD_SHARE = 0.5;

const listeners = new Set<() => void>();
let record: SavedSubs | null = null;
let shown = false;
let watched: Watched = { titles: [], season: null, episode: null };
let top: PageInfo | null = null;
/** Страница и серия, для которых уже решили, что показывать. */
let key = '';
let known: KnownSeries | null = null;
let auto = true;
let busy = false;
let failure: Failure | null = null;
let choice: AnimeStatus['choice'] = null;
let signature = '';
let changedAt = 0;
let keySince = 0;
/** Для какой серии уже пробовали подобрать сами: второй раз без просьбы не ходим. */
let tried = '';
let refreshing = false;
/** О чём уже спрашивали память: пока страница та же, повторять незачем. */
let asked = '';
let ticks = 0;
let saveTimer = 0;

/** Показываются ли сейчас загруженные субтитры. */
export function animeActive(): boolean {
  return shown;
}

export function onAnimeChange(listener: () => void): void {
  listeners.add(listener);
}

async function ask<T>(request: JimakuRequest): Promise<T | Failure> {
  const lost: Failure = { ok: false, code: 'network', message: 'Расширение обновилось. Перезагрузите страницу.' };
  if (!extensionAlive()) return lost;
  try {
    return ((await chrome.runtime.sendMessage(request)) as T | undefined) ?? lost;
  } catch {
    return lost;
  }
}

const isFailure = (value: unknown): value is Failure => (value as { ok?: unknown } | null)?.ok === false;

/* ------------------------------- показ ------------------------------- */

function shifted(saved: SavedSubs): TrackCue[] {
  return saved.cues
    .map(([start, end, text]) => ({ start: start + saved.offset, end: end + saved.offset, text }))
    .filter((cue) => cue.end > 0)
    .map((cue) => ({ ...cue, start: Math.max(0, cue.start) }));
}

function wanted(): boolean {
  const video = mainVideo();
  if (!record?.on || !video) return false;
  const last = record.cues[record.cues.length - 1]?.[1] ?? 0;
  return !(Number.isFinite(video.duration) && video.duration < last * AD_SHARE);
}

/** Показать или спрятать строки по текущему состоянию. */
function apply(): void {
  shown = wanted();
  setStage(shown);
  setExternalCues(shown && record ? shifted(record) : null);
  syncNative();
  for (const listener of listeners) listener();
}

/**
 * Запасная дорожка браузера: если сайт раскрывает на весь экран само видео, а не плеер,
 * поверх него ничего не нарисовать — тогда субтитры показывает сам Chrome.
 */
let native: { video: HTMLVideoElement; track: TextTrack; of: SavedSubs; offset: number } | null = null;

function syncNative(): void {
  const video = mainVideo();
  const alone = shown && record && video && document.fullscreenElement === video;
  if (!alone) {
    if (native) native.track.mode = 'disabled';
    return;
  }
  if (!native || native.video !== video) native = { video, track: video.addTextTrack('subtitles', 'Tsumugi', 'ja'), of: record!, offset: NaN };
  const { track } = native;
  track.mode = 'showing';
  if (native.of === record && native.offset === record.offset) return;
  for (const cue of Array.from(track.cues ?? [])) track.removeCue(cue);
  for (const cue of shifted(record!)) track.addCue(new VTTCue(cue.start, Math.max(cue.end, cue.start + 0.1), cue.text));
  native.of = record!;
  native.offset = record!.offset;
}

/** Короткое сообщение поверх видео: окошка значка в этот момент на экране нет. */
export function note(text: string): void {
  const video = mainVideo();
  if (!video || document.fullscreenElement === video) return;
  document.querySelector('[data-tsumugi-note]')?.remove();
  const rect = video.getBoundingClientRect();
  const box = document.createElement('div');
  box.setAttribute('data-tsumugi-note', '');
  box.setAttribute('role', 'status');
  box.textContent = text;
  box.style.cssText =
    `all: initial; position: fixed; left: ${rect.left + rect.width / 2}px; top: ${rect.top + Math.max(16, rect.height * 0.05)}px; transform: translateX(-50%);` +
    'z-index: 2147483001; max-width: min(80vw, 460px); box-sizing: border-box; padding: 9px 14px; border-radius: 10px; pointer-events: none;' +
    'background: rgba(12, 14, 20, 0.92); color: #e8ebf2; font: 500 13px/1.45 system-ui, "Noto Sans JP", sans-serif; text-align: center;' +
    'box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45), inset 0 0 0 1px rgba(255, 255, 255, 0.08); opacity: 0; transition: opacity 200ms ease;';
  (document.fullscreenElement ?? document.body ?? document.documentElement).append(box);
  requestAnimationFrame(() => (box.style.opacity = '1'));
  window.setTimeout(() => {
    box.style.opacity = '0';
    window.setTimeout(() => box.remove(), 300);
  }, NOTE_MS);
}

/* ------------------------------ запоминание ------------------------------ */

function save(): void {
  if (record && top) void ask({ type: 'jimaku:save', record, url: top.url });
}

/**
 * По каким названиям со страницы узнавать этот сериал дальше. Берём похожие на сам раздел:
 * общий заголовок сайта связал бы с ним любое другое аниме.
 */
function aliasesFor(entry: Entry, typed: boolean): string[] {
  const names = [entry.name, entry.japanese, entry.english].filter(Boolean);
  const alike = watched.titles.filter((title) => names.some((other) => similarity(title, other) >= 0.6));
  if (alike.length > 0) return alike;
  // Название вписали руками — значит, со страницы оно не прочиталось. Узнаем по адресу.
  if (typed && seriesPath(top?.url ?? location.href)) return [];
  return watched.titles.slice(0, 1);
}

function saveSoon(): void {
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => save(), 400);
}

function put(entry: Entry, loaded: LoadedFile, options: { offset: number; auto: boolean; aliases: string[] }): void {
  const video = mainVideo();
  const last = loaded.cues[loaded.cues.length - 1]?.[1] ?? 0;
  const duration = video && Number.isFinite(video.duration) && video.duration >= last * AD_SHARE ? video.duration : 0;
  record = {
    at: Date.now(),
    on: true,
    page: pageKey(top?.url ?? location.href),
    site: siteOf(top?.url ?? location.href),
    title: watched.titles[0] ?? entry.name,
    aliases: options.aliases,
    season: watched.season,
    episode: watched.episode,
    duration,
    entry,
    file: loaded.file,
    source: loaded.source,
    fileEpisode: loaded.fileEpisode,
    offset: options.offset,
    fits: loaded.fits,
    auto: options.auto,
    cues: loaded.cues,
  };
  key = episodeKey(record.page, watched);
  failure = null;
  choice = null;
  logEvent('субтитры загружены', { file: loaded.file.inner ?? loaded.file.name, cues: loaded.cues.length, offset: options.offset, auto: options.auto });
  save();
  apply();
}

/* --------------------------- какая серия открыта --------------------------- */

async function look(): Promise<void> {
  if (window === window.top) {
    top = pageInfo();
    watched = identify({ top });
    return;
  }
  const frame = pageInfo();
  const outer = await ask<PageInfo | null>({ type: 'jimaku:page' });
  top = outer && !isFailure(outer) && (outer as PageInfo).url ? (outer as PageInfo) : frame;
  watched = identify({ top, frame });
}

/** Понять, что открыто, и достать субтитры из памяти. */
async function refresh(): Promise<void> {
  await look();
  if (!top) return;
  const page = pageKey(top.url);
  const next = episodeKey(page, watched);
  const video = mainVideo();
  const duration = video && Number.isFinite(video.duration) ? video.duration : 0;

  if (next !== key) {
    const samePage = record?.page === page;
    // Номер серии на миг пропал вместе с кнопками плеера, а видео то же — ничего не трогаем.
    if (samePage && watched.episode === null && record && duration > 0 && Math.abs(record.duration - duration) < 0.5) return;
    key = next;
    keySince = Date.now();
    failure = null;
    choice = null;
    known = null;
    if (record) {
      record = null;
      apply();
    }
    logEvent('видео', { title: watched.titles[0], season: watched.season, episode: watched.episode });
  }
  if (record || busy) return;

  const question = `${key}|${duration}|${watched.titles[0] ?? ''}`;
  if (question === asked) {
    void nextEpisode(duration);
    return;
  }
  const found = await ask<FindResult>({ type: 'jimaku:find', page, url: top.url, watched, duration });
  if (isFailure(found) || record || busy) return;
  asked = question;
  auto = found.auto;
  known = found.series;
  if (found.saved) {
    record = found.saved;
    logEvent('субтитры из памяти', { file: record.file.inner ?? record.file.name, offset: record.offset, on: record.on });
    if (record.duration === 0 && duration > 0) {
      record.duration = duration;
      saveSoon();
    }
    apply();
    return;
  }
  void nextEpisode(duration);
}

/** Следующая серия знакомого сериала. */
async function nextEpisode(duration: number): Promise<void> {
  if (!known?.on || !auto || watched.episode === null || duration === 0 || tried === key) return;
  // Номер тот же, что у прошлой серии, а страница другая: скорее всего, он определился неверно.
  if (known.last === watched.episode) return;
  const quiet = Date.now() - Math.max(changedAt, keySince);
  if (quiet < SETTLE_MS) return;
  tried = key;
  const series = known;
  const episode = watched.episode;
  const result = await pick({ ...watched }, true, series);
  if (result === 'done' && record) note(`Субтитры: ${name(record.entry)}, серия ${record.fileEpisode ?? episode}${record.source ? ` · ${SOURCE_NAMES[record.source]}` : ''}`);
  else if (result === 'asked') note(`Субтитров к серии ${episode} на Jimaku не нашлось. Выбрать файл самому можно в значке Tsumugi.`);
}

const name = (entry: Entry): string => entry.japanese || entry.name;

async function pick(what: Watched, anime: boolean, series: KnownSeries | null): Promise<'done' | 'asked' | 'failed' | 'stale'> {
  const video = mainVideo();
  const at = key;
  busy = true;
  failure = null;
  choice = null;
  const duration = video && Number.isFinite(video.duration) ? video.duration : 0;
  const result = await ask<PickResult>({
    type: 'jimaku:pick',
    watched: what,
    site: siteOf(top?.url ?? location.href),
    duration,
    anime,
    ...(series ? { known: series } : {}),
  });
  busy = false;
  // Пока искали, открыли другую серию — найденное уже не к ней.
  if (at !== key) return 'stale';
  if (isFailure(result)) {
    failure = result;
    return 'failed';
  }
  if (!result.done) {
    choice = result;
    return 'asked';
  }
  const typed = what.titles[0] !== watched.titles[0];
  // Раздел нашёлся по названию со страницы — его и запоминаем, даже если оно по-русски.
  const matched = !typed && watched.titles.includes(result.matched) ? [result.matched] : [];
  put(result.entry, result, { offset: series?.offset ?? 0, auto: series !== null, aliases: [...new Set([...matched, ...aliasesFor(result.entry, typed)])] });
  return 'done';
}

function tick(): void {
  const video = mainVideo();
  if (!video || !extensionAlive()) {
    if (shown) apply();
    return;
  }
  // Длина нужна только как «уже известна»: у прямых эфиров она растёт без остановки.
  const now = `${location.href}|${document.title}|${video.currentSrc}|${video.duration > 0}`;
  if (now !== signature) {
    signature = now;
    changedAt = Date.now();
    ticks = 0;
  }
  if (wanted() !== shown) apply();
  const passed = Date.now() - changedAt;
  ticks += 1;
  // Первые секунды смотрим часто, потом реже: заголовки одностраничных сайтов догоняют адрес.
  if (refreshing || passed > WATCH_MS || (passed > 5000 && ticks % 3 !== 0)) return;
  refreshing = true;
  void refresh().finally(() => (refreshing = false));
}

/* ------------------------------- сообщения ------------------------------- */

/** Предлагать ли субтитры самим. Трейлеры и нарезки короче трёх минут не считаем. */
function isAnime(video: HTMLVideoElement | null): boolean {
  if (watched.episode === null || !watched.titles[0] || !video || !(video.duration >= 180)) return false;
  if (!IS_YOUTUBE) return true;
  const channel = document.querySelector('ytd-watch-metadata #channel-name, #owner #channel-name, .slim-owner-channel-name')?.textContent ?? '';
  return looksLikeAnime(document.title, channel);
}

function status(): AnimeStatus {
  const video = mainVideo();
  const time = (video?.currentTime ?? 0) - (record?.offset ?? 0);
  let current = -1;
  if (record) for (let at = 0; at < record.cues.length && record.cues[at]![0] <= time + 0.05; at += 1) current = at;
  const from = Math.max(0, current - 2);
  const { cues: _, ...rest } = record ?? { cues: [] };
  return {
    site: siteOf(top?.url ?? location.href),
    watched,
    anime: isAnime(video),
    busy,
    error: failure,
    choice,
    record: record ? (rest as Omit<SavedSubs, 'cues'>) : null,
    around: record
      ? record.cues.slice(from, from + 6).map(([start, end, text], at) => ({
          index: from + at,
          start: start + record!.offset,
          text,
          now: from + at === current && time <= end + 0.3,
        }))
      : [],
  };
}

function setOffset(value: number): void {
  if (!record) return;
  record.offset = Math.round(Math.min(600, Math.max(-600, value)) * 100) / 100;
  saveSoon();
  apply();
}

/** Сдвиг из панели строк: на сколько секунд показывать позже (или раньше — меньше нуля). */
export function nudge(by: number): void {
  if (record) setOffset(record.offset + by);
}

export function currentOffset(): number {
  return record?.offset ?? 0;
}

async function command(message: AnimeCommand): Promise<AnimeStatus> {
  if (!top) await look();
  switch (message.op) {
    case 'pick': {
      const title = message.title.trim();
      // Название поправили руками — ищем по нему, но узнавать сериал будем и по странице.
      const titles = title && title !== watched.titles[0] ? [title] : watched.titles;
      await pick({ titles, season: message.season, episode: message.episode }, message.anime, null);
      break;
    }
    case 'apply': {
      const at = key;
      busy = true;
      failure = null;
      const video = mainVideo();
      const loaded = await ask<LoadResult>({ type: 'jimaku:load', file: message.file, duration: video && Number.isFinite(video.duration) ? video.duration : 0 });
      busy = false;
      if (at !== key) break;
      if (isFailure(loaded)) failure = loaded;
      else {
        // Тот же релиз — сдвиг прежний; у другого файла время своё.
        const same = record && record.entry.id === message.entry.id && record.source === loaded.source && record.source !== null;
        put(message.entry, loaded, { offset: same && record ? record.offset : 0, auto: false, aliases: aliasesFor(message.entry, message.typed) });
      }
      break;
    }
    case 'use':
      if (record) {
        record.on = message.on;
        save();
        apply();
      }
      break;
    case 'offset':
      setOffset(message.value);
      break;
    case 'align': {
      const cue = record?.cues[message.index];
      const video = mainVideo();
      if (cue && video) setOffset(video.currentTime - cue[0]);
      break;
    }
    default:
  }
  return status();
}

/** @returns true — ответ придёт позже, false — отвечать не нужно, null — сообщение чужое. */
export function handleAnimeMessage(message: unknown, respond: (response: unknown) => void): boolean | null {
  const type = (message as { type?: unknown } | null)?.type;
  if (type === DESCRIBE_MESSAGE) {
    respond(pageInfo());
    return false;
  }
  if (type === MOVED_MESSAGE) {
    changedAt = Date.now();
    ticks = 0;
    return false;
  }
  if (type !== ANIME_MESSAGE) return null;
  const request = message as AnimeCommand;
  if (request.op === 'who') {
    const area = mainVideoArea();
    const here: AnimeHere = { type: 'tsumugi:anime-here', nonce: request.nonce, area };
    if (area > 0) void chrome.runtime.sendMessage(here).catch(() => undefined);
    return false;
  }
  void command(request).then(respond, () => respond(status()));
  return true;
}

export function initAnimeSubs(): void {
  // Дожидаемся видео: на обычных страницах не делаем ничего.
  let timer = 0;
  const start = (): void => {
    if (!timer && mainVideo()) timer = window.setInterval(tick, TICK_MS);
  };
  document.addEventListener(
    'loadedmetadata',
    (event) => {
      start();
      if (event.target !== mainVideo()) return;
      // Адрес мог остаться прежним, а серия — смениться: плеер переключает их внутри себя.
      changedAt = Date.now();
      ticks = 0;
      asked = '';
      tick();
    },
    true,
  );
  document.addEventListener('fullscreenchange', () => syncNative());
  start();
  if (IS_YOUTUBE) document.addEventListener('yt-navigate-finish', () => start());
  reportPart('anime', () =>
    record
      ? {
          shown,
          on: record.on,
          entry: record.entry.name,
          file: record.file.inner ?? record.file.name,
          offset: record.offset,
          cues: record.cues.length,
          fits: record.fits,
          season: record.season,
          episode: record.episode,
          duration: round(record.duration),
        }
      : { watched, error: failure?.message ?? null },
  );
}
