/**
 * Что сейчас смотрят: название, сезон и номер серии — из того, что видно на странице.
 *
 * У каждого сайта свой вид: «S01E05», «5 серия», «第5話», «Episode 5», номер только в
 * адресе или только в списке серий внутри плеера. Поэтому собираем все источники и берём
 * самый надёжный: выбранная серия в плеере → разметка для поисковиков → заголовки → адрес.
 */

/** Снимок страницы — собирает content/page-info.ts. */
export interface PageInfo {
  url: string;
  /** Заголовки: чем раньше, тем надёжнее. */
  titles: string[];
  /** Выбранные пункты списков серий и сезонов: «5 серия», «2 сезон». */
  controls: string[];
  /** Номера из разметки для поисковиков (JSON-LD), если сайт их даёт. */
  season?: number;
  episode?: number;
}

export interface Watched {
  /** Возможные названия сериала, лучшие первыми. */
  titles: string[];
  season: number | null;
  episode: number | null;
}

const KANJI: Record<string, number> = { 〇: 0, 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function toNumber(value: string | undefined): number | null {
  if (!value) return null;
  if (/^\d/.test(value)) return Number(value.replace(',', '.'));
  let total = 0;
  let digit = 0;
  for (const char of value) {
    if (char === '百' || char === '十') {
      total += (digit || 1) * (char === '百' ? 100 : 10);
      digit = 0;
    } else {
      const next = KANJI[char];
      if (next === undefined) return null;
      digit = digit * 10 + next;
    }
  }
  return total + digit;
}

const NUM = '(\\d{1,4}(?:[.,]5)?)';
const CJK_NUM = '(\\d{1,4}(?:\\.5)?|[〇零一二三四五六七八九十百]+)';
const rx = (source: string): RegExp => new RegExp(source, 'iu');

/** «1-28 серия», «Episodes 1-12»: весь сериал, а не серия. */
const RANGES = [
  /\d{1,4}[-–—~〜]\d{1,4}(?=\s*(?:сери|эпизод|из(?!\p{L})|episode|eps|話|集|$|[)\]]))/giu,
  /(?:серии|серий|эпизоды|episodes|eps\.?)\s*:?\s*\d{1,4}\s*[-–—~〜]\s*\d{1,4}/giu,
  /[01]\s+[-–—]\s+\d{1,4}\s*сери[яий]/giu,
];

/** Сезон и серия рядом: по отдельности «серия 5 сезон 1» читалась бы как пятый сезон. */
const PAIRS: Array<[RegExp, 'se' | 'es']> = [
  [rx(`(?<![\\p{L}\\p{N}])S(\\d{1,2})\\s*[.:_-]?\\s*E[P]?\\s*${NUM}(?!\\d)`), 'se'],
  [rx(`(?:серия|эпизод)\\s*№?\\s*${NUM}\\s*[,.]?\\s*сезон\\s*(\\d{1,2})`), 'es'],
  [rx(`сезон\\s*(\\d{1,2})\\s*[,.:/-]?\\s*(?:серия|эпизод)\\s*№?\\s*${NUM}`), 'se'],
];

const SEASONS = [
  rx('(?<!\\d)(\\d{1,2})\\s*(?:-?\\s*[йе])?\\s*сезон(?!\\p{L})'),
  rx('сезон\\s*№?\\s*(\\d{1,2})(?!\\d)'),
  rx('(?<!\\p{L})(?:ТВ|TV)\\s*-\\s*(\\d{1,2})(?!\\d)'),
  rx('(?<!\\d)(\\d{1,2})(?:st|nd|rd|th)\\s+season'),
  rx('season\\s*[-_]?\\s*(\\d{1,2})(?!\\d)'),
  rx(`第\\s*${CJK_NUM}\\s*(?:期|シーズン|シリーズ|季)`),
  rx('(?:シーズン|シリーズ)\\s*(\\d{1,2})'),
  rx('(?<!\\d)(\\d{1,2})期'),
  rx('(?<![\\p{L}\\p{N}])S(\\d{1,2})(?![\\p{L}\\p{N}])'),
];

const EPISODES = [
  rx(`(?:серия|эпизод)\\s*№?\\s*${NUM}(?!\\d)`),
  rx(`(?<!\\d)${NUM}\\s*(?:-?\\s*[яй])?\\s*(?:серия|эпизод)(?!\\p{L})`),
  rx(`(?<!\\p{L})(?:episode|episodio|épisode|episódio|folge|odcinek|bölüm|eps|ep)\\s*[.:#_-]?\\s*${NUM}(?!\\d)`),
  rx(`第\\s*${CJK_NUM}\\s*(?:話|话|集|回|夜|幕)`),
  rx(`(?<!\\d)${NUM}\\s*(?:話|话|集|화)`),
  rx(`(?<![\\p{L}\\p{N}])E${NUM}(?![\\p{L}\\p{N}])`),
  rx(`#\\s*${NUM}(?!\\d)`),
];

export interface Marks {
  season: number | null;
  episode: number | null;
  /** Текст без пометок сезона и серии; на их месте — разделитель. */
  rest: string;
}

/** Разделитель на месте вырезанной пометки: слева обычно сериал, справа — название серии. */
const CUT = ' ¦ ';

/** Сезон и серия из строки. */
export function parseMarks(text: string): Marks {
  let rest = text.normalize('NFKC');
  let season: number | null = null;
  let episode: number | null = null;
  for (const range of RANGES) rest = rest.replace(range, ' ');

  for (const [pattern, order] of PAIRS) {
    const match = pattern.exec(rest);
    if (!match) continue;
    season = toNumber(order === 'se' ? match[1] : match[2]);
    episode = toNumber(order === 'se' ? match[2] : match[1]);
    rest = rest.replace(match[0], CUT);
    break;
  }
  if (season === null) {
    for (const pattern of SEASONS) {
      const match = pattern.exec(rest);
      const value = toNumber(match?.[1]);
      if (!match || value === null || value === 0) continue;
      season = value;
      rest = rest.replace(match[0], ' ');
      break;
    }
  }
  if (episode === null) {
    for (const pattern of EPISODES) {
      const match = pattern.exec(rest);
      const value = toNumber(match?.[1]);
      if (!match || value === null) continue;
      episode = value;
      rest = rest.replace(match[0], CUT);
      break;
    }
  }
  return { season, episode, rest: rest.replace(/\s+/g, ' ').trim() };
}

/* -------------------------------- адрес -------------------------------- */

const URL_SEASON = /(?:season|sezon|saison|s)[-_/=]?(\d{1,2})(?=[^\d]|$)/i;
const URL_EPISODE = [
  /(?<![a-z])s\d{1,2}[-_]?e(\d{1,4})(?!\d)/i,
  /(?<![a-z])(?:episode|episod|epizod|ep|seriya|seria|serija|seriia)[-_/=]?(\d{1,4})(?!\d)/i,
  /(?<!\d)(\d{1,4})[-_](?:seriya|seria|serija|seriia|epizod|episode)(?![a-z])/i,
];
/** Номера больше этого в адресе — внутренние номера сайта, а не серии. */
const URL_MAX = 1999;

function fromUrl(url: string): { season: number | null; episode: number | null } {
  let path: string;
  try {
    const parsed = new URL(url);
    path = decodeURIComponent(parsed.pathname + parsed.search + parsed.hash);
  } catch {
    return { season: null, episode: null };
  }
  const season = /(?<![a-z])(?:season|sezon|saison)/i.test(path) || /(?<![a-z])s\d{1,2}[-_]?e\d/i.test(path) ? URL_SEASON.exec(path)?.[1] : undefined;
  for (const pattern of URL_EPISODE) {
    const value = Number(pattern.exec(path)?.[1]);
    if (Number.isFinite(value) && value <= URL_MAX) return { season: season ? Number(season) : null, episode: value };
  }
  return { season: season ? Number(season) : null, episode: null };
}

/* ------------------------------- названия ------------------------------ */

const JUNK =
  /(?<!\p{L})(?:смотреть|онлайн|online|бесплатно|в хорошем качестве|в высоком качестве|аниме|anime|все серии|подряд|на русском(?: языке)?|русск(?:ая|ой) озвучк[аеои]|озвучк[аеои]|(?:с )?(?:русскими )?субтитр(?:ы|ами)|сериал|серии|серий|сери[яю]|дата выхода|новая|full hd|hd|4k|\d{3,4}p|watch|stream(?:ing)?|free|full|eng(?:lish)?|sub(?:bed|s|titles)?\s*[/&+]\s*dub(?:bed)?|sub(?:bed|s|titles)?|dub(?:bed)?|official|episodes?|アニメ|無料|動画|見逃し配信|配信|視聴|を見る)(?!\p{L})/giu;
const YEAR = /[([]\s*(?:19|20)\d{2}(?:\s*[-–—]\s*(?:(?:19|20)\d{2})?)?\s*[)\]]/g;

/** Название без регистра, знаков и пробелов — чтобы сравнивать написания. */
export function plainTitle(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/ё/g, 'е')
    .replace(/[^\p{L}\p{N}]+/gu, '');
}

function siteNames(url: string): string[] {
  try {
    const labels = new URL(url).hostname.replace(/^www\./, '').split('.');
    return [labels.join(''), ...labels.slice(0, -1)].filter((label) => label.length > 2);
  } catch {
    return [];
  }
}

const isSiteName = (plain: string, sites: string[]): boolean =>
  sites.some((site) => plain === site || (plain.length >= 4 && site.startsWith(plain)) || (plain.startsWith(site) && plain.length <= site.length + 4)) ||
  /^(?:netflix|crunchyroll|primevideo|amazon|hulu|disney|youtube|abema|bilibili|hidive|unext)/.test(plain);

/** «… Free on HiAnime.to», «… на Jut.su» — хвост с именем сайта. */
function withoutSite(text: string, sites: string[]): string {
  const tail = /\s+(?:on|at|на|в)\s+(\S+)\s*$/iu.exec(text);
  return tail && isSiteName(plainTitle(tail[1] ?? ''), sites) ? text.slice(0, tail.index) : text;
}

/** Части заголовка, похожие на название сериала. */
function namesIn(title: string, sites: string[]): { series: string[]; later: string[] } {
  const { rest, episode } = parseMarks(title);
  const series: string[] = [];
  const later: string[] = [];
  const [head = '', ...tail] = rest.split('¦');
  const add = (text: string, into: string[]): void => {
    // В скобках часто второе название: «Фрирен (Sousou no Frieren)».
    const inner = [...text.matchAll(/[(（]([^)）]{3,})[)）]/g)].map((match) => match[1] ?? '');
    const outer = text.replace(/[(（][^)）]*[)）]/g, ' ');
    for (const piece of [outer, ...inner]) {
      for (const part of piece.split(/\s+[-–—|/•·:~]+\s+|[|«»„“”]|\s[-–—]$|^[-–—]\s/)) {
        const name = withoutSite(part, sites)
          .replace(/[[【][^\]】]*[\]】]/g, ' ')
          .replace(YEAR, ' ')
          .replace(JUNK, ' ')
          .replace(/\s+/g, ' ')
          .replace(/^[\s\-–—:,.!~#]+|[\s\-–—:,~#]+$/g, '');
        const plain = plainTitle(name);
        if (plain.length < 2 || plain.length > 90 || /^\d+$/.test(plain) || isSiteName(plain, sites)) continue;
        into.push(name);
      }
    }
  };
  add(head.replace(YEAR, ' '), series);
  // Справа от номера — обычно название самой серии; но бывает и «5 серия — Фрирен».
  for (const part of tail) add(part.replace(YEAR, ' '), series.length > 0 || episode === null ? later : series);
  return { series, later };
}

/** @param pages страница и фрейм с плеером — если плеер встроен с другого сайта. */
export function identify(pages: { top: PageInfo; frame?: PageInfo }): Watched {
  const { top, frame } = pages;
  const all = frame ? [frame, top] : [top];
  let season: number | null = null;
  let episode: number | null = null;
  const take = (marks: { season?: number | null; episode?: number | null }): void => {
    season ??= marks.season ?? null;
    episode ??= marks.episode ?? null;
  };

  for (const page of all) {
    for (const control of page.controls) take(parseMarks(control));
    take(page);
  }
  // Заголовок самого плеера часто пустой или служебный: главным считаем заголовок страницы.
  for (const title of [...top.titles, ...(frame?.titles ?? [])]) take(parseMarks(title));
  for (const page of [top, ...(frame ? [frame] : [])]) take(fromUrl(page.url));

  const sites = [...siteNames(top.url), ...(frame ? siteNames(frame.url) : [])];
  const series: string[] = [];
  const later: string[] = [];
  for (const title of [...top.titles, ...(frame?.titles ?? [])]) {
    const names = namesIn(title, sites);
    series.push(...names.series);
    later.push(...names.later);
  }
  const seen = new Set<string>();
  const titles = [...series, ...later].filter((name) => {
    const plain = plainTitle(name);
    if (seen.has(plain)) return false;
    seen.add(plain);
    return true;
  });
  return { titles: titles.slice(0, 10), season, episode };
}

/* -------------------------------- ключи -------------------------------- */

/** Метки переходов, время и список воспроизведения: на то, какая это серия, не влияют. */
const VOLATILE = /^(?:utm_.*|fbclid|gclid|yclid|ysclid|_ga|ref|ref_.*|referrer|from|source|src|si|pp|t|time|start|autoplay|list|index|feature|trackid|tctx|jbv|jbp|lang|hl|token|expires|sig|signature|hash|session.*|sid)$/i;

/** Адрес страницы серии без случайных частей: по нему субтитры находятся в следующий раз. */
export function pageKey(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^(?:www|m)\./, '').toLowerCase();
    if (/(^|\.)youtube(-nocookie)?\.com$/.test(host)) return `youtube.com/${parsed.searchParams.get('v') ?? parsed.pathname}`;
    const params = [...parsed.searchParams].filter(([name]) => !VOLATILE.test(name)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const query = params.map(([name, value]) => `${name}=${value}`).join('&');
    // Решётка — часть адреса только там, где сайт ходит по ней между страницами.
    const hash = /^#(?:!|\/)|^#.*\d/.test(parsed.hash) && !/^#t=/.test(parsed.hash) ? parsed.hash : '';
    return `${host}${parsed.pathname.replace(/\/+$/, '')}${query ? `?${query}` : ''}${hash}`;
  } catch {
    return url;
  }
}

export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^(?:www|m)\./, '').toLowerCase();
  } catch {
    return '';
  }
}

const GENERIC = /^(?:watch|video|videos|anime|animes|play|player|embed|tv|series|serial|serialy|season|episode|ep|online|movie|title|item|show|release|releases|catalog|ru|en|html?|php|index)$/i;

/** Часть адреса, общая для всех серий: «/anime/frieren/episode-5» → «/anime/frieren». */
export function seriesPath(url: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  const kept = path
    .toLowerCase()
    .replace(/(?:season|sezon)[-_/]?\d{1,2}(?=[^\d]|$)|(?<![a-z])s\d{1,2}(?=[-_/]|e\d|$)/g, '')
    .replace(/(?<![a-z])(?:episode|episod|epizod|ep|seriya|seria|serija|seriia|e)[-_/]?\d{1,4}(?!\d)/g, '')
    .replace(/(?<!\d)\d{1,4}[-_](?:seriya|seria|serija|seriia|epizod|episode)(?![a-z])/g, '')
    .split('/')
    .map((part) => part.replace(/\.(?:html?|php)$/, '').replace(/^[-_]+|[-_]+$/g, ''))
    .filter(Boolean);
  if (/^\d{1,4}$/.test(kept[kept.length - 1] ?? '')) kept.pop();
  const own = kept.filter((part) => !GENERIC.test(part) && /\p{L}{3}/u.test(part));
  return own.length > 0 ? `/${kept.join('/')}` : null;
}

/* ------------------------------- сравнение ------------------------------ */

function pairs(text: string): Map<string, number> {
  const found = new Map<string, number>();
  for (let at = 0; at < text.length - 1; at += 1) {
    const pair = text.slice(at, at + 2);
    found.set(pair, (found.get(pair) ?? 0) + 1);
  }
  return found;
}

/** Похожесть названий, 0…1. Короткое внутри длинного — похоже, но слабее точного совпадения. */
export function similarity(a: string, b: string): number {
  const left = plainTitle(a);
  const right = plainTitle(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  const [short, long] = left.length < right.length ? [left, right] : [right, left];
  if (short.length < 2) return 0;
  const first = pairs(left);
  const second = pairs(right);
  let shared = 0;
  for (const [pair, count] of first) shared += Math.min(count, second.get(pair) ?? 0);
  const dice = (2 * shared) / Math.max(1, left.length + right.length - 2);
  // «Frieren» и «Frieren: Beyond Journey's End»: начало совпало целиком.
  const minimum = /[぀-ヿ一-鿿]/.test(short) ? 3 : 5;
  const starts = short.length >= minimum && long.startsWith(short) ? 0.7 + 0.25 * (short.length / long.length) : 0;
  return Math.max(dice, starts);
}

const ROMAN: Record<string, number> = { ii: 2, iii: 3, iv: 4, v: 5, vi: 6 };

/** Сезон в названии раздела: «2nd Season», «第2期», «Overlord II», «Part 2» не в счёт. */
export function seasonOf(name: string): number {
  const { season } = parseMarks(name);
  if (season !== null) return season;
  const last = /[\s:](ii|iii|iv|v|vi|[2-9])$/i.exec(name.normalize('NFKC').trim())?.[1]?.toLowerCase();
  return last ? (ROMAN[last] ?? Number(last)) : 1;
}
