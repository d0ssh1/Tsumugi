import type { TrackCue } from './caption-track';

/**
 * Реплики исправленных субтитров, удобные для чтения.
 *
 * Модель режет речь на фразы как придётся: «で、» отдельной репликой, «…でした。だけど»
 * с союзом от следующей фразы на конце, а иногда целый абзац одним куском. Здесь:
 * - союз на конце уходит к фразе, которую он начинает;
 * - обрывок из пары знаков приклеивается к следующей реплике;
 * - несколько предложений в одной реплике расходятся по своим строкам;
 * - длинное предложение делится по запятым ближе к середине.
 *
 * Время слов сохраняется, поэтому караоке не сбивается. Текст в сумме не меняется.
 */

/** Одна строка панели обычным шрифтом: одна реплика — один ряд на экране. */
const MAX = 24;
/** Предложение короче («はい。», «東京。») отдельной строкой только мелькнёт — остаётся с соседним. */
const MIN_SENTENCE = 5;
const MIN_PART = 6;
const TINY = 4;
/** Пауза, после которой реплики не склеиваем: это уже разные фразы. */
const PAUSE = 1.5;
const MIN_SECONDS = 0.7;

const END = /[。．！？!?…]$/;
const LINKS = 'だけど|だけども|ですけど|けれども|けれど|でも|だから|ですから|それで|それから|それに|そして|そしたら|そうしたら|すると|しかし|ただ|なので|なんか|あと|じゃあ|では|で|まあ|まぁ|ま|え|えっと|えーと|あの|その';
const TAIL = new RegExp(`(?:[。．！？!?…]\\s*([^。．！？!?…]{1,8})|(?:[、,]\\s*|\\s+)((?:${LINKS})[、,]?))$`);
const LINK_END = new RegExp(`(?:^|[、,。！？!?\\s])(?:${LINKS})[、,]?$`);

interface Unit {
  text: string;
  start: number;
}

const size = (text: string): number => text.replace(/\s+/g, '').length;

/** Слова реплики; без времени слов — вся реплика одним куском. */
function unitsOf(cue: TrackCue): Unit[] {
  return cue.words && cue.words.length > 0 ? cue.words : [{ text: cue.text, start: cue.start }];
}

function make(units: Unit[], end: number, timed: boolean): TrackCue {
  const words = units.filter((unit) => unit.text).map((unit) => ({ ...unit }));
  if (words[0]) words[0].text = words[0].text.trimStart();
  const last = words[words.length - 1];
  if (last) last.text = last.text.trimEnd();
  const start = words[0]?.start ?? 0;
  const cue: TrackCue = { start, end: Math.max(end, start + 0.2), text: words.map((word) => word.text).join('') };
  if (timed && words.length >= 2) cue.words = words;
  return cue;
}

/** Разрезать реплику на позиции текста. Слово на границе делится, время — по доле знаков. */
export function cut(cue: TrackCue, at: number): [TrackCue, TrackCue] {
  const units = unitsOf(cue);
  const left: Unit[] = [];
  const right: Unit[] = [];
  let seen = 0;
  units.forEach((unit, index) => {
    const from = seen;
    seen += unit.text.length;
    if (seen <= at) left.push(unit);
    else if (from >= at) right.push(unit);
    else {
      const inside = at - from;
      const until = units[index + 1]?.start ?? cue.end;
      left.push({ text: unit.text.slice(0, inside), start: unit.start });
      right.push({
        text: unit.text.slice(inside),
        start: unit.start + (Math.max(0, until - unit.start) * inside) / unit.text.length,
      });
    }
  });
  const timed = Boolean(cue.words);
  const second = make(right, cue.end, timed);
  return [make(left, second.start, timed), second];
}

function join(a: TrackCue, b: TrackCue): TrackCue {
  const units = [...unitsOf(a).map((unit) => ({ ...unit })), ...unitsOf(b).map((unit) => ({ ...unit }))];
  // Между латинскими словами нужен пробел, в японском тексте — нет.
  const seam = unitsOf(a).length;
  if (/[\w]$/.test(a.text) && /^[\w]/.test(b.text) && units[seam]) units[seam].text = ` ${units[seam].text}`;
  return make(units, Math.max(a.end, b.end), Boolean(a.words || b.words));
}

/** Где лучше разделить длинную реплику; 0 — негде. */
function breakPoint(cue: TrackCue): number {
  const text = cue.text;
  const middle = text.length / 2;
  let best = 0;
  let bestScore = Infinity;
  for (const match of text.matchAll(/[。．！？!?…、,]+[」』）)]*\s*/g)) {
    const at = (match.index ?? 0) + match[0].length;
    if (size(text.slice(0, at)) < MIN_PART || size(text.slice(at)) < MIN_PART) continue;
    const strong = /[。．！？!?…]/.test(match[0]);
    // Союз на конце первой части — то самое, от чего избавляемся.
    const dangling = LINK_END.test(text.slice(0, at).trim());
    const score = Math.abs(at - middle) - (strong ? middle * 0.5 : 0) + (dangling ? middle : 0);
    if (score < bestScore) {
      bestScore = score;
      best = at;
    }
  }
  return best;
}

/** Каждое предложение — своей строкой. */
function sentences(cue: TrackCue): TrackCue[] {
  for (const match of cue.text.matchAll(/[。．！？!?…]+[」』）)]*\s*/g)) {
    const at = (match.index ?? 0) + match[0].length;
    if (size(cue.text.slice(0, at)) < MIN_SENTENCE || size(cue.text.slice(at)) < MIN_SENTENCE) continue;
    const [left, right] = cut(cue, at);
    if (left.end - left.start < MIN_SECONDS || right.end - right.start < MIN_SECONDS) continue;
    return [left, ...sentences(right)];
  }
  return [cue];
}

function split(cue: TrackCue): TrackCue[] {
  if (size(cue.text) <= MAX) return [cue];
  const at = breakPoint(cue);
  if (!at) return [cue];
  const [left, right] = cut(cue, at);
  // Обе части должны успеть прочитаться: мелькнувшая строка хуже длинной.
  if (left.end - left.start < MIN_SECONDS || right.end - right.start < MIN_SECONDS) return [cue];
  return [...split(left), ...split(right)];
}

/** Длиннее предложений в речи почти не бывает: скорее, в этом месте просто нет точки. */
const SENTENCE_LIMIT = 160;
/** Знаков на одну точку: если больше, точки в субтитрах случайны и границ не показывают. */
const SPARSE = 70;

/**
 * Предложения дорожки — для перемотки к началу. Предложение может занимать несколько реплик
 * или начинаться в середине реплики. В субтитрах без точек предложением считается реплика.
 */
export function sentencesOf(cues: TrackCue[]): TrackCue[] {
  const text = cues.map((cue) => cue.text).join('');
  const ends = text.match(/[。．！？!?…]+/g)?.length ?? 0;
  if (ends === 0 || size(text) / ends > SPARSE) return cues;

  const result: TrackCue[] = [];
  let open = false;
  for (const part of reflowCues(cues)) {
    const last = result[result.length - 1];
    if (open && last && part.start - last.end < PAUSE && size(last.text) + size(part.text) <= SENTENCE_LIMIT) {
      result[result.length - 1] = { start: last.start, end: Math.max(last.end, part.end), text: last.text + part.text };
    } else {
      result.push({ start: part.start, end: part.end, text: part.text });
    }
    open = !/[。．！？!?…][」』）)]*$/.test(part.text.trim());
  }
  return result;
}

export function reflowCues(cues: TrackCue[]): TrackCue[] {
  const queue = [...cues];
  const joined: TrackCue[] = [];
  for (let index = 0; index < queue.length; index += 1) {
    let cue = queue[index]!;
    const next = queue[index + 1];
    if (next && next.start - cue.end < PAUSE) {
      if (size(cue.text) <= TINY && !END.test(cue.text)) {
        queue[index + 1] = join(cue, next);
        continue;
      }
      const match = TAIL.exec(cue.text);
      const tail = match?.[1] ?? match?.[2];
      // Длина не важна: слишком длинное ниже всё равно делится.
      if (tail && size(cue.text) > size(tail)) {
        const [head, rest] = cut(cue, cue.text.length - tail.length);
        queue[index + 1] = join(rest, next);
        cue = head;
      }
    }
    joined.push(cue);
  }
  return joined.flatMap(sentences).flatMap(split);
}
