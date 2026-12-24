/**
 * Что сейчас смотрят: название, сезон и номер серии — из того, что видно на странице.
 *
 * У каждого сайта свой вид: «S01E05», «5 серия», «第5話», «Episode 5», номер только в
 * адресе или только в списке серий внутри плеера. И каждый источник порой врёт: подсвечен
 * бывает не номер серии, а страница списка «01-12», заголовок отстаёт от плеера. Поэтому
 * источники голосуют, и верх берёт номер, который подтвердили другие.
 */

/** Снимок страницы — собирает content/page-info.ts. */
export interface PageInfo {
  url: string;
  /** Заголовки: чем раньше, тем надёжнее. */
  titles: string[];
  /** Выбранные пункты списков серий и сезонов: «5 серия», «2 сезон». */
  controls: string[];
  /** Подсвеченные в списках числа без слова «серия»: похоже на серию, но это не точно. */
  marked?: number[];
  /** Подписанные названием сериала места: ссылка на его раздел, разметка TVSeries, плеер. */
  names?: string[];
  /** Второстепенные заголовки: верим, только если название подтверждается где-то ещё. */
  near?: string[];
  /** Номера из разметки для поисковиков (JSON-LD, itemprop), если сайт их даёт. */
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

const URL_SEASON = [
  /(?<![a-z])s(\d{1,2})[-_]?(?:e|ep|episode)[-_]?\d/i,
  /(?<![a-z\d])(\d{1,2})(?:st|nd|rd|th)[-_](?:season|sezon)(?![a-z])/i,
  /(?<!\d)(\d{1,2})[-_]sezon(?![a-z])/i,
  /(?<![a-z])(?:season|sezon|saison)[-_/=]?(\d{1,2})(?!\d)/i,
];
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
  const season = URL_SEASON.map((pattern) => Number(pattern.exec(path)?.[1])).find((value) => value > 0) ?? null;
  const episode = URL_EPISODE.map((pattern) => Number(pattern.exec(path)?.[1])).find((value) => value <= URL_MAX) ?? null;
  return { season, episode };
}

/* ------------------------------- названия ------------------------------ */

const JUNK =
  /(?<!\p{L})(?:смотреть|онлайн|online|бесплатно|в хорошем качестве|в высоком качестве|аниме|anime|все серии|подряд|на русском(?: языке)?|русск(?:ая|ой) озвучк[аеои]|озвучк[аеои]|(?:с )?(?:русск(?:ие|ими) )?субтитр(?:ы|ами)|сериал|серии|серий|сери[яю]|дата выхода|новая|full hd|hd|4k|\d{3,4}p|watch|stream(?:ing)?|free|full|eng(?:lish)?|sub(?:bed|s|titles)?\s*[/&+]\s*dub(?:bed)?|sub(?:bed|s|titles)?|dub(?:bed)?|official|episodes?|アニメ|無料|動画|見逃し配信|配信|視聴|を見る)(?!\p{L})/giu;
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
function namesIn(title: string, sites: string[]): { series: string[]; unsure: string[]; later: string[] } {
  const { rest, episode } = parseMarks(title);
  const series: string[] = [];
  const later: string[] = [];
  const unsure: string[] = [];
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
          .replace(/^[\s\-–—:,.!~#]+|[\s\-–—:,~#]+$/g, '')
          .replace(/(?<=\S)\s+(?:ona|ova|oad|tv|тв)$/iu, '');
        const plain = plainTitle(name);
        if (plain.length < 2 || plain.length > 90 || /^\d+$/.test(plain) || isSiteName(plain, sites)) continue;
        into.push(name);
      }
    }
  };
  add(head.replace(YEAR, ' '), series);
  // Справа от номера — обычно название самой серии; но бывает и «5 серия — Фрирен».
  for (const part of tail) add(part.replace(YEAR, ' '), series.length > 0 || episode === null ? later : unsure);
  return { series, unsure, later };
}

/** Голоса за номер. Источник голосует за каждый номер один раз, повторы внутри него почти не в счёт. */
class Tally {
  private votes = new Map<number, number>();

  /** @param extra прибавка за каждый повтор в том же источнике, всего не больше трёх. */
  add(values: Array<number | null | undefined>, weight: number, extra = 0): void {
    const counts = new Map<number, number>();
    for (const value of values) if (value !== null && value !== undefined && Number.isFinite(value)) counts.set(value, (counts.get(value) ?? 0) + 1);
    for (const [value, count] of counts) this.votes.set(value, (this.votes.get(value) ?? 0) + weight + extra * Math.min(count - 1, 3));
  }

  /** При равенстве — кто назван раньше. */
  best(): number | null {
    let winner: [number, number] | null = null;
    for (const vote of this.votes) if (!winner || vote[1] > winner[1]) winner = vote;
    return winner?.[0] ?? null;
  }
}

/**
 * Вес источников. Выбранное в плеере словами («5 серия») сильнее всего остального: заголовок и
 * адрес за плеером успевают не всегда. Просто подсвеченное число сильнее одного заголовка, но
 * слабее заголовка вместе с адресом: подсвечены бывают и страница списка, и номер плеера.
 */
const WEIGHT = { control: 6, marked: 2.5, markup: 2.5, title: 1.5, repeat: 0.25, url: 1.5, frame: 0.6 };

/** @param pages страница и фрейм с плеером — если плеер встроен с другого сайта. */
export function identify(pages: { top: PageInfo; frame?: PageInfo }): Watched {
  const { top, frame } = pages;
  const season = new Tally();
  const episode = new Tally();
  const take = (marks: Array<{ season?: number | null; episode?: number | null }>, weight: number, extra = 0): void => {
    season.add(marks.map((mark) => mark.season), weight, extra);
    episode.add(marks.map((mark) => mark.episode), weight, extra);
  };

  for (const page of frame ? [frame, top] : [top]) {
    // Заголовок и адрес самого плеера часто пустые или служебные: главнее страница вокруг.
    const own = page === top ? 1 : WEIGHT.frame;
    take(page.controls.map(parseMarks), WEIGHT.control);
    episode.add(page.marked ?? [], WEIGHT.marked);
    take([page], WEIGHT.markup);
    take(page.titles.map(parseMarks), WEIGHT.title * own, WEIGHT.repeat * own);
    take([fromUrl(page.url)], WEIGHT.url * own);
  }

  return { titles: rankTitles(top, frame), season: season.best(), episode: episode.best() };
}

/* --------------------------- какое название верное --------------------------- */

/** Тип выпуска вместо названия: «ONA 6 серия», «TV», «Фильм». */
const TYPES = /^(?:(?:ona|ova|oad|tv|тв|movie|film|фильм|спешл|спецвыпуск|special|sp|pv|сериал|серия|эпизод|трейлер|trailer|teaser|本編|字幕版?|吹替版?|予告)\d*)+$/;
/** Подписи ссылок на раздел сериала, которые названием не бывают. */
const MENU =
  /^(?:описание|оглавление|списо?к(?:сери[йя])?|серии|всесерии|назад.*|вернуться.*|подробнее|далее|читать|главная|каталог|комментарии|отзывы|персонажи|кадры|похожие|связанное|добавить.*|скачать|плеер|home|back.*|more|details|overview|info|about|episodes|allepisodes|comments|characters|related|reviews|download|player|作品(?:情報|トップ|詳細)?|一覧|あらすじ|もっと見る|戻る)$/;

const LETTERS: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};
const latin = (text: string): string => plainTitle(text).replace(/[а-я]/g, (letter) => LETTERS[letter] ?? '');
/** Русские слова латиницей в адресе — не название: «russkie-subtitry», «smotret-online». */
const SLUG_JUNK = /^(?:russk\w*|subtitr\w*|ozvuchk\w*|smotret|onlain|online|besplatno|anime|serial\w*|sub|subs|subbed|dub|dubbed|raw|eng|english|watch|free|hd|\d+p|vse|serii|na|s|v)$/i;

/** Названия из адреса: «/catalog/cyberpunk-edgerunners-2-39861/ona-6-seriya» → «cyberpunk edgerunners 2». */
function slugNames(url: string): string[] {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return [];
  }
  const found: string[] = [];
  for (const segment of path.split('/')) {
    const words = segment
      .replace(/\.(?:html?|php)$/i, '')
      .replace(EPISODE_SLUG, '')
      .replace(SEASON_SLUG, '')
      // Внутренний номер сайта стоит с краю: «frieren-2430», «12-fate-zero».
      .replace(/^\d+[-_]+(?=\D)|[-_]+\d{3,}$/g, '')
      .split(/[-_+\s]+/)
      .filter((word) => word && !SLUG_JUNK.test(word));
    const name = words.join(' ');
    // «G4PH0DXVJ» и подобное — не слова.
    if (/^[A-Z0-9]+$/.test(name) || /^\S*\d\S*[a-z]\S*\d\S*$/i.test(name)) continue;
    if (GENERIC.test(name) || TYPES.test(plainTitle(name)) || plainTitle(name).replace(/\d/g, '').length < 3) continue;
    found.push(name);
  }
  return found;
}

/**
 * Названия, лучшие первыми.
 *
 * Одного верного места нет: у одних сайтов название в заголовке, у других там «ONA 6 серия»,
 * а сериал подписан ссылкой на свой раздел. Поэтому каждое место подаёт голос, и выше тот,
 * кого подтвердили другие: ссылка на раздел, заголовок вкладки, адрес. Последнее слово всё
 * равно за каталогом: background/jimaku.ts ищет несколько первых названий и берёт совпавшее.
 */
function rankTitles(top: PageInfo, frame?: PageInfo): string[] {
  const sites = [...siteNames(top.url), ...(frame ? siteNames(frame.url) : [])];
  interface Vote {
    name: string;
    score: number;
    order: number;
    /** Что-то кроме второстепенного заголовка: иначе «Комментарии» стали бы названием. */
    firm: boolean;
    /** Стояло там, где бывает сериал, и там, где бывает название серии. */
    series: boolean;
    later: boolean;
  }
  const votes = new Map<string, Vote>();
  const vote = (name: string, weight: number, firm: boolean, as: 'series' | 'unsure' | 'later'): void => {
    const plain = plainTitle(name);
    if (TYPES.test(plain) || MENU.test(plain)) return;
    const known = votes.get(plain);
    if (!known) {
      votes.set(plain, { name, score: weight, order: votes.size, firm, series: as === 'series', later: as === 'later' });
      return;
    }
    known.score = Math.max(known.score, weight) + Math.min(known.score, weight) * 0.3;
    known.firm ||= firm;
    known.series ||= as === 'series';
    known.later ||= as === 'later';
  };
  const read = (texts: string[], weight: number, firm: boolean): void => {
    for (const text of texts) {
      const { series, unsure, later } = namesIn(text, sites);
      for (const name of series) vote(name, weight, firm, 'series');
      // «5-я серия — Ванпанчмен» и «E5 — Phantoms of the Dead» с виду одинаковы.
      for (const name of unsure) vote(name, Math.min(weight, 0.9), firm, 'unsure');
      for (const name of later) vote(name, 0.4, firm, 'later');
    }
  };
  const pages = [top, ...(frame ? [frame] : [])];
  for (const page of pages) read(page.names ?? [], 3, true);
  for (const page of pages) read(page.titles, 2, true);
  for (const page of pages) read(page.near ?? [], 1, false);

  const slugs = slugNames(top.url);
  const texts = pages.flatMap((page) => [...(page.names ?? []), ...page.titles]).map(plainTitle);
  const matched = new Set<string>();
  for (const [plain, item] of votes) {
    const inside = plain.length >= 4 ? texts.filter((text) => text !== plain && text.includes(plain)).length : 0;
    item.score += Math.min(inside, 3) * 0.25;
    if (inside > 0) item.firm = true;
    for (const slug of slugs) {
      if (similarity(latin(item.name), slug) < 0.7) continue;
      matched.add(slug);
      // Название серии в адресе тоже бывает: сериалом оно от этого не становится.
      if (!item.series) continue;
      item.score += 1.5;
      item.firm = true;
    }
  }
  const ranked = [...votes.values()].filter((item) => item.firm).sort((a, b) => b.score - a.score || a.order - b.order);
  // Адрес сам по себе — запасной вариант: там часто русское название латиницей.
  const spare = slugs.filter((slug) => !matched.has(slug)).slice(0, 2);
  const episodeName = (item: Vote): boolean => item.later && !item.series;
  const main = ranked.filter((item) => !episodeName(item)).map((item) => item.name);
  const last = ranked.filter(episodeName).map((item) => item.name);
  return [...main.slice(0, 8), ...spare, ...last].slice(0, 10);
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

const GENERIC = /^(?:watch|video|videos|anime|animes|play|player|embed|tv|series|serial|serialy|season|episode|ep|online|movie|title|item|shows?|titles|release|releases|catalog|ru|en|html?|php|index)$/i;

const SEASON_SLUG = /(?:season|sezon)[-_/]?\d{1,2}(?=[^\d]|$)|(?<![a-z])s\d{1,2}(?=[-_/]|e\d|$)/gi;
const EPISODE_SLUG =
  /(?<![a-z])(?:episode|episod|epizod|ep|seriya|seria|serija|seriia|e)[-_/]?\d{1,4}(?!\d)|(?<!\d)\d{1,4}[-_](?:seriya|seria|serija|seriia|epizod|episode)(?![a-z])/gi;

/** Остаток адреса после раздела сериала — это серия: «5», «season-2/episode-5», «ona-6-seriya-388016». */
export function isEpisodePath(rest: string): boolean {
  const [first = ''] = rest.split('/');
  return /^\d{1,4}(?:\.html?)?$/.test(first) || rest.search(EPISODE_SLUG) >= 0 || rest.search(SEASON_SLUG) >= 0;
}

/** Часть адреса, общая для всех серий: «/anime/frieren/episode-5» → «/anime/frieren». */
export function seriesPath(url: string): string | null {
  let path: string;
  try {
    path = decodeURIComponent(new URL(url).pathname);
  } catch {
    return null;
  }
  path = path.toLowerCase();
  // «/anime/frieren-12/tv-5-seriya-388016/ozvuchka-60519»: всё, что начиная с серии, у каждой серии своё.
  const segments = path.split('/');
  const at = segments.findIndex((part) => part.search(EPISODE_SLUG) >= 0);
  const before = segments.slice(0, at).filter((part) => !GENERIC.test(part) && /\p{L}{3}/u.test(part.replace(SEASON_SLUG, '')));
  if (at > 0 && before.length > 0) path = segments.slice(0, at).join('/');
  const kept = path
    .replace(SEASON_SLUG, '')
    .replace(EPISODE_SLUG, '')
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

/* --------------------------- аниме ли это на YouTube --------------------------- */

const EPISODE_WORD = /第\s*[\d〇一二三四五六七八九十百]{1,4}\s*[話话]|(?<!\d)\d{1,3}\s*話|(?<!\p{L})(?:episode|ep\.?)\s*\d|сери[яи]|S\d{1,2}\s*E\d/iu;
const ANIME_WORD = /アニメ|ani-?one|anime|аниме|crunchyroll|muse (?:asia|japan|木棉花)/iu;
/** Рядом с аниме, но не оно: отзывы, нарезки, трейлеры, прохождения, подкасты, уроки. */
const NOT_EPISODE =
  /実況|ゲーム|gameplay|感想|考察|解説|レビュー|review|обзор|реакци|reaction|反応|切り抜き|予告|トレーラー|trailer|preview|тизер|трейлер|(?<!\p{L})PV(?!\p{L})|次回|ダイジェスト|まとめ|ラジオ|podcast|подкаст|ドラマ|漫画|マンガ|朗読|OP(?=\s*映像)|主題歌|learn|lesson|урок|聴解|日本語(?!字幕|版|音声)/iu;

/**
 * На сайтах с аниме номера серии достаточно, а на YouTube «#12» бывает и у подкаста. Поэтому
 * нужны слово «серия» (第3話, Episode 3) и слово «аниме» в заголовке или у канала; японское
 * 第3話 годится и само: так подписывают серии официальные каналы.
 */
export function looksLikeAnime(title: string, channel: string): boolean {
  const text = title.normalize('NFKC');
  if (NOT_EPISODE.test(text) || !EPISODE_WORD.test(text)) return false;
  return /[話话]/.test(EPISODE_WORD.exec(text)?.[0] ?? '') || ANIME_WORD.test(`${text} ${channel}`);
}
