import { logEvent } from '../../shared/debug';
import type { CueTiming } from './caption-history';
import { mainVideo } from '../stage';

/**
 * Дорожка субтитров YouTube целиком — из ответа самого плеера.
 *
 * Скрипт timedtext-hook.js в мире страницы передаёт сюда копию ответа /api/timedtext.
 * С ней у расширения есть все реплики с точными временами, а не только то, что сейчас
 * на экране. Это даёт три вещи:
 * - чистый текст соседних фраз, а не снимки экрана со сбоями автосубтитров;
 * - и предыдущую, и следующую фразу — дорожка известна наперёд;
 * - точное начало и конец фразы для записи аудио.
 *
 * Если дорожки нет (субтитры выключены, другой сайт, YouTube изменил формат), всё
 * откатывается на прежний путь — историю, накопленную с экрана.
 */

export interface TrackCue {
  start: number;
  end: number;
  text: string;
  /**
   * Слова со временем начала — есть у автосубтитров YouTube: они приходят пословно.
   * По ним строка подсвечивается под звук, как караоке.
   */
  words?: Array<{ text: string; start: number }>;
}

interface Track {
  videoId: string;
  lang: string;
  kind: string;
  cues: TrackCue[];
}

/** Пометки автосубтитров вроде [音楽] и [拍手]: в разбор и на карточку им незачем. */
const NOISE = /[[［【(（](?:音楽|拍手|笑い|笑|歓声|ため息|咳|Music|Applause|Laughter)[\]］】)）]/gi;

let track: Track | null = null;

/** Исправленная моделью дорожка (subtitle-fix.ts): пока она включена, все берут реплики из неё. */
let fixed: { videoId: string; cues: TrackCue[] } | null = null;
const trackListeners = new Set<() => void>();

/** Загруженные субтитры (anime-subs.ts) — на любом сайте; пока включены, главнее остальных. */
let external: TrackCue[] | null = null;

/** Реплики, которые сейчас действуют: загруженные, исправленные или исходные. */
function activeCues(): TrackCue[] | null {
  if (external) return external;
  if (!track || track.videoId !== currentVideoId()) return null;
  return fixed && fixed.videoId === track.videoId ? fixed.cues : track.cues;
}

const flat = (value: string): string => value.replace(/\s+/g, '');

function videoIdOf(url: string): string {
  try {
    return new URL(url, location.href).searchParams.get('v') ?? '';
  } catch {
    return '';
  }
}

function currentVideoId(): string {
  return videoIdOf(location.href);
}

function clean(text: string): string {
  return text.replace(NOISE, '').replace(/\s+/g, ' ').trim();
}

interface Json3 {
  events?: Array<{
    tStartMs?: number;
    dDurationMs?: number;
    aAppend?: number;
    segs?: Array<{ utf8?: string; tOffsetMs?: number }>;
  }>;
}

/** json3 — формат, который грузит веб-плеер: событие на реплику или строку. */
function fromJson3(data: Json3): TrackCue[] {
  const cues: TrackCue[] = [];
  for (const event of data.events ?? []) {
    if (!event.segs || event.aAppend) continue;
    const text = clean(event.segs.map((seg) => seg.utf8 ?? '').join(''));
    if (!text) continue;
    const start = (event.tStartMs ?? 0) / 1000;
    const cue: TrackCue = { start, end: start + (event.dDurationMs ?? 0) / 1000, text };
    // Пословные времена: только если их дали хотя бы двум словам, иначе это обычная реплика.
    if (event.segs.filter((seg) => typeof seg.tOffsetMs === 'number').length >= 1 && event.segs.length >= 2) {
      const words = event.segs
        .map((seg) => ({ text: (seg.utf8 ?? '').replace(NOISE, '').replace(/\s+/g, ' '), start: start + (seg.tOffsetMs ?? 0) / 1000 }))
        .filter((word) => word.text.trim());
      // Слова должны складываться ровно в текст строки — иначе выделение разошлось бы с текстом.
      const joined = words.map((word) => word.text).join('').replace(/\s+/g, ' ').trim();
      if (joined === text && words.length >= 2) {
        if (words[0]) words[0].text = words[0].text.trimStart();
        const last = words[words.length - 1];
        if (last) last.text = last.text.trimEnd();
        cue.words = words;
      }
    }
    cues.push(cue);
  }
  return cues;
}

/** srv3 и прочие XML-форматы — на случай, если плеер когда-нибудь переключится. */
function fromXml(body: string): TrackCue[] {
  const doc = new DOMParser().parseFromString(body, 'text/xml');
  const cues: TrackCue[] = [];
  for (const node of Array.from(doc.querySelectorAll('p, text'))) {
    const t = Number(node.getAttribute('t') ?? Number(node.getAttribute('start')) * 1000);
    const d = Number(node.getAttribute('d') ?? Number(node.getAttribute('dur')) * 1000);
    const text = clean(node.textContent ?? '');
    if (!text || !Number.isFinite(t)) continue;
    cues.push({ start: t / 1000, end: (t + (Number.isFinite(d) ? d : 0)) / 1000, text });
  }
  return cues;
}

function accept(url: string, body: string): void {
  const videoId = videoIdOf(url) || currentVideoId();
  let cues: TrackCue[] = [];
  try {
    cues = body.trimStart().startsWith('{') ? fromJson3(JSON.parse(body) as Json3) : fromXml(body);
  } catch {
    return;
  }
  if (cues.length === 0) return;
  cues.sort((a, b) => a.start - b.start);

  const params = new URL(url, location.href).searchParams;
  track = { videoId, lang: params.get('lang') ?? '', kind: params.get('kind') ?? '', cues };
  // Строка для проверки: если её нет в консоли страницы, перехват не сработал.
  console.debug(
    `[Tsumugi] субтитры YouTube получены целиком, реплик: ${cues.length} (${track.lang || '?'}${track.kind ? `, ${track.kind}` : ''})`,
  );
  logEvent('дорожка', { videoId, lang: track.lang, kind: track.kind, cues: cues.length, words: cues.filter((cue) => cue.words).length });
  for (const listener of trackListeners) listener();
}

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window) return;
  const data = event.data as { source?: unknown; url?: unknown; body?: unknown } | null;
  if (!data || data.source !== 'tsumugi-timedtext') return;
  if (typeof data.url !== 'string' || typeof data.body !== 'string') return;
  accept(data.url, data.body);
});

/** Номер реплики, в которую попадает позиция склеенного текста. */
function cueAt(offsets: number[], position: number): number {
  let index = 0;
  while (index + 1 < offsets.length && (offsets[index + 1] ?? Infinity) <= position) index += 1;
  return index;
}

interface Located {
  cues: TrackCue[];
  /** Индексы первой и последней реплики, по которым идёт найденный текст. */
  first: number;
  last: number;
  /** Склеенный текст окрестности и положение найденного куска в нём. */
  text: string;
  at: number;
  length: number;
  /** Отступ найденного куска от начала первой реплики (без пробелов). */
  into: number;
}

/**
 * Ищет кусок в дорожке рядом с текущим временем видео.
 * Сравнивается без пробелов: в дорожке и на экране они расставлены по-разному.
 */
function locate(fragment: string): Located | null {
  const cues = activeCues();
  if (!cues) return null;
  const video = mainVideo();
  if (!video) return null;
  const time = video.currentTime;
  const needle = flat(fragment);
  if (!needle) return null;

  // Окрестность: реплики за последние полминуты и чуть вперёд.
  const from = cues.findIndex((cue) => cue.end >= time - 30);
  if (from < 0) return null;
  let to = from;
  while (to < cues.length && (cues[to]?.start ?? Infinity) <= time + 10) to += 1;

  const offsets: number[] = [];
  let text = '';
  for (let index = from; index < to; index += 1) {
    offsets.push(text.length);
    text += flat(cues[index]?.text ?? '');
  }

  // Совпадений бывает несколько — берём то, что ближе всего ко времени видео.
  let best = -1;
  let bestDistance = Infinity;
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    const cueIndex = from + cueAt(offsets, at);
    const distance = Math.abs((cues[cueIndex]?.start ?? 0) - time);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = at;
    }
  }
  if (best < 0 || bestDistance > 20) return null;

  const first = from + cueAt(offsets, best);
  const last = from + cueAt(offsets, best + needle.length - 1);
  return { cues, first, last, text, at: best, length: needle.length, into: best - (offsets[first - from] ?? 0) };
}

/** Соседний текст из дорожки: всё, что до фразы, и всё, что после. Обрезает вызывающий. */
export function trackNeighbors(sentence: string): { before: string; after: string } | null {
  const found = locate(sentence);
  if (!found) return null;
  return {
    before: found.text.slice(0, found.at),
    after: found.text.slice(found.at + found.length),
  };
}

/**
 * Точное начало и конец фразы по дорожке.
 *
 * У бегущих автосубтитров строка висит на экране и после того, как её произнесли,
 * поэтому концом считается начало следующей реплики, если оно наступает раньше.
 */
export function trackTiming(sentence: string, screenText: string): CueTiming | null {
  const found = locate(sentence);
  if (!found) return null;
  const firstCue = found.cues[found.first];
  const lastCue = found.cues[found.last];
  if (!firstCue || !lastCue) return null;
  const next = found.cues[found.last + 1];
  const end = next ? Math.min(lastCue.end, next.start) : lastCue.end;
  const marks: Array<{ at: number; time: number }> = [];
  let at = -found.into;
  let byWords = true;
  for (let index = found.first; index <= found.last; index += 1) {
    const cue = found.cues[index]!;
    const following = found.cues[index + 1];
    marks.push({ at, time: cue.start });
    let inside = at;
    for (const word of cue.words ?? []) {
      if (inside > at) marks.push({ at: inside, time: Math.max(cue.start, word.start) });
      inside += flat(word.text).length;
    }
    byWords &&= Boolean(cue.words?.length);
    at += flat(cue.text).length;
    marks.push({ at, time: following ? Math.min(cue.end, following.start) : cue.end });
  }
  return { start: firstCue.start, end: Math.max(end, firstCue.start + 0.4), text: screenText, marks, byWords };
}

/** Время куска текста [from, to), счёт знаков без пробелов. null — вырезать не по чему. */
export function partTiming(timing: CueTiming, from: number, to: number): CueTiming | null {
  const { marks } = timing;
  if (!marks || marks.length < 2 || to <= from) return null;
  const find = (place: number, side: 'start' | 'end'): { time: number; exact: boolean } => {
    const here = marks.filter((mark) => mark.at === place);
    // На стыке реплик началом куска считается начало следующей, концом — конец прошлой.
    if (here.length > 0) return { time: (side === 'start' ? here[here.length - 1]! : here[0]!).time, exact: true };
    const next = marks.findIndex((mark) => mark.at > place);
    const right = marks[next];
    const left = marks[next - 1];
    if (!left || !right) return { time: side === 'start' ? timing.start : (timing.end ?? marks[marks.length - 1]!.time), exact: true };
    return { time: left.time + ((right.time - left.time) * (place - left.at)) / (right.at - left.at), exact: false };
  };
  const start = find(from, 'start');
  const end = find(to, 'end');
  // Граница посреди реплики — оценка: пишем с запасом, лишнее срежется по паузе в речи.
  const guessed = !start.exact || !end.exact;
  return {
    start: start.time,
    end: Math.max(end.time, start.time + 0.4),
    text: timing.text,
    ...(guessed ? { estimated: timing.byWords ? 0.35 : 0.8, spare: timing.byWords ? 0 : 0.3 } : {}),
  };
}

/** Дальше фразу не продолжаем: у говорящего без единой точки она бы не кончилась. */
const SENTENCE_MAX = 160;
const SENTENCE_END = /[。．！？!?…]$/;

/**
 * Предложение целиком, если на экране только его часть.
 *
 * Строка панели — это один ряд: длинная реплика разложена на несколько строк
 * (caption-lines.ts), а длинная фраза исправленных субтитров — ещё и на несколько реплик
 * (cue-layout.ts). Разбирать нужно всё предложение. Внутри реплики собираем его всегда;
 * через границу реплик — только в исправленной дорожке: в ней есть знаки конца фразы, а
 * у автосубтитров их нет, и предложение тянулось бы без конца.
 */
export function trackSentence(sentence: string): string | null {
  const found = locate(sentence);
  if (!found) return null;
  const { cues, first, last } = found;
  const near = (a: TrackCue | undefined, b: TrackCue | undefined): boolean => Boolean(a && b && b.start - a.end < 1.5);

  const raw = cues.slice(first, last + 1).reduce((text, cue) => (text ? glue(text, cue.text.trim()) : cue.text.trim()), '');
  // Искали без пробелов — возвращаемся к местам в настоящем тексте.
  const places = [...raw].length === raw.length ? Array.from(raw, (char, index) => (/\s/.test(char) ? -1 : index)).filter((index) => index >= 0) : [];
  let start = places[found.into] ?? 0;
  let end = (places[found.into + found.length - 1] ?? raw.length - 1) + 1;
  const ends = (index: number): boolean => SENTENCE_END.test(raw[index] ?? '');
  while (start > 0 && !ends(start - 1)) start -= 1;
  while (end < raw.length && !ends(end - 1)) end += 1;
  while (end < raw.length && /[。．！？!?…」』）)]/.test(raw[end] ?? '')) end += 1;
  let result = raw.slice(start, end).trim();
  if (external || !fixed || fixed.videoId !== currentVideoId()) return result;

  if (start === 0) {
    for (let index = first - 1; index >= 0 && near(cues[index], cues[index + 1]); index -= 1) {
      const text = (cues[index]?.text ?? '').trim();
      if (SENTENCE_END.test(text)) break;
      // В строке могла кончиться прошлая фраза — берём только то, что после неё.
      const tail = text.slice(text.search(/[^。．！？!?…]*$/)).trim();
      if (result.length + tail.length > SENTENCE_MAX) break;
      result = glue(tail, result);
      if (tail !== text) break;
    }
  }
  if (end >= raw.length && !SENTENCE_END.test(result)) {
    for (let index = last + 1; index < cues.length && near(cues[index - 1], cues[index]); index += 1) {
      const text = (cues[index]?.text ?? '').trim();
      const head = /^[^。．！？!?…]*[。．！？!?…]*/.exec(text)?.[0].trim() ?? text;
      if (result.length + head.length > SENTENCE_MAX) break;
      result = glue(result, head);
      if (SENTENCE_END.test(head)) break;
    }
  }
  return result;
}

const glue = (a: string, b: string): string => (/\w$/.test(a) && /^\w/.test(b) ? `${a} ${b}` : a + b);

/** Реплики дорожки текущего видео — для многострочной панели субтитров. */
export function currentCues(): TrackCue[] | null {
  return activeCues();
}

/** Исходная дорожка текущего видео — то, что исправляет модель. */
export function originalTrack(): Readonly<Track> | null {
  return track && track.videoId === currentVideoId() ? track : null;
}

/** Включить исправленные реплики для видео или вернуть исходные (null). */
export function setFixedCues(videoId: string, cues: TrackCue[] | null): void {
  fixed = cues ? { videoId, cues } : null;
}

/** Показывать загруженные субтитры вместо дорожки плеера; null — вернуть как было. */
export function setExternalCues(cues: TrackCue[] | null): void {
  external = cues && cues.length > 0 ? cues : null;
}

export function hasExternalCues(): boolean {
  return external !== null;
}

/** Сообщить, когда плеер загрузил дорожку: для видео могло быть сохранено исправление. */
export function onTrack(listener: () => void): void {
  trackListeners.add(listener);
}

export { currentVideoId };

/** Есть ли дорожка для текущего видео — для диагностики и запасного пути. */
export function hasTrack(): boolean {
  return track !== null && track.videoId === currentVideoId();
}
