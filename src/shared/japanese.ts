/** Хирагана, катакана, CJK-идеограммы, полуширинная катакана, японская пунктуация. */
export const JAPANESE_CHAR = /[぀-ゟ゠-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿ｦ-ﾝ]/;

/** Непрерывные японские последовательности — используются для подсветки в ответе модели. */
export const JAPANESE_RUN = /[぀-ゟ゠-ヿㇰ-ㇿ㐀-䶿一-鿿豈-﫿ｦ-ﾝ々ー、。「」『』]+/g;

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
