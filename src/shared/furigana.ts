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

/**
 * Собирает фуригану в формате Anki по паре «слово + чтение каной».
 *
 *   終わらせる + おわらせる -> 終[お]わらせる
 *   食べ物     + たべもの   -> 食[た]べ 物[もの]
 *
 * Читать чтение у модели надёжнее, чем просить сразу разметку: выравнивание по
 * кана-якорям делается здесь и не зависит от того, помнит ли модель синтаксис Anki.
 * Если выравнивание не сходится — возвращаем безопасный общий вариант слово[чтение].
 */
export function buildFurigana(word: string, reading: string): string {
  const base = word.trim();
  const kana = reading.trim();
  if (!base || !kana || base === kana) return base;
  if (![...base].some((char) => !isKana(char))) return base; // слово целиком каной

  const segments = segment(base);
  const fallback = `${base}[${kana}]`;
  let result = '';
  let position = 0;

  for (let index = 0; index < segments.length; index += 1) {
    const current = segments[index];
    if (!current) return fallback;

    if (!current.kanji) {
      if (!kana.startsWith(current.text, position)) return fallback;
      result += current.text;
      position += current.text.length;
      continue;
    }

    const next = segments[index + 1];
    let end: number;
    if (!next) {
      end = kana.length;
    } else {
      // Следующий сегмент — кана: она и служит якорем для конца чтения кандзи.
      const anchor = kana.indexOf(next.text, position + 1);
      if (anchor < 0) return fallback;
      end = anchor;
    }
    if (end <= position) return fallback;

    // Anki отделяет группу с чтением пробелом, иначе фуригана «съезжает» на кану слева.
    result += `${result ? ' ' : ''}${current.text}[${kana.slice(position, end)}]`;
    position = end;
  }

  return position === kana.length ? result : fallback;
}
