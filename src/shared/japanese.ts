/** Хирагана, катакана, CJK-идеограммы, полуширинная катакана, японская пунктуация. */
export const JAPANESE_CHAR = /[぀-ゟ゠-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿ｦ-ﾝ]/;

/** Непрерывные японские последовательности — используются для подсветки в ответе модели. */
export const JAPANESE_RUN = /[぀-ゟ゠-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿ｦ-ﾝ々ー、。「」『』]+/g;

/** Только иероглифы, без каны: по ним решаем, нужно ли вообще показывать чтение. */
const KANJI = /[㐀-䶿一-鿿豈-﫿々]/;

/** Чтение осмысленно лишь там, где есть кандзи: подписывать каной кану незачем. */
export function hasKanji(text: string): boolean {
  return KANJI.test(text);
}

/**
 * Кандзи фрагмента по порядку. Список уходит в запрос: модели ошибаются в счёте
 * знаков (в 大丈夫 «видят» два вместо трёх), а готовый перечень ошибиться не даёт.
 */
export function kanjiOf(text: string): string[] {
  return Array.from(text).filter((char) => KANJI.test(char));
}

export function containsJapanese(text: string): boolean {
  return JAPANESE_CHAR.test(text);
}

/** Схлопывает переносы строк и повторные пробелы — субтитры часто приходят многострочными. */
export function collapseWhitespace(text: string): string {
  return text.replace(/[\s　]+/g, ' ').trim();
}

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/** Чем кончается японское предложение. Перенос строки считаем границей наравне с точкой. */
export const SENTENCE_BOUNDARY = /[。．｡!！?？…‥\n\r]/;

/** Закрывающие кавычки и скобки: точка перед ними принадлежит цитате, а не фразе. */
const CLOSING_QUOTE = /[」』）)】〉》”’]/;

/**
 * Настоящая ли это граница предложения.
 *
 * Точка внутри кавычек фразу не заканчивает: в 「どうしよう。」と思って… предложение
 * одно. Без этой проверки срез начинался сразу после такой точки и оставлял висячую
 * кавычку в начале — 「」と思って…」, — а сама цитата в контекст не попадала.
 */
export function isBoundary(text: string, index: number): boolean {
  if (!SENTENCE_BOUNDARY.test(text[index] ?? '')) return false;
  return !CLOSING_QUOTE.test(text[index + 1] ?? '');
}

/**
 * Предложение, внутри которого лежит кусок [start, end).
 *
 * Нужно в двух местах сразу: content script режет им контекст на странице, а фон —
 * предложение для заметки Anki. Правило одно, и расходиться они не должны.
 *
 * Абзац без единой точки подрезается симметрично вокруг самого куска: иначе
 * вернулся бы весь абзац целиком, а это ровно то, чего мы избегаем.
 */
export function sentenceAround(text: string, start: number, end: number, max: number): string {
  const [from, to] = sentenceBounds(text, start, end, max);
  return text.slice(from, to);
}

/** То же, что sentenceAround, но границами: по ним находятся соседние предложения. */
export function sentenceBounds(text: string, start: number, end: number, max: number): [number, number] {
  let from = start;
  while (from > 0 && !isBoundary(text, from - 1)) from -= 1;

  let to = end;
  while (to < text.length && !isBoundary(text, to)) to += 1;
  if (to < text.length) to += 1; // включаем саму точку

  if (to - from > max) {
    const pad = Math.floor((max - (end - start)) / 2);
    from = Math.max(from, start - Math.max(pad, 40));
    to = Math.min(to, end + Math.max(pad, 40));
  }

  return [from, to];
}
