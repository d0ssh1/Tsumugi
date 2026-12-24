const KANA = /[ぁ-ゟ゠-ヿー]/;

function isKana(char: string): boolean {
  return KANA.test(char);
}

interface Segment {
  text: string;
  kanji: boolean;
}

function segment(word: string): Segment[] {
  const segments: Segment[] = [];
  for (const char of word) {
    const kanji = !isKana(char);
    const last = segments[segments.length - 1];
    if (last && last.kanji === kanji) last.text += char;
    else segments.push({ text: char, kanji });
  }
  return segments;
}

/** Кусок слова: у кандзи есть чтение, у каны оно пустое. */
export interface FuriganaPart {
  text: string;
  ruby: string;
}

const toHiragana = (text: string): string =>
  text.replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60));

/**
 * Раскладывает чтение по кандзи: 忘れてしまう + わすれてしまう -> 忘(わす) れてしまう.
 * Кана слова служит якорями; катакана и хирагана при сравнении равны. Не сошлось —
 * всё чтение встаёт над словом целиком.
 */
export function furiganaParts(word: string, reading: string): FuriganaPart[] {
  const base = word.trim();
  const kana = reading.trim();
  if (!base) return [];
  if (!kana || base === kana || [...base].every(isKana)) return [{ text: base, ruby: '' }];

  const segments = segment(base);
  const pattern = segments.map(({ text, kanji }) => (kanji ? '(.+?)' : toHiragana(text))).join('');
  const match = new RegExp(`^${pattern}$`, 'd').exec(toHiragana(kana));
  if (!match?.indices) return [{ text: base, ruby: kana }];

  let group = 0;
  return segments.map(({ text, kanji }) => {
    const span = kanji ? match.indices?.[(group += 1)] : undefined;
    return { text, ruby: span ? kana.slice(span[0], span[1]) : '' };
  });
}

/**
 * Собирает фуригану в формате Anki по паре «слово + чтение каной».
 *
 *   終わらせる + おわらせる -> 終[お]わらせる
 *   食べ物     + たべもの   -> 食[た]べ 物[もの]
 *
 * Читать чтение у модели надёжнее, чем просить сразу разметку: выравнивание по
 * кана-якорям делается здесь и не зависит от того, помнит ли модель синтаксис Anki.
 */
export function buildFurigana(word: string, reading: string): string {
  // Anki отделяет группу с чтением пробелом, иначе фуригана «съезжает» на кану слева.
  return furiganaParts(word, reading)
    .map(({ text, ruby }, index) => (ruby ? `${index ? ' ' : ''}${text}[${ruby}]` : text))
    .join('');
}
