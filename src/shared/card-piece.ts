/**
 * Какой кусок предложения идёт в карточку.
 *
 * Разбору нужен весь контекст, а учить по фразе в полторы сотни знаков нельзя: ради одного
 * слова пришлось бы каждый раз читать и слушать несколько мыслей. Поэтому:
 *  - выделили фразу — в карточку идёт ровно она;
 *  - выделили слово — законченный кусок вокруг него, примерно до сорока знаков.
 * Дальше кусок можно сделать короче или длиннее кнопками.
 */

export type Piece = [from: number, to: number];

/** Короткое предложение не режем вовсе. */
const WHOLE = 42;
/** Такое длинное выделение — уже готовая фраза, а не слово. */
const PHRASE = 12;
/** Дальше этой длины кусок без запятых делим сами: у автосубтитров знаков нет. */
const LONG = 24;

const PAUSE = /[、，,､\s]/;
const END = /[。．｡！!？?…‥]/;
const CLOSING = /[」』）)】〉》”’。．｡！!？?…‥、，,､\s]/;
/** После этих слов мысль продолжается: на них кусок лучше не заканчивать. */
const HANGING = /(?<!けれど)(?:[はがをにでとものへや]|って|ては|では|には|とは)$/;
/** После частиц и связок можно разрезать длинный кусок без запятых. */
const BREAK_AFTER = /^(?:は|が|を|に|で|と|も|へ|から|まで|ので|のに|けど|けれど|けれども|たら|ば|て|って|し|ね|よ)$/;

const letters = (text: string): number => text.replace(/[\s\p{P}]/gu, '').length;

/** Края без пробелов и запятых: «、一般的に…前提に、» → «一般的に…前提に». */
function tidy(text: string, [from, to]: Piece): Piece {
  let start = from;
  let end = to;
  while (start < end && PAUSE.test(text[start] ?? '')) start += 1;
  while (end > start && PAUSE.test(text[end - 1] ?? '')) end -= 1;
  return [start, end];
}

let segmenter: Intl.Segmenter | null = null;

/** Границы частей: после запятых и концов фраз; длинное без запятых — по словам. */
function cuts(text: string): number[] {
  const points = [0];
  const push = (at: number): void => {
    if (at > points[points.length - 1]!) points.push(at);
  };
  const close = (to: number): void => {
    const from = points[points.length - 1]!;
    if (to - from > LONG) {
      segmenter ??= new Intl.Segmenter('ja', { granularity: 'word' });
      let last = from;
      for (const { segment, index } of segmenter.segment(text.slice(from, to))) {
        const at = from + index + segment.length;
        // Не мельчим: по обе стороны разреза должно остаться хотя бы по восемь знаков.
        if (at - last >= 8 && to - at >= 8 && BREAK_AFTER.test(segment)) {
          push(at);
          last = at;
        }
      }
    }
    push(to);
  };
  for (let index = 0; index < text.length; index += 1) {
    if (!PAUSE.test(text[index]!) && !END.test(text[index]!)) continue;
    // Запятая внутри числа — не пауза.
    if (/[,，]/.test(text[index]!) && /\d/.test(text[index - 1] ?? '') && /\d/.test(text[index + 1] ?? '')) continue;
    while (index + 1 < text.length && CLOSING.test(text[index + 1]!)) index += 1;
    close(index + 1);
  }
  close(text.length);
  return points;
}

/** Насколько кусок годится для карточки: законченный, не длинный, без обрывков по краям. */
function quality(text: string, from: number, to: number): number {
  const size = to - from;
  let score = 0;
  if (to >= text.length) score += 12;
  else if (END.test(text.slice(from, to).trim().slice(-1))) score += 12;
  else if (HANGING.test(text.slice(from, to).replace(/[、，,､\s]+$/, ''))) score -= 6;
  if (from === 0 || END.test(text.slice(0, from).trim().slice(-1))) score += 4;
  score -= size > 30 ? (size - 30) * 0.4 : (30 - size) * 0.2;
  if (size > 48) score -= (size - 48) * 2;
  // «で、», «ね、» с краю — пустые: карточке от них только шум.
  if (letters(text.slice(from, to).split(/[、，,､]/)[0] ?? '') <= 2) score -= 5;
  return score;
}

/** Номера границ, между которыми целиком лежит кусок. */
function around(points: number[], [from, to]: Piece): [number, number] {
  let first = 0;
  while (first + 1 < points.length && points[first + 1]! <= from) first += 1;
  let last = first + 1;
  while (last < points.length - 1 && points[last]! < to) last += 1;
  return [first, last];
}

/** Кусок вокруг выделенного [from, to) — с него карточка начинает. */
export function cardPiece(text: string, from: number, to: number): Piece {
  if (letters(text.slice(from, to)) >= PHRASE) return tidy(text, [from, to]);
  if (text.length <= WHOLE) return [0, text.length];
  const points = cuts(text);
  const [first, last] = around(points, [from, to]);
  let best: Piece = [points[first]!, points[last]!];
  let bestScore = quality(text, ...best);
  for (let start = first; start >= 0; start -= 1) {
    for (let end = last; end < points.length; end += 1) {
      const score = quality(text, points[start]!, points[end]!);
      if (score > bestScore) {
        bestScore = score;
        best = [points[start]!, points[end]!];
      }
    }
  }
  return tidy(text, best);
}

const same = (a: Piece, b: Piece): boolean => a[0] === b[0] && a[1] === b[1];

/** На одну часть шире — с той стороны, где кусок получится законченнее. null — шире некуда. */
export function widerPiece(text: string, piece: Piece): Piece | null {
  const points = cuts(text);
  const [first, last] = around(points, piece);
  const whole = tidy(text, [points[first]!, points[last]!]);
  // Кусок кончался посреди части — сначала дополняем её саму.
  if (!same(whole, tidy(text, piece))) return whole;
  const options: Piece[] = [];
  if (last < points.length - 1) options.push([points[first]!, points[last + 1]!]);
  if (first > 0) options.push([points[first - 1]!, points[last]!]);
  options.sort((a, b) => quality(text, ...b) - quality(text, ...a));
  return options[0] ? tidy(text, options[0]) : null;
}

/** На одну часть уже; выделенное [from, to) остаётся внутри. null — дальше только само слово. */
export function narrowerPiece(text: string, piece: Piece, keep: Piece): Piece | null {
  const points = cuts(text);
  const [first, last] = around(points, piece);
  const inside = points.filter((point) => point > piece[0] && point < piece[1]);
  const options: Piece[] = [];
  const left = inside.find((point) => point > points[first]!);
  if (left !== undefined && left <= keep[0]) options.push(tidy(text, [left, piece[1]]));
  const right = [...inside].reverse().find((point) => point < points[last]!);
  if (right !== undefined && right >= keep[1]) options.push(tidy(text, [piece[0], right]));
  const fit = options.filter((option) => option[1] > option[0] && !same(option, tidy(text, piece)));
  fit.sort((a, b) => quality(text, ...b) - quality(text, ...a));
  return fit[0] ?? null;
}

/**
 * Поля заметки Anki — это HTML. Текст страницы и ответ модели вставлялись туда как
 * есть: «<» или «&» ломали карточку, а разметка со страницы исполнилась бы в окне Anki.
 */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * Предложение для полей заметки. Целевое слово выделяем прямо в нём: шаблоны Kaishi и
 * Yomitan красят <b> своим акцентным цветом. Куски экранируем до того, как обернуть слово:
 * сам тег должен остаться тегом. sentencePlain сырое — по нему считаются позиции слов.
 */
export function sentenceFields(plain: string, surface: string): { sentence: string; sentencePlain: string; clozePrefix: string; clozeSuffix: string } {
  const at = surface ? plain.indexOf(surface) : -1;
  if (at < 0) return { sentence: escapeHtml(plain), sentencePlain: plain, clozePrefix: '', clozeSuffix: '' };
  const clozePrefix = escapeHtml(plain.slice(0, at));
  const clozeSuffix = escapeHtml(plain.slice(at + surface.length));
  return { sentence: `${clozePrefix}<b>${escapeHtml(surface)}</b>${clozeSuffix}`, sentencePlain: plain, clozePrefix, clozeSuffix };
}
