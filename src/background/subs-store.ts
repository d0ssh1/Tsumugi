import { plainTitle, seriesPath, siteOf, type Watched } from '../shared/episode';
import { episodeKey, type Entry, type FindResult, type KnownSeries, type SavedSubs } from '../shared/jimaku';

/**
 * Память о субтитрах: какие выбраны для серии и чем продолжать сериал.
 *
 * Серия хранится целиком, вместе с репликами: открыл страницу снова — субтитры сразу на
 * месте, без сети, ключа и нового поиска. Для сериала запоминается раздел Jimaku, релиз,
 * разница в счёте серий и сдвиг времени на этом сайте — по ним подбирается следующая серия.
 *
 * Пишет только фон и по очереди: иначе две вкладки затирали бы записи друг друга.
 */

const EPISODE = 'animeSubs:';
const INDEX = 'animeSubsIndex';
const SERIES = 'animeSeries';
/** Серия занимает 20–40 КБ; четыреста — это десятка два сезонов. */
const KEEP_EPISODES = 400;
const KEEP_SERIES = 300;
/** Длина одного и того же видео от захода к заходу почти не меняется, секунды. */
const SAME_VIDEO = 0.5;

interface IndexItem {
  at: number;
  page: string;
  season: number | null;
  episode: number | null;
  title: string;
  duration: number;
}
type Index = Record<string, IndexItem>;

interface Series {
  at: number;
  on: boolean;
  /** Названия на страницах (без регистра и знаков), по которым сериал уже узнавали. */
  aliases: string[];
  /** Общая часть адреса серий вместе с сайтом. */
  paths: string[];
  season: number | null;
  entry: Entry;
  shift: number;
  last: number | null;
  sites: Record<string, { like: string; offset: number }>;
}

async function read<T>(key: string, fallback: T): Promise<T> {
  return ((await chrome.storage.local.get(key))[key] as T | undefined) ?? fallback;
}

let queue: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

const pathOf = (url: string): string | null => {
  const path = seriesPath(url);
  return path ? siteOf(url) + path : null;
};

function sameSeason(a: number | null, b: number | null): boolean {
  return (a ?? 1) === (b ?? 1);
}

function findSeries(all: Series[], url: string, watched: Watched): Series | null {
  const names = new Set(watched.titles.map(plainTitle));
  const path = pathOf(url);
  const fits = all.filter(
    (series) => sameSeason(series.season, watched.season) && ((path !== null && series.paths.includes(path)) || series.aliases.some((alias) => names.has(alias))),
  );
  return fits.sort((a, b) => b.at - a.at)[0] ?? null;
}

/** Номер записи для этой серии: точный, а если страница открылась чуть иначе — ближайший. */
function findEpisode(index: Index, page: string, watched: Watched, duration: number): string | null {
  const exact = episodeKey(page, watched);
  if (index[exact]) return exact;
  const items = Object.entries(index).sort(([, a], [, b]) => b.at - a.at);
  const sameVideo = (item: IndexItem): boolean => duration > 0 && item.duration > 0 && Math.abs(item.duration - duration) <= SAME_VIDEO;

  // Номер серии видно не всегда (плеер показывает его вместе с кнопками) — узнаём по длине видео.
  const here = items.find(
    ([, item]) =>
      item.page === page &&
      (item.episode === null || watched.episode === null || item.episode === watched.episode) &&
      (item.season === null || watched.season === null || item.season === watched.season) &&
      sameVideo(item),
  );
  if (here) return here[0];

  // В адрес добавились случайные параметры, а страница, сериал и серия те же.
  if (watched.episode === null) return null;
  const base = page.split('?')[0];
  const names = new Set(watched.titles.map(plainTitle));
  return (
    items.find(
      ([, item]) =>
        item.page.split('?')[0] === base && item.episode === watched.episode && sameSeason(item.season, watched.season) && names.has(plainTitle(item.title)),
    )?.[0] ?? null
  );
}

export async function findSubs(request: { page: string; url: string; watched: Watched; duration: number }): Promise<Omit<FindResult, 'auto'>> {
  const [index, all] = await Promise.all([read<Index>(INDEX, {}), read<Series[]>(SERIES, [])]);
  const key = findEpisode(index, request.page, request.watched, request.duration);
  const saved = key ? await read<SavedSubs | null>(EPISODE + key, null) : null;
  if (key && saved) void inTurn(() => touch(key));
  const series = findSeries(all, request.url, request.watched);
  const here = series?.sites[siteOf(request.url)];
  const latest = series ? Object.values(series.sites).at(-1) : undefined;
  const known: KnownSeries | null = series
    ? {
        entry: series.entry,
        like: (here ?? latest)?.like ?? '',
        shift: series.shift,
        // На другом сайте может быть другая версия видео: чужой сдвиг не берём.
        offset: here?.offset ?? 0,
        on: series.on,
        // Номер сверяем только на своём сайте: на другом та же серия открыта по-настоящему.
        last: here ? series.last : null,
      }
    : null;
  return { saved, series: known };
}

async function touch(key: string): Promise<void> {
  const index = await read<Index>(INDEX, {});
  const item = index[key];
  if (!item) return;
  item.at = Date.now();
  await chrome.storage.local.set({ [INDEX]: index });
}

export function saveSubs(record: SavedSubs, url: string): Promise<void> {
  return inTurn(async () => {
    const key = episodeKey(record.page, record);
    const [index, all] = await Promise.all([read<Index>(INDEX, {}), read<Series[]>(SERIES, [])]);

    index[key] = {
      at: Date.now(),
      page: record.page,
      season: record.season,
      episode: record.episode,
      title: record.title,
      duration: record.duration,
    };
    const old = Object.entries(index)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(KEEP_EPISODES)
      .map(([name]) => name);
    for (const name of old) delete index[name];

    const site = siteOf(url);
    const names = [...new Set(record.aliases.map(plainTitle).filter((name) => name.length > 1))];
    const path = pathOf(url);
    const watched: Watched = { titles: record.aliases, season: record.season, episode: record.episode };
    const found = findSeries(all, url, watched);
    // Другой раздел для знакомых названий — выбор исправили: старое сопоставление забываем.
    const same = found && found.entry.id === record.entry.id ? found : null;
    const rest = all.filter((series) => series !== found);
    const place = { like: record.file.inner ?? record.file.name, offset: record.offset };
    const sites = { ...(same?.sites ?? {}) };
    delete sites[site];
    sites[site] = place;
    const series: Series = {
      at: Date.now(),
      on: record.on,
      aliases: [...new Set([...names, ...(same?.aliases ?? [])])].slice(0, 12),
      paths: [...new Set([...(path ? [path] : []), ...(same?.paths ?? [])])].slice(0, 6),
      season: record.season,
      entry: record.entry,
      shift: record.episode !== null && record.fileEpisode !== null ? record.fileEpisode - record.episode : (same?.shift ?? 0),
      last: record.episode,
      sites,
    };

    await chrome.storage.local.set({
      [EPISODE + key]: record,
      [INDEX]: index,
      [SERIES]: [series, ...rest].slice(0, KEEP_SERIES),
    });
    if (old.length > 0) await chrome.storage.local.remove(old.map((name) => EPISODE + name));
  });
}
