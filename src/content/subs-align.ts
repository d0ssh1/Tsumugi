import type { TrackCue } from './caption-track';

/**
 * Время для исправленных субтитров.
 *
 * Есть две шкалы времени, и у каждой своя слабость:
 * - автосубтитры YouTube знают время каждого слова с точностью до сотых, но текст у
 *   них местами неверный, а иногда сбито и время: кусок текста вываливается на экран
 *   разом и тут же пропадает, а дальше строк нет вовсе;
 * - Gemini пишет правильный текст и говорит, когда звучит каждая фраза, но его время
 *   грубое — до секунды, бывает сдвинуто целиком и уплывает к концу отрывка.
 *
 * Поэтому так:
 * 1. Исправленный текст сопоставляется с автосубтитрами посимвольно (самая длинная
 *    общая подпоследовательность, катакана = хирагана). Совпавший символ получает
 *    точное время из автосубтитров — это «якорь». Совпадает обычно большая часть
 *    текста: модель исправляет отдельные слова, а не всё подряд.
 * 2. Якоря берутся только из здоровых строк: строка, где текста больше, чем можно
 *    произнести за её время, — сбой, ей не верим. Одиночные совпадения служебных
 *    знаков вроде «の» тоже не верим: якорь — это совпавший кусок из двух знаков или кандзи.
 * 3. Время Gemini подстраивается под якоря: его сдвиг считается по соседним фразам,
 *    поэтому и постоянный сдвиг, и уплывание к концу снимаются.
 * 4. Между якорями время символов распределяется плавно; где якорей нет вовсе (сбой
 *    автосубтитров, их пустота) — фраза идёт по подстроенному времени Gemini.
 */

export interface RawPhrase {
  start: number;
  end: number;
  text: string;
}

/** Обычный темп японской речи, знаков в секунду: для краёв фразы без якорей. */
const RATE = 8;
/** Быстрее этого кусок без якорей не раскладываем: подсветка должна по нему пройти. */
const FAST_RATE = 14;
/** Быстрее этого строку не произнести — значит, её время сбито. */
const MAX_RATE = 20;
/** Окна поиска якорей вокруг ожидаемого времени фразы: сначала широкое, потом узкое. */
const WIDE = 15;
const NARROW = 4;
/** Насколько якорь может расходиться с подстроенным временем Gemini. */
const AGREE = 2.5;

interface AsrChar {
  key: string;
  time: number;
  /** Время сбито — для сопоставления годится, как якорь нет. */
  broken: boolean;
}

const KANJI = /[㐀-鿿豈-﫿]/;

/** Ключ для сравнения: катакана как хирагана, полноширинное как обычное. Знаки препинания — null. */
function keyOf(char: string): string | null {
  if (/[\s\p{P}\p{S}]/u.test(char)) return null;
  const code = char.charCodeAt(0);
  if (code >= 0x30a1 && code <= 0x30f6) return String.fromCharCode(code - 0x60);
  if (code >= 0xff01 && code <= 0xff5e) return String.fromCharCode(code - 0xfee0).toLowerCase();
  return char.toLowerCase();
}

const flatLength = (text: string): number => text.replace(/\s+/g, '').length;

/** Строка с невозможным темпом: огромный кусок текста за секунду. */
export function isBroken(cue: TrackCue): boolean {
  const chars = flatLength(cue.text);
  if (chars < 12) return false;
  const words = cue.words;
  const span =
    words && words.length >= 2
      ? (words[words.length - 1]?.start ?? cue.start) - (words[0]?.start ?? cue.start) + 0.4
      : cue.end - cue.start;
  return chars / Math.max(0.05, span) > MAX_RATE;
}

/** Каждый знак автосубтитров со своим временем — внутри слова время идёт равномерно. */
function asrChars(cues: TrackCue[]): AsrChar[] {
  const chars: AsrChar[] = [];
  for (const cue of cues) {
    const broken = isBroken(cue);
    const units = cue.words && cue.words.length > 0 ? cue.words : [{ text: cue.text, start: cue.start }];
    for (const [index, unit] of units.entries()) {
      const letters = Array.from(unit.text).filter((char) => !/\s/.test(char));
      if (letters.length === 0) continue;
      const next = units[index + 1]?.start ?? cue.end;
      const span = Math.max(0, Math.min(next - unit.start, letters.length / 4));
      for (const [position, char] of letters.entries()) {
        const key = keyOf(char);
        if (key) chars.push({ key, time: unit.start + (span * position) / letters.length, broken });
      }
    }
  }
  return chars;
}

/**
 * Выравнивание фразы по куску автосубтитров: пары (номер знака фразы, номер знака там).
 *
 * Не просто самая длинная общая подпоследовательность: та не видит времени и, когда
 * фраза в речи повторяется («僕は今日も元気ですよ» трижды подряд), склеивает начало из
 * одного повтора и конец из другого. Здесь фраза ложится на автосубтитры одним
 * сплошным куском: пропуски в автосубтитрах внутри него штрафуются, а совпадение
 * весит тем меньше, чем дальше оно от времени, где фраза ожидается. Поэтому из
 * повторов выбирается ближайший. Неверно расслышанные знаки идут как замены — так
 * кусок остаётся сплошным и там, где автосубтитры ошиблись.
 */
function alignToAsr(work: PhraseWork, b: AsrChar[]): Array<[number, number]> {
  const a = work.keys;
  const n = a.length;
  const m = b.length;
  if (n === 0 || m === 0) return [];
  const width = m + 1;
  const score = new Float32Array((n + 1) * width);
  // 0 — по диагонали (совпадение или замена), 1 — знак фразы без пары, 2 — пропуск в автосубтитрах.
  const move = new Uint8Array((n + 1) * width);
  const SUBSTITUTE = -0.4;
  const SKIP_PHRASE = -0.7;
  const SKIP_ASR = -0.7;
  for (let i = 1; i <= n; i += 1) {
    const key = a[i - 1] ?? null;
    // Знак препинания не звучит — пропустить его ничего не стоит.
    const skipPhrase = key === null ? 0 : SKIP_PHRASE;
    score[i * width] = score[(i - 1) * width]! + skipPhrase;
    move[i * width] = 1;
    const want = expected(work, i - 1);
    for (let j = 1; j <= m; j += 1) {
      const char = b[j - 1]!;
      const pair =
        key !== null && key === char.key ? 2 - Math.min(1.6, Math.abs(char.time - want) / 2.5) : key === null ? -Infinity : SUBSTITUTE;
      const diagonal = score[(i - 1) * width + j - 1]! + pair;
      const up = score[(i - 1) * width + j]! + skipPhrase;
      // Пропуск внутри фразы штрафуется; до её начала (строка 0) пропуски бесплатны.
      const left = score[i * width + j - 1]! + SKIP_ASR;
      let best = diagonal;
      let how = 0;
      if (up > best) {
        best = up;
        how = 1;
      }
      if (left > best) {
        best = left;
        how = 2;
      }
      score[i * width + j] = best;
      move[i * width + j] = how;
    }
  }
  // Хвост автосубтитров после фразы тоже бесплатен: конец — лучшая клетка последней строки.
  let end = 0;
  for (let j = 1; j <= m; j += 1) if (score[n * width + j]! > score[n * width + end]!) end = j;
  const pairs: Array<[number, number]> = [];
  for (let i = n, j = end; i > 0; ) {
    const how = j === 0 ? 1 : move[i * width + j]!;
    if (how === 0) {
      if (a[i - 1] !== null && a[i - 1] === b[j - 1]?.key) pairs.push([i - 1, j - 1]);
      i -= 1;
      j -= 1;
    } else if (how === 1) i -= 1;
    else j -= 1;
  }
  return pairs.reverse();
}

interface PhraseWork {
  phrase: RawPhrase;
  /** Знаки фразы без пробелов и ключи для сравнения. */
  letters: string[];
  keys: Array<string | null>;
  /** Сдвиг времени Gemini относительно автосубтитров. */
  offset: number;
  anchors: Anchor[];
}

interface Anchor {
  at: number;
  time: number;
  /** Номер знака автосубтитров; у достроенных якорей его нет. */
  asr?: number;
}

/** Ожидаемое время знака по шкале Gemini. */
function expected(work: PhraseWork, at: number): number {
  const { start, end } = work.phrase;
  return start + work.offset + ((end - start) * at) / Math.max(1, work.letters.length);
}

/** Якоря фразы среди знаков автосубтитров в окне вокруг ожидаемого времени. */
function findAnchors(work: PhraseWork, asr: AsrChar[], window: number): Anchor[] {
  const from = work.phrase.start + work.offset - window;
  const to = work.phrase.end + work.offset + window;
  const first = asr.findIndex((char) => char.time >= from);
  if (first < 0) return [];
  let last = first;
  while (last < asr.length && asr[last]!.time <= to) last += 1;
  const slice = asr.slice(first, last);
  const pairs = alignToAsr(work, slice);
  const matched = new Map(pairs.map(([at, j]) => [at, j]));
  const anchors: Anchor[] = [];
  for (const [at, j] of pairs) {
    const char = slice[j]!;
    if (char.broken) continue;
    // Одиночное совпадение каны — скорее случайность; кусок из двух знаков или кандзи — нет.
    const run = matched.get(at - 1) === j - 1 || matched.get(at + 1) === j + 1;
    if (!run && !KANJI.test(work.letters[at] ?? '')) continue;
    anchors.push({ at, time: char.time, asr: first + j });
  }
  return anchors;
}

/**
 * Насколько шкала Gemini у этой фразы расходится с автосубтитрами.
 *
 * Каждая пара соседних знаков фразы ищется в автосубтитрах в широком окне, и каждое
 * найденное место голосует за свой сдвиг (с шагом полсекунды). Побеждает сдвиг с
 * наибольшим числом голосов, при равенстве — наименьший: если фраза в речи
 * повторяется, повтор даёт столько же голосов, но дальше от ожидаемого места.
 */
function voteShift(work: PhraseWork, asr: AsrChar[]): number | null {
  const from = work.phrase.start + work.offset - WIDE;
  const to = work.phrase.end + work.offset + WIDE;
  const first = asr.findIndex((char) => char.time >= from);
  if (first < 0) return null;
  const votes = new Map<number, number>();
  for (let at = 0; at + 1 < work.keys.length; at += 1) {
    const a = work.keys[at];
    const b = work.keys[at + 1];
    if (a === null || b === null) continue;
    const want = expected(work, at);
    for (let j = first; j + 1 < asr.length && asr[j]!.time <= to; j += 1) {
      const char = asr[j]!;
      if (char.broken || char.key !== a || asr[j + 1]!.key !== b) continue;
      const bin = Math.round((char.time - want) * 2) / 2;
      votes.set(bin, (votes.get(bin) ?? 0) + 1);
    }
  }
  let best: number | null = null;
  let bestVotes = 0;
  for (const [bin, count] of votes) {
    // Соседние полсекунды — тот же сдвиг: темп внутри фразы у шкал немного разный.
    // Большой сдвиг у Gemini — редкость: дальние совпадения весят меньше ближних.
    const total =
      (count + 0.5 * ((votes.get(bin - 0.5) ?? 0) + (votes.get(bin + 0.5) ?? 0))) / (1 + Math.abs(bin) / 6);
    if (total > bestVotes || (total === bestVotes && best !== null && Math.abs(bin) < Math.abs(best))) {
      best = bin;
      bestVotes = total;
    }
  }
  return bestVotes >= 2 ? best : null;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

/**
 * Несовпавшие куски между якорями — это места, где автосубтитры ослышались:
 * «ねアンカーアンケート» вместо «日本語 con てっぺい». Звучат они ровно тогда, когда
 * звучали неверные слова, поэтому исправленный кусок раскладывается по времени этих
 * слов, а не равномерно между якорями. Сбитые строки для этого не годятся.
 */
function fillGaps(works: PhraseWork[], asr: AsrChar[]): void {
  /**
   * Разложить знаки по времени куска автосубтитров — только если это тот же кусок речи:
   * по длине сопоставимо, строки не сбиты, и время согласно со шкалой Gemini.
   * Иначе (автосубтитры здесь потеряли или перенесли текст) знаки останутся на шкале Gemini.
   */
  const place = (all: Array<{ work: PhraseWork; at: number }>, gap: AsrChar[]): void => {
    // Знаки препинания не звучат — им время достанется по соседям.
    const span = all.filter(({ work, at }) => work.keys[at] !== null);
    const count = span.length;
    if (count === 0 || gap.length === 0) return;
    if (gap.length < count * 0.5 || gap.length > count * 2 || gap.some((char) => char.broken)) return;
    const times = span.map((_, offset) => gap[Math.floor((offset * gap.length) / count)]!.time);
    const agree = span.every(({ work, at }, offset) => Math.abs(times[offset]! - expected(work, at)) <= AGREE);
    if (!agree) return;
    for (const [offset, letter] of span.entries()) letter.work.anchors.push({ at: letter.at, time: times[offset]! });
  };
  const letters: Array<{ work: PhraseWork; at: number }> = [];
  const anchorAt = new Map<string, Anchor>();
  for (const work of works) {
    for (const anchor of work.anchors) anchorAt.set(`${letters.length + anchor.at}`, anchor);
    for (let at = 0; at < work.letters.length; at += 1) letters.push({ work, at });
  }
  const positions = [...anchorAt.keys()].map(Number).sort((a, b) => a - b);
  for (let index = 0; index + 1 < positions.length; index += 1) {
    const p1 = positions[index]!;
    const p2 = positions[index + 1]!;
    const a1 = anchorAt.get(String(p1))?.asr;
    const a2 = anchorAt.get(String(p2))?.asr;
    if (p2 - p1 < 2 || a1 === undefined || a2 === undefined || a2 - a1 < 2) continue;
    const gap = asr.slice(a1 + 1, a2);
    place(letters.slice(p1 + 1, p2), gap);
  }
  // Края отрывка: до первого якоря и после последнего — по словам автосубтитров рядом,
  // если их там примерно столько, сколько нужно на этот кусок речи.
  const edge = (from: number, count: number, gap: AsrChar[]): void => place(letters.slice(from, from + count), gap);
  const firstPos = positions[0];
  const lastPos = positions[positions.length - 1];
  const firstAnchor = firstPos === undefined ? undefined : anchorAt.get(String(firstPos));
  const lastAnchor = lastPos === undefined ? undefined : anchorAt.get(String(lastPos));
  if (firstPos !== undefined && firstAnchor?.asr !== undefined) {
    const reach = firstAnchor.time - (firstPos / RATE) * 2 - 0.5;
    edge(0, firstPos, asr.slice(0, firstAnchor.asr).filter((char) => char.time >= reach));
  }
  if (lastPos !== undefined && lastAnchor?.asr !== undefined) {
    const count = letters.length - lastPos - 1;
    const reach = lastAnchor.time + (count / RATE) * 2 + 0.5;
    edge(lastPos + 1, count, asr.slice(lastAnchor.asr + 1).filter((char) => char.time <= reach));
  }
  for (const work of works) work.anchors.sort((a, b) => a.at - b.at);
}

/** Время каждого знака фразы: по якорям, а без них — по шкале Gemini. */
function letterTimes(work: PhraseWork): number[] {
  const count = work.letters.length;
  const anchors = work.anchors;
  const times = new Array<number>(count);
  if (anchors.length === 0) {
    const start = work.phrase.start + work.offset;
    const end = Math.max(start + 0.3, work.phrase.end + work.offset);
    for (let at = 0; at < count; at += 1) times[at] = start + ((end - start) * at) / Math.max(1, count);
    return times;
  }
  const first = anchors[0]!;
  const last = anchors[anchors.length - 1]!;
  // Края без якорей — с обычным темпом речи, но не дальше, чем позволяет Gemini.
  // Но и не быстрее FAST_RATE: иначе кусок сжался бы в точку, и подсветка его проскочила бы.
  for (let at = 0; at < first.at; at += 1) {
    const span = first.at - at;
    times[at] = Math.min(Math.max(first.time - span / RATE, expected(work, at) - 1), first.time - span / FAST_RATE);
  }
  for (let index = 0; index < anchors.length; index += 1) {
    const a = anchors[index]!;
    const b = anchors[index + 1];
    times[a.at] = a.time;
    if (!b) continue;
    for (let at = a.at + 1; at < b.at; at += 1) times[at] = a.time + ((b.time - a.time) * (at - a.at)) / (b.at - a.at);
  }
  for (let at = last.at + 1; at < count; at += 1) {
    const span = at - last.at;
    times[at] = Math.max(Math.min(last.time + span / RATE, expected(work, at) + 1), last.time + span / FAST_RATE);
  }
  // Время внутри фразы только растёт.
  for (let at = 1; at < count; at += 1) times[at] = Math.max(times[at]!, times[at - 1]!);
  return times;
}

const segmenter = new Intl.Segmenter('ja', { granularity: 'word' });

/** Слова фразы для караоке: начало слова — время его первого знака. */
function wordsOf(text: string, times: number[]): Array<{ text: string; start: number }> {
  const words: Array<{ text: string; start: number }> = [];
  let seen = 0;
  for (const part of segmenter.segment(text)) {
    const tail = words[words.length - 1];
    const letters = part.segment.replace(/\s+/g, '').length;
    // Знаки препинания и пробелы прилипают к предыдущему слову: им звучать нечему.
    if ((!part.isWordLike || letters === 0) && tail) tail.text += part.segment;
    else words.push({ text: part.segment, start: times[Math.min(seen, times.length - 1)] ?? 0 });
    seen += letters;
  }
  if (words[0]) words[0].text = words[0].text.trimStart();
  return words;
}

/**
 * Исправленные реплики отрывка.
 * @param phrases фразы Gemini — время от начала видео (или от начала отрывка: это узнаётся само)
 * @param cues автосубтитры вокруг отрывка — с запасом по краям
 * @param clipStart начало отрывка, секунды
 */
export function alignPhrases(phrases: RawPhrase[], cues: TrackCue[], clipStart: number): TrackCue[] {
  const asr = asrChars(cues);
  const works: PhraseWork[] = phrases
    .filter((phrase) => phrase.text.trim())
    .map((phrase) => {
      const letters = Array.from(phrase.text).filter((char) => !/\s/.test(char));
      return { phrase, letters, keys: letters.map(keyOf), offset: 0, anchors: [] };
    });
  if (works.length === 0) return [];

  // Время могло прийти от начала отрывка, а не видео — тогда все фразы раньше отрывка.
  if (clipStart > 30 && median(works.map((work) => work.phrase.start)) < clipStart - 5) {
    for (const work of works) work.offset = clipStart;
  }

  // Первый проход — широкое окно: насколько шкала Gemini расходится с автосубтитрами.
  const residuals = works.map((work) => voteShift(work, asr));
  // Сдвиг каждой фразы — медиана по соседям: так снимается и общий сдвиг, и уплывание.
  for (const [index, work] of works.entries()) {
    const near: number[] = [];
    for (let other = Math.max(0, index - 6); other <= Math.min(works.length - 1, index + 6); other += 1) {
      const value = residuals[other];
      if (value !== null && value !== undefined) near.push(value);
    }
    if (near.length >= 2) work.offset += Math.max(-WIDE, Math.min(WIDE, median(near)));
  }

  // Второй проход — узкое окно вокруг подстроенного времени. Якоря по всему отрывку
  // должны идти по возрастанию времени; выбивающиеся отбрасываем.
  let previous = -Infinity;
  for (const work of works) {
    const found = findAnchors(work, asr, NARROW).filter(
      (anchor) => Math.abs(anchor.time - expected(work, anchor.at)) <= AGREE,
    );
    // Пара случайных совпадений вроде «ます» — не опора: якорей должно быть заметное число.
    const enough = found.length >= Math.min(3, Math.max(2, Math.ceil(work.letters.length * 0.3)));
    work.anchors = (enough ? found : []).filter((anchor) => {
      if (anchor.time < previous) return false;
      previous = anchor.time;
      return true;
    });
  }

  fillGaps(works, asr);

  const result: TrackCue[] = [];
  for (const work of works) {
    const times = letterTimes(work);
    const previousCue = result[result.length - 1];
    let start = times[0] ?? work.phrase.start + work.offset;
    if (previousCue && start < previousCue.start + 0.05) start = previousCue.start + 0.05;
    for (let at = 0; at < times.length; at += 1) times[at] = Math.max(times[at]!, start);
    const lastTime = times[times.length - 1] ?? start;
    const end = Math.max(lastTime + 0.6, work.phrase.end + work.offset, start + 0.4);
    const cue: TrackCue = { start, end, text: work.phrase.text.trim() };
    const words = wordsOf(work.phrase.text.trim(), times);
    if (words.length >= 2) cue.words = words;
    result.push(cue);
  }
  // Реплика не тянется дальше начала следующей.
  for (const [index, cue] of result.entries()) {
    const next = result[index + 1];
    if (next && cue.end > next.start) cue.end = Math.max(cue.start + 0.2, next.start);
  }
  return result;
}
