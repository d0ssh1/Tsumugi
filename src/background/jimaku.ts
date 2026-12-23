import { parseMarks, seasonOf, similarity, type PageInfo, type Watched } from '../shared/episode';
import {
  DESCRIBE_MESSAGE,
  JIMAKU_URL,
  MOVED_MESSAGE,
  loadJimaku,
  type Entry,
  type Failure,
  type JimakuErrorCode,
  type JimakuRequest,
  type LoadedFile,
  type PickResult,
} from '../shared/jimaku';
import { fileMarks, kindOf, rankFiles, siteSource, sourceOf, type RankedFile, type SubFile } from '../shared/subtitle-files';
import { decodeText, fitsVideo, japaneseShare, parseSubtitles } from '../shared/subtitle-parse';
import { readZip } from '../shared/zip';
import { findSubs, saveSubs } from './subs-store';

/**
 * Jimaku (jimaku.cc) — каталог японских субтитров к аниме и дорамам.
 *
 * Документация: https://jimaku.cc/api/docs. Ключ свой у каждого пользователя; уходит он
 * только на сам jimaku.cc. Запросы идут лишь тогда, когда субтитры попросили найти, —
 * или для следующей серии сериала, который уже выбрали раньше.
 */

const TIMEOUT_MS = 20_000;
/** Дольше этого лимит не пережидаем — говорим, сколько осталось. */
const PATIENCE_S = 6;
const CACHE_MS = 10 * 60_000;
const MAX_FILE = 15 * 1024 * 1024;
const MAX_ARCHIVE = 80 * 1024 * 1024;
/** Название совпало настолько, что переспрашивать незачем. */
const SURE = 0.85;
/** Сколько файлов пробуем, если первый не подошёл по языку или длине. */
const TRIES = 3;

class JimakuError extends Error {
  constructor(readonly code: JimakuErrorCode, message: string) {
    super(message);
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/* ------------------------------- запросы ------------------------------- */

async function request(url: string, key: string): Promise<Response> {
  if (new URL(url).origin !== JIMAKU_URL) throw new JimakuError('bad-file', 'Файл лежит не на Jimaku — такие ссылки расширение не открывает.');
  if (!key) throw new JimakuError('no-key', 'Нужен ключ Jimaku — впишите его в настройках.');
  for (let attempt = 0; ; attempt += 1) {
    let response: Response;
    try {
      response = await fetch(url, {
        headers: { Authorization: key, 'X-Client-Id': 'subtitle-browser-extension' },
        credentials: 'omit',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      throw new JimakuError('network', 'Jimaku не отвечает. Проверьте интернет и попробуйте ещё раз.');
    }
    if (response.status === 429) {
      const left = Number(response.headers.get('x-ratelimit-reset-after') ?? response.headers.get('retry-after') ?? 10);
      if (attempt === 0 && left <= PATIENCE_S) {
        await wait(left * 1000 + 150);
        continue;
      }
      throw new JimakuError('limit', `Слишком много запросов к Jimaku подряд. Подождите ${Math.ceil(left) || 10} с.`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new JimakuError('bad-key', 'Jimaku не принял ключ. Проверьте его в настройках или создайте новый на сайте.');
    }
    if (response.status === 404) throw new JimakuError('not-found', 'На Jimaku этого уже нет.');
    if (!response.ok) throw new JimakuError('network', `Jimaku ответил ошибкой ${response.status}. Попробуйте позже.`);
    return response;
  }
}

const answers = new Map<string, { at: number; value: unknown }>();

async function api<T>(path: string, key: string): Promise<T> {
  const saved = answers.get(path);
  if (saved && Date.now() - saved.at < CACHE_MS) return saved.value as T;
  const value: unknown = await (await request(`${JIMAKU_URL}/api${path}`, key)).json();
  answers.set(path, { at: Date.now(), value });
  return value as T;
}

interface RawEntry {
  id: number;
  name?: string | null;
  japanese_name?: string | null;
  english_name?: string | null;
  flags?: { anime?: boolean };
}

async function searchEntries(query: string, anime: boolean, key: string): Promise<Entry[]> {
  const params = new URLSearchParams({ query, anime: String(anime) });
  const raw = await api<RawEntry[]>(`/entries/search?${params}`, key);
  return raw.map((entry) => ({
    id: entry.id,
    name: entry.name ?? '',
    japanese: entry.japanese_name ?? '',
    english: entry.english_name ?? '',
    anime: entry.flags?.anime ?? anime,
  }));
}

async function entryFiles(id: number, key: string): Promise<SubFile[]> {
  const raw = await api<Array<{ name: string; url: string; size: number }>>(`/entries/${id}/files`, key);
  return raw.map(({ name, url, size }) => ({ name, url: new URL(url, JIMAKU_URL).href, size }));
}

/* ------------------------------ какой раздел ------------------------------ */

const CYRILLIC = /[а-яё]/i;

interface Scored {
  entry: Entry;
  score: number;
  /** Название со страницы, на которое раздел похож. */
  title: string;
  /** Название то же, а сезон другой: номер сезона, который искали. */
  missing: number | null;
}

function scoreEntry(entry: Entry, titles: string[], season: number | null): Scored {
  let best = 0;
  let title = titles[0] ?? '';
  for (const name of [entry.name, entry.japanese, entry.english]) {
    if (!name) continue;
    // «… 2nd Season» сравниваем и без сезона: он проверяется отдельно.
    const bare = parseMarks(name).rest;
    for (const candidate of titles) {
      const score = Math.max(similarity(name, candidate), similarity(bare, candidate));
      if (score > best) {
        best = score;
        title = candidate;
      }
    }
  }
  // У дорам с TMDB все сезоны лежат в одном разделе.
  const wanted = season ?? seasonOf(title);
  const own = Math.max(...[entry.name, entry.japanese, entry.english].filter(Boolean).map(seasonOf), 1);
  const other = entry.anime && own !== wanted;
  return { entry, score: other ? best - 0.2 : best, title, missing: other && best >= SURE ? wanted : null };
}

/**
 * Названия по-русски Jimaku не знает. Shikimori знает и русские, и латиницу — спрашиваем
 * у него, как сериал называется в каталогах. Ключ для этого не нужен.
 */
async function romanized(title: string, season: number | null): Promise<string[]> {
  // «Бегущие по краю 2»: сезон словами не назван, но он второй.
  const wanted = season ?? seasonOf(title);
  try {
    const params = new URLSearchParams({ search: title, limit: '10' });
    const response = await fetch(`https://shikimori.io/api/animes?${params}`, { credentials: 'omit', signal: AbortSignal.timeout(8000) });
    if (!response.ok) return [];
    const found = (await response.json()) as Array<{ name?: string; russian?: string }>;
    return found
      .filter((item) => item.name && item.russian)
      .map((item) => {
        const russian = item.russian ?? '';
        const own = Math.max(seasonOf(russian), seasonOf(item.name ?? ''));
        const score = Math.max(similarity(russian, title), similarity(parseMarks(russian).rest, title));
        return { name: item.name ?? '', score: own === wanted ? score : score - 0.2 };
      })
      .filter((item) => item.score > 0.5)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2)
      .map((item) => item.name);
  } catch {
    return [];
  }
}

async function findEntries(watched: Watched, anime: boolean, key: string): Promise<{ scored: Scored[]; sure: boolean }> {
  const found = new Map<number, Scored>();
  const add = async (query: string, titles: string[], alias?: string): Promise<boolean> => {
    for (const entry of await searchEntries(query, anime, key)) {
      const scored = scoreEntry(entry, titles, watched.season);
      if (alias) scored.title = alias;
      const before = found.get(entry.id);
      if (!before || before.score < scored.score) found.set(entry.id, scored);
    }
    return [...found.values()].some((item) => item.score >= SURE);
  };

  const direct = watched.titles.filter((title) => !CYRILLIC.test(title));
  const russian = watched.titles.filter((title) => CYRILLIC.test(title));
  let enough = false;
  for (const title of direct.slice(0, 4)) {
    enough = await add(title, direct);
    // Поиск Jimaku может не найти «… 2», если такого сезона у них нет: показываем хотя бы соседние.
    const base = title.replace(/[\s:]+(?:ii|iii|iv|v|vi|[2-9])$/i, '');
    if (!enough && base !== title) await add(base, direct);
    if (enough) break;
  }
  for (const title of enough ? [] : russian.slice(0, 3)) {
    const names = await romanized(title, watched.season);
    const [first] = names;
    if (!first) continue;
    // Сезон уже учтён в найденном названии: «… 2nd Season».
    const season = watched.season ?? Math.max(seasonOf(first), 1);
    for (const entry of await searchEntries(parseMarks(first).rest || first, anime, key)) {
      const scored = scoreEntry(entry, [parseMarks(first).rest || first, first], season);
      const before = found.get(entry.id);
      if (!before || before.score < scored.score) found.set(entry.id, { ...scored, title });
    }
    if ([...found.values()].some((item) => item.score >= SURE)) break;
  }

  const scored = [...found.values()].sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  return { scored, sure: Boolean(best && best.score >= SURE && (!second || best.score - second.score >= 0.03)) };
}

/* ------------------------------- какой файл ------------------------------- */

const archives = new Map<string, { at: number; entries: ReturnType<typeof readZip> }>();

async function openArchive(url: string, key: string): Promise<ReturnType<typeof readZip>> {
  const saved = archives.get(url);
  if (saved && Date.now() - saved.at < CACHE_MS) return saved.entries;
  const buffer = await (await request(url, key)).arrayBuffer();
  if (buffer.byteLength > MAX_ARCHIVE) throw new JimakuError('bad-file', 'Архив слишком большой.');
  let entries: ReturnType<typeof readZip>;
  try {
    entries = readZip(buffer).filter((entry) => kindOf(entry.name) === 'text' && !/(^|\/)(?:__MACOSX|\._)/.test(entry.name));
  } catch {
    throw new JimakuError('bad-file', 'Архив не открылся: он повреждён или это не zip.');
  }
  // Держим только последний: архивы бывают в десятки мегабайт.
  archives.clear();
  archives.set(url, { at: Date.now(), entries });
  return entries;
}

async function insideArchive(file: SubFile, key: string): Promise<SubFile[]> {
  return (await openArchive(file.url, key)).map((entry) => ({ ...file, inner: entry.name }));
}

async function loadFile(file: SubFile, duration: number, key: string): Promise<LoadedFile & { japanese: number }> {
  let bytes: Uint8Array;
  if (file.inner !== undefined) {
    const entry = (await openArchive(file.url, key)).find((item) => item.name === file.inner);
    if (!entry) throw new JimakuError('not-found', 'В архиве этого файла уже нет.');
    bytes = await entry.bytes();
  } else {
    bytes = new Uint8Array(await (await request(file.url, key)).arrayBuffer());
  }
  if (bytes.byteLength > MAX_FILE) throw new JimakuError('bad-file', 'Файл слишком большой для субтитров.');
  const cues = parseSubtitles(decodeText(bytes));
  if (cues.length === 0) throw new JimakuError('bad-file', 'В этом файле не нашлось реплик. Попробуйте другой.');
  const label = file.inner ?? file.name;
  return {
    file: { name: file.name, url: file.url, size: file.size, ...(file.inner !== undefined ? { inner: file.inner } : {}) },
    source: sourceOf(label) ?? sourceOf(file.name),
    fileEpisode: fileMarks(label).episode,
    fits: fitsVideo(cues, duration),
    japanese: japaneseShare(cues),
    cues: cues.map((cue) => [Math.round(cue.start * 1000) / 1000, Math.round(cue.end * 1000) / 1000, cue.text]),
  };
}

type Pick = Extract<JimakuRequest, { type: 'jimaku:pick' }>;

/** Весь подбор одной кнопкой: раздел, серия, файл — и проверка, что он подходит к видео. */
async function pick({ watched, site, duration, anime, known }: Pick, key: string): Promise<PickResult> {
  let entry: Entry;
  let matched = '';
  let entries: Entry[] = [];
  if (known) {
    entry = known.entry;
  } else {
    if (watched.titles.length === 0) return { ok: true, done: false, entries: [], note: 'Название на странице не нашлось. Впишите его сами.' };
    let { scored, sure } = await findEntries(watched, anime, key);
    // Дорамы и аниме лежат отдельно, а что открыто, по странице не всегда понятно.
    if (!sure && (scored[0]?.score ?? 0) < 0.6) {
      const other = await findEntries(watched, !anime, key);
      if (other.sure) ({ scored, sure } = other);
    }
    entries = scored.map((item) => item.entry).slice(0, 20);
    const best = scored[0];
    if (!best) return { ok: true, done: false, entries: [], note: 'На Jimaku ничего похожего нет. Попробуйте название латиницей или по-японски.' };
    if (!sure) {
      const note =
        best.missing === null
          ? 'Похожих несколько — выберите своё.'
          : `${best.missing}-го сезона на Jimaku пока нет. Ниже другие сезоны: их реплики к этой серии не подойдут.`;
      return { ok: true, done: false, entries, note };
    }
    entry = best.entry;
    matched = best.title;
  }

  const episode = watched.episode === null ? null : watched.episode + (known?.shift ?? 0);
  const wanted = { episode, season: entry.anime ? null : watched.season, source: siteSource(site), like: known?.like || undefined };
  const all = rankFiles(await entryFiles(entry.id, key), wanted);
  const ask = (files: RankedFile[], note: string): PickResult => ({ ok: true, done: false, entries, entry, files, note });
  if (all.every((file) => file.kind === 'other')) return ask([], 'В этом разделе нет файлов, которые можно открыть.');

  const right = (file: RankedFile): boolean => file.kind === 'text' && file.episode === episode;
  let candidates = all.filter(right);
  if (candidates.length === 0) {
    // Старые сериалы часто лежат одним архивом на сезон.
    const packs = all.filter((file) => file.kind === 'archive' && (file.episode === null || file.episode === episode));
    for (const pack of packs.slice(0, 2)) {
      candidates = rankFiles(await insideArchive(pack, key), wanted).filter(right);
      if (candidates.length > 0) break;
    }
  }
  if (episode === null && new Set(all.filter((file) => file.kind === 'text').map((file) => file.episode)).size > 1) {
    return ask(all, 'Номер серии на странице не нашёлся — выберите файл.');
  }
  if (candidates.length === 0) {
    return ask(all, episode === null ? 'Выберите файл.' : `Файла с серией ${episode} нет. Может быть, у неё здесь другой номер.`);
  }

  let spare: LoadedFile | null = null;
  let failure: unknown = null;
  for (const candidate of candidates.slice(0, TRIES)) {
    try {
      const loaded = await loadFile(candidate, duration, key);
      if (loaded.japanese < 0.4) continue;
      const { japanese: _, ...rest } = loaded;
      if (loaded.fits) return { ok: true, done: true, entry, matched, ...rest };
      spare ??= rest;
    } catch (error) {
      if (error instanceof JimakuError && error.code !== 'bad-file' && error.code !== 'not-found') throw error;
      failure = error;
    }
  }
  if (spare) return { ok: true, done: true, entry, matched, ...spare };
  return ask(all, failure instanceof JimakuError ? failure.message : 'Подходящие файлы оказались не на японском — выберите сами.');
}

/* ------------------------------- сообщения ------------------------------- */

async function handle(message: JimakuRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (message.type === 'jimaku:page') {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return null;
    const info = (await chrome.tabs.sendMessage(tabId, { type: DESCRIBE_MESSAGE }, { frameId: 0 }).catch(() => null)) as PageInfo | null;
    return info ?? { url: sender.tab?.url ?? '', titles: sender.tab?.title ? [sender.tab.title] : [], controls: [] };
  }
  if (message.type === 'jimaku:find') return { ...(await findSubs(message)), auto: (await loadJimaku()).auto };
  if (message.type === 'jimaku:save') {
    await saveSubs(message.record, message.url);
    return { ok: true };
  }

  const { key } = await loadJimaku();
  switch (message.type) {
    case 'jimaku:pick':
      return pick(message, key);
    case 'jimaku:search': {
      const { scored } = await findEntries({ titles: [message.query], season: message.season, episode: null }, message.anime, key);
      return { ok: true, entries: scored.slice(0, 30).map((item) => item.entry) };
    }
    case 'jimaku:files': {
      const files = rankFiles(await entryFiles(message.entryId, key), {
        episode: message.episode,
        season: message.season,
        source: siteSource(message.site),
        like: message.like,
      });
      return { ok: true, files };
    }
    case 'jimaku:load': {
      const { file, duration } = message;
      if (kindOf(file.name) === 'archive' && file.inner === undefined) {
        return { ok: true, files: rankFiles(await insideArchive(file, key), { episode: null, season: null, source: null }) };
      }
      const { japanese: _, ...loaded } = await loadFile(file, duration, key);
      return { ok: true, ...loaded };
    }
    case 'jimaku:check':
      // Мимо кэша: проверяют именно этот ключ и именно сейчас.
      await request(`${JIMAKU_URL}/api/entries/search?query=frieren`, message.key.trim());
      return { ok: true };
  }
}

const failed = (error: unknown): Failure =>
  error instanceof JimakuError
    ? { ok: false, code: error.code, message: error.message }
    : { ok: false, code: 'network', message: `Не получилось: ${error instanceof Error ? error.message : String(error)}` };

/** @returns true — сообщение наше, ответ придёт позже; false — чужое. */
export function handleJimaku(message: unknown, sender: chrome.runtime.MessageSender, respond: (response: unknown) => void): boolean {
  const type = (message as { type?: unknown } | null)?.type;
  if (typeof type !== 'string' || !type.startsWith('jimaku:')) return false;
  handle(message as JimakuRequest, sender).then(respond, (error: unknown) => respond(failed(error)));
  return true;
}

/** Плеер бывает во фрейме с другого сайта: сам он не узнает, что на странице сменилась серия. */
export function watchMoves(): void {
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    if (change.url === undefined && change.title === undefined) return;
    void chrome.tabs.sendMessage(tabId, { type: MOVED_MESSAGE }).catch(() => undefined);
  });
}
