/**
 * Чтение файлов субтитров: SRT, VTT, ASS/SSA — в реплики с временем.
 *
 * Файлы делают разные люди и программы, поэтому разбор терпимый: лишние строки, другая
 * кодировка, теги оформления и служебные пометки не мешают, а выбрасываются.
 */

export interface FileCue {
  start: number;
  end: number;
  text: string;
}

/* ------------------------------ кодировка ------------------------------ */

export function decodeText(bytes: Uint8Array): string {
  const [a, b, c] = bytes;
  if (a === 0xef && b === 0xbb && c === 0xbf) return new TextDecoder('utf-8').decode(bytes);
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  // UTF-16 без метки: в служебных строках («0», «:», «-->») каждый второй байт — ноль.
  const probe = bytes.subarray(0, 400);
  const zeros = [0, 0];
  probe.forEach((value, at) => {
    if (value === 0) zeros[at % 2]! += 1;
  });
  if (zeros[1]! > probe.length / 8) return new TextDecoder('utf-16le').decode(bytes);
  if (zeros[0]! > probe.length / 8) return new TextDecoder('utf-16be').decode(bytes);
  for (const encoding of ['utf-8', 'shift_jis', 'euc-jp']) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      /* не та кодировка — пробуем следующую */
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

/* ---------------------------- чистка текста ---------------------------- */

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', lrm: '', rlm: '' };

/** Чтение в скобках после иероглифов — 葬送(そうそう): это фуригана, а не слова героя. */
const READING = /(?<=[一-鿿々〆ヶ])[(（][ぁ-ゖァ-ヺー・\s]+[)）]/g;
/** Кто говорит или что слышно: （フリーレン）, [ドアの音]. */
const LABEL = /^\s*(?:[（(][^）)]{1,24}[）)]|[［[][^\]］]{1,24}[\]］]|【[^】]{1,24}】)\s*/;
/** Значки телевизионных субтитров: телефон, голос за кадром, стрелка «продолжение следует». */
const MARKS = /[♪♫♬≪≫⚟⚞➡→📱🔊📺☎💻🎤]|\p{Co}/gu;

function cleanLine(raw: string): string {
  let line = raw
    .replace(/<rt>.*?<\/rt>|<rp>.*?<\/rp>/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/&(\w+);/g, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole)
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    // Метки направления текста: Netflix ставит их вокруг каждой строки.
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '')
    .replace(READING, '');
  // Меток бывает две подряд: «（フェルン）（小声で）…».
  for (let at = 0; at < 3 && LABEL.test(line); at += 1) line = line.replace(LABEL, '');
  line = line
    .replace(MARKS, '')
    .replace(/^[\s〜～]+$/, '')
    .replace(/^[《〈<]|[》〉>]$/g, '')
    .replace(/[\s\u3000]+/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(line) ? line : '';
}

function cleanText(lines: string[]): string {
  return lines.map(cleanLine).filter(Boolean).join(' ');
}

/* -------------------------------- форматы ------------------------------- */

const STAMP = '(?:(\\d{1,3}):)?(\\d{1,2}):(\\d{1,2})[,.:](\\d{1,3})';
const TIME_LINE = new RegExp(`^\\s*${STAMP}\\s*-{1,2}>\\s*${STAMP}`);

function seconds(h: string | undefined, m: string | undefined, s: string | undefined, f: string | undefined): number {
  return Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0) + Number(`0.${f ?? 0}`);
}

/** SRT и VTT: строка времени, под ней текст до следующей строки времени. */
function parseLines(text: string): FileCue[] {
  const lines = text.split(/\r\n|\r|\n/);
  const cues: FileCue[] = [];
  let at = 0;
  while (at < lines.length) {
    const match = TIME_LINE.exec(lines[at] ?? '');
    at += 1;
    if (!match) continue;
    const body: string[] = [];
    while (at < lines.length && !TIME_LINE.test(lines[at] ?? '')) {
      body.push(lines[at] ?? '');
      at += 1;
    }
    // Последняя строка перед следующим временем — номер реплики или её имя, а не текст.
    if (at < lines.length && body.length > 1) {
      const last = body[body.length - 1]?.trim() ?? '';
      const before = body[body.length - 2]?.trim() ?? '';
      if (/^\d+$/.test(last) || (before === '' && last !== '')) body.pop();
    }
    // Комментарии и стили VTT идут после пустой строки отдельным блоком.
    const note = body.findIndex((line) => /^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(line));
    const own = note >= 0 ? body.slice(0, note) : body;
    cues.push({
      start: seconds(match[1], match[2], match[3], match[4]),
      end: seconds(match[5], match[6], match[7], match[8]),
      text: cleanText(own.map((line) => line.replace(/\{\\[^}]*\}/g, ''))),
    });
  }
  return cues;
}

const KANA = /[ぁ-ゖァ-ヺ]/;

/** ASS/SSA: события с оформлением. */
function parseAss(text: string): FileCue[] {
  let order: string[] = ['layer', 'start', 'end', 'style', 'name', 'marginl', 'marginr', 'marginv', 'effect', 'text'];
  let inEvents = false;
  const events: Array<FileCue & { style: string; y: number }> = [];

  for (const line of text.split(/\r\n|\r|\n/)) {
    if (/^\s*\[/.test(line)) {
      inEvents = /^\s*\[events\]/i.test(line);
      continue;
    }
    if (!inEvents) continue;
    if (/^format\s*:/i.test(line)) {
      order = line.slice(line.indexOf(':') + 1).split(',').map((name) => name.trim().toLowerCase());
      continue;
    }
    if (!/^dialogue\s*:/i.test(line)) continue;
    // Текст — последнее поле, и запятые в нём свои.
    const parts = line.slice(line.indexOf(':') + 1).split(',');
    const fields = [...parts.slice(0, order.length - 1), parts.slice(order.length - 1).join(',')];
    const field = (name: string): string => fields[order.indexOf(name)]?.trim() ?? '';
    const style = field('style');
    const body = field('text');
    // Отдельные события с чтением, рисунки и построчные эффекты песен — не реплики.
    if (/^\*?(?:rubi|ruby|furigana)/i.test(style) || /\\p[1-9]/.test(body) || /^(?:fx|template|code)/i.test(field('effect'))) continue;
    const start = /(\d+):(\d+):(\d+)[.:](\d+)/.exec(field('start'));
    const end = /(\d+):(\d+):(\d+)[.:](\d+)/.exec(field('end'));
    if (!start || !end) continue;
    const position = /\\(?:pos|move)\(\s*[-\d.]+\s*,\s*([-\d.]+)/.exec(body);
    events.push({
      start: seconds(start[1], start[2], start[3], start[4]),
      end: seconds(end[1], end[2], end[3], end[4]),
      text: cleanText(body.replace(/\{[^}]*\}/g, '').replace(/\\h/g, ' ').split(/\\n/i)),
      style,
      y: position ? Number(position[1]) : 0,
    });
  }

  // Двуязычные файлы: перевод лежит своим стилем, и каны в нём нет.
  const styles = new Map<string, { all: number; kana: number }>();
  for (const event of events) {
    if (!event.text) continue;
    const count = styles.get(event.style) ?? { all: 0, kana: 0 };
    count.all += 1;
    if (KANA.test(event.text)) count.kana += 1;
    styles.set(event.style, count);
  }
  const share = (style: string): number => {
    const count = styles.get(style);
    return count ? count.kana / count.all : 0;
  };
  const hasJapanese = [...styles.keys()].some((style) => share(style) > 0.5);
  const foreign = (style: string): boolean => hasJapanese && (styles.get(style)?.all ?? 0) >= 10 && share(style) < 0.1;

  return events
    .filter((event) => !foreign(event.style))
    .sort((a, b) => a.start - b.start || a.y - b.y)
    .map(({ start, end, text: body }) => ({ start, end, text: body }));
}

/** По порядку, без пустых и повторов; одновременные строки — одна реплика. */
function tidy(cues: FileCue[]): FileCue[] {
  const sorted = cues
    .map((cue, at) => ({ cue, at }))
    .filter(({ cue }) => cue.text && Number.isFinite(cue.start) && cue.end > cue.start)
    .sort((a, b) => a.cue.start - b.cue.start || a.at - b.at)
    .map(({ cue }) => cue);
  const result: FileCue[] = [];
  for (const cue of sorted) {
    // Одна и та же строка дважды: тень или контур отдельным событием, строка по кадрам.
    const twin = result.slice(-6).find((other) => other.text === cue.text && cue.start <= other.end + 0.05);
    if (twin) {
      twin.end = Math.max(twin.end, cue.end);
      continue;
    }
    const last = result[result.length - 1];
    if (last && Math.abs(last.start - cue.start) < 0.06 && Math.abs(last.end - cue.end) < 0.06) {
      last.text = `${last.text} ${cue.text}`;
      continue;
    }
    result.push({ ...cue });
  }
  return result;
}

export function parseSubtitles(text: string): FileCue[] {
  const ass = /^\s*\[(?:script info|events|v4\+? styles)\]/im.test(text) && /^dialogue\s*:/im.test(text);
  return tidy(ass ? parseAss(text) : parseLines(text));
}

/** Доля реплик с японским текстом. */
export function japaneseShare(cues: FileCue[]): number {
  if (cues.length === 0) return 0;
  return cues.filter((cue) => KANA.test(cue.text)).length / cues.length;
}

/**
 * Подходит ли файл к видео по длине. Реплики не могут идти заметно дольше видео, а
 * кончаются обычно у самого конца: от чужой серии или склейки двух это спасает не
 * всегда, но явный промах видно.
 */
export function fitsVideo(cues: FileCue[], duration: number): boolean {
  const last = cues[cues.length - 1]?.end ?? 0;
  if (!Number.isFinite(duration) || duration <= 0) return true;
  return last <= duration + 20 && last >= duration * 0.6;
}
