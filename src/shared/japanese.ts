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
