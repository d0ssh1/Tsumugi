import { parseMarks } from './episode';

/**
 * Что можно узнать о файле субтитров по имени: серия, откуда он (Netflix, запись с ТВ,
 * диск…), язык. Источник важен из-за времени: у одной и той же серии на Netflix, в
 * записи с телевидения и на диске заставки разной длины, и субтитры к одной версии
 * отстают или спешат в другой.
 */

export type SubSource =
  | 'netflix' | 'amazon' | 'crunchyroll' | 'disney' | 'hulu' | 'abema' | 'unext' | 'danime' | 'bilibili' | 'hidive'
  | 'bd' | 'dvd' | 'tv' | 'web';

export const SOURCE_NAMES: Record<SubSource, string> = {
  netflix: 'Netflix',
  amazon: 'Amazon',
  crunchyroll: 'Crunchyroll',
  disney: 'Disney+',
  hulu: 'Hulu',
  abema: 'ABEMA',
  unext: 'U-NEXT',
  danime: 'dアニメ',
  bilibili: 'Bilibili',
  hidive: 'HIDIVE',
  bd: 'Blu-ray',
  dvd: 'DVD',
  tv: 'с ТВ',
  web: 'WEB',
};

const own = (names: string): RegExp => new RegExp(`(?<![a-z0-9])(?:${names})(?![a-z0-9])`, 'i');
/** Порядок важен: «WEBRip.Netflix» — это Netflix, а не просто WEB. */
const SOURCES: Array<[SubSource, RegExp]> = [
  ['netflix', /netflix|(?<![a-z0-9])nf(?![a-z0-9])/i],
  ['amazon', /amazon|amzn|prime ?video/i],
  ['crunchyroll', /crunchyroll|(?<![a-z0-9])cr(?![a-z0-9])/i],
  ['disney', /disney|dsnp/i],
  ['abema', /abema/i],
  ['unext', /u-?next/i],
  ['danime', /d-?anime|dアニメ/i],
  ['bilibili', /bilibili|b-global/i],
  ['hidive', /hidive/i],
  ['hulu', /hulu/i],
  ['bd', /blu-?ray|bd-?(?:rip|box|remux)|(?<![a-z0-9])bd(?![a-z0-9])/i],
  ['dvd', /dvd/i],
  ['tv', own('hdtv|tv-?rip|at-?x|mx|bs\\d{0,2}|ntv|tbs|tx|cx|wowow|nhk|e-?tele|tvk|kbs|animax')],
  ['web', /web-?(?:rip|dl)|(?<![a-z0-9])web(?![a-z0-9])/i],
];

export function sourceOf(name: string): SubSource | null {
  return SOURCES.find(([, pattern]) => pattern.test(name))?.[0] ?? null;
}

/** На каких сайтах видео — та же версия, что в файлах с этой пометкой. */
const SITES: Array<[RegExp, SubSource]> = [
  [/(^|\.)netflix\.com$/, 'netflix'],
  [/(^|\.)(?:primevideo\.com|amazon\.[a-z.]+)$/, 'amazon'],
  [/(^|\.)crunchyroll\.com$/, 'crunchyroll'],
  [/(^|\.)disneyplus\.com$/, 'disney'],
  [/(^|\.)hulu\.(?:com|jp)$/, 'hulu'],
  [/(^|\.)abema\.tv$/, 'abema'],
  [/(^|\.)unext\.jp$/, 'unext'],
  [/(^|\.)animestore\.docomo\.ne\.jp$/, 'danime'],
  [/(^|\.)bilibili\.(?:com|tv)$/, 'bilibili'],
  [/(^|\.)hidive\.com$/, 'hidive'],
];

export function siteSource(site: string): SubSource | null {
  return SITES.find(([pattern]) => pattern.test(site))?.[1] ?? null;
}

export type FileKind = 'text' | 'archive' | 'other';

export function kindOf(name: string): FileKind {
  if (/\.(?:srt|ass|ssa|vtt)$/i.test(name)) return 'text';
  if (/\.zip$/i.test(name)) return 'archive';
  return 'other';
}

/** Номер серии в имени файла: кроме обычных пометок там бывает голое «- 05», «[05]» и «05.srt». */
export function fileMarks(name: string): { season: number | null; episode: number | null } {
  const base = (name.split('/').pop() ?? name).replace(/\.(?:srt|ass|ssa|vtt|zip)$/i, '');
  // Точки и подчёркивания между словами — те же пробелы; «12.5» при этом остаётся числом.
  const spaced = base.normalize('NFKC').replace(/_/g, ' ').replace(/\.(?!5(?!\d))/g, ' ');
  const marks = parseMarks(spaced);
  if (marks.episode !== null) return { season: marks.season, episode: marks.episode };

  const clean = spaced
    .replace(/(?<![\p{L}\p{N}])(?:\d{3,4}[pi]|\d{3,4}x\d{3,4}|[xh]\s?26[45]|(?:19|20)\d{2}|(?:8|10)\s?bits?|aac|flac|[0-9a-f]{8}|5 1|2 0)(?![\p{L}\p{N}])/giu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const patterns = [
    /[[【(]\s*(\d{1,4}(?:\.5)?)\s*(?:v\d|end|fin)?\s*[\]】)]/i,
    /\s-\s*(\d{1,4}(?:\.5)?)(?:v\d)?(?=\s|$|[[(])/i,
    /^(\d{1,3}(?:\.5)?)(?:v\d)?(?=\s|$|[-[(])/i,
    /\s(\d{2,4}(?:\.5)?)(?:v\d)?(?=\s*(?:$|[[(]|ja(?!\p{L})|jpn?(?!\p{L})|web|netflix|amzn|bd))/iu,
    /\s(\d{1,3})$/,
  ];
  for (const pattern of patterns) {
    const value = Number(pattern.exec(clean)?.[1]);
    if (Number.isFinite(value) && value > 0) return { season: marks.season, episode: value };
  }
  return { season: marks.season, episode: null };
}

/** 1 — точно японский, 0 — не указано, -1 — вместе с другим языком, -2 — другой язык. */
function japanese(name: string): number {
  const ja = own('ja(?:-?jp)?|jpn?|japanese').test(name) || /日本語|日文|日字/.test(name);
  const other = own('en(?:g|glish)?|chs|cht|zho?|chi|sc|tc|gb|big5|kor?|rus?').test(name) || /简|繁|中文|中日/.test(name);
  if (ja) return other ? -1 : 1;
  return other ? -2 : 0;
}

export interface SubFile {
  name: string;
  url: string;
  size: number;
  /** Файл внутри архива по адресу url. */
  inner?: string;
}

export interface RankedFile extends SubFile {
  kind: FileKind;
  episode: number | null;
  season: number | null;
  source: SubSource | null;
  score: number;
}

/** Имя без номера серии и прочих чисел: у соседних серий одного релиза оно совпадает. */
export function releaseOf(name: string): string {
  return name
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[[(【][0-9a-f]{8}[\])】]/g, '')
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ');
}

function alike(a: string, b: string): number {
  const words = (value: string): Set<string> => new Set(value.split(/[^\p{L}\p{N}#]+/u).filter(Boolean));
  const left = words(a);
  const right = words(b);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return (2 * shared) / (left.size + right.size);
}

export interface Wanted {
  episode: number | null;
  season: number | null;
  /** Версия видео на этом сайте, если она известна. */
  source: SubSource | null;
  /** Имя файла, выбранного для прошлой серии: следующую берём из того же релиза. */
  like?: string | undefined;
}

/** На сайтах без своей версии чаще всего лежит рип со стриминга, реже — диск или запись с ТВ. */
const COMMON: Partial<Record<SubSource, number>> = {
  netflix: 10, amazon: 9, crunchyroll: 8, web: 8, abema: 7, unext: 7, danime: 7, disney: 7, hulu: 7, hidive: 7, bilibili: 5, bd: 5, tv: 4, dvd: 2,
};

export function rankFiles(files: SubFile[], wanted: Wanted): RankedFile[] {
  return files
    .map((file) => {
      const label = file.inner ?? file.name;
      const { season, episode } = fileMarks(label);
      const kind = kindOf(label);
      // У файла внутри архива источник может быть написан только на самом архиве.
      const source = sourceOf(label) ?? (file.inner ? sourceOf(file.name) : null);
      let score = 0;
      if (wanted.episode !== null) score += episode === wanted.episode ? 200 : episode === null ? 0 : -200;
      if (wanted.season !== null && season !== null) score += season === wanted.season ? 20 : -60;
      if (wanted.like) {
        const release = releaseOf(wanted.like);
        score += releaseOf(label) === release ? 90 : alike(releaseOf(label), release) * 50;
      }
      if (wanted.source && source === wanted.source) score += 40;
      score += source ? (COMMON[source] ?? 0) : 3;
      score += japanese(label) * 12;
      if (/\.srt$/i.test(label)) score += 3;
      // Принудительные субтитры — только вывески и надписи.
      if (/forced|signs/i.test(label)) score -= 80;
      if (kind === 'archive') score -= 30;
      if (kind === 'other') score -= 1000;
      return { ...file, kind, episode, season, source, score };
    })
    .sort((a, b) => b.score - a.score || (a.episode ?? 0) - (b.episode ?? 0) || a.name.localeCompare(b.name, 'ja', { numeric: true }));
}
