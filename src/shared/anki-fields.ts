import type { CardFields } from '../types';

/**
 * Сопоставление полей произвольного типа заметки с тем, что мы умеем заполнять.
 *
 * Правила намеренно упорядочены по приоритету: русскоязычные варианты идут первыми,
 * поэтому в Kaishi Mining заполнится «Word Meaning (Russian)», а английское
 * «Word Meaning» останется нетронутым — его наполняет Yomitan из своих словарей.
 *
 * Интонация (Pitch Accent) берётся из словаря интонации, если он установлен; частотность
 * и Pitch Accent Notes не заполняются.
 */
/** Только поля заметки: tokens, sentencePlain и wordAudioData — служебные данные. */
type CardKey = Exclude<keyof CardFields, 'tokens' | 'sentencePlain' | 'wordAudioData'>;

interface FieldRule {
  key: CardKey;
  patterns: RegExp[];
}

const RULES: FieldRule[] = [
  {
    key: 'furigana',
    // только слово: поле фуриганы предложения обрабатывается отдельно, ниже
    patterns: [/^(?!.*sentence).*(word\s*)?furigana.*$/i, /^expression\s*furigana$/i],
  },
  {
    // Картинка кадра, если её удалось снять с <video>
    key: 'picture',
    patterns: [/^(picture|image|screenshot|изображение|картинка)$/i],
  },
  {
    // Только озвучка слова: Sentence Audio остаётся за asbplayer, его не трогаем
    key: 'wordAudio',
    patterns: [/^(word\s*)?audio$/i, /^(term|expression)\s*audio$/i, /^озвучка$/i],
  },
  {
    // Аудио фразы — только если его записали в панели; иначе поле не трогается.
    key: 'sentenceAudio',
    patterns: [/^sentence\s*audio$/i, /^аудио предложения$/i],
  },
  {
    key: 'sentenceTranslation',
    patterns: [
      /sentence.*(russian|перевод)/i,
      /^sentence\s*(translation|meaning)$/i,
      /^перевод предложения$/i,
    ],
  },
  {
    key: 'meaning',
    patterns: [
      /(word|term)?\s*meaning.*russian/i,
      /^meaning.*russian$/i,
      /^(word|term)?\s*meaning$/i,
      /^(definition|glossary|значение)$/i,
    ],
  },
  {
    // Якорь на начало строки: «Pitch Accent Notes (Russian)» — не наше поле,
    // питч-акцент мы не считаем и портить его комментарием нельзя.
    key: 'notes',
    patterns: [/^notes\b.*russian/i, /^notes$/i, /^(комментарий|заметки)$/i],
  },
  {
    // Только само поле интонации: «Pitch Accent Notes» — комментарии людей, его не трогаем.
    key: 'pitch',
    patterns: [/^(word\s*)?pitch(\s*accent)?$/i, /^(питч|интонация|ударение)$/i],
  },
  {
    key: 'reading',
    patterns: [/^(word\s*)?reading$/i, /^kana$/i, /^чтение$/i],
  },
  {
    key: 'term',
    patterns: [/^(term|word|vocab|vocabulary|target\s*word)$/i, /^слово$/i],
  },
  {
    // Одно значение на два поля: expression и cloze-body в cloze-типах заполняются одинаково.
    key: 'surface',
    patterns: [/^(expression|cloze-?body)$/i],
  },
  {
    key: 'surfaceReading',
    patterns: [/^cloze-?body-?kana$/i],
  },
  {
    /*
     * И Sentence, и Sentence Furigana получают одно и то же — предложение без разметки чтений.
     * Шаблоны вроде Kaishi выводят предложение именно через {{furigana:Sentence Furigana}},
     * и при пустом поле оно вообще не показывается. Фильтр furigana: печатает обычный текст
     * как есть, поэтому предложение видно, а подписей над кандзи нет — читать приходится самому.
     */
    key: 'sentence',
    patterns: [/^sentence(\s*furigana)?$/i, /^предложение$/i],
  },
  {
    key: 'clozePrefix',
    patterns: [/^cloze-?prefix$/i],
  },
  {
    key: 'clozeSuffix',
    // в типе заметки пользователя поле называется close-suffix — учитываем обе орфографии
    patterns: [/^cl[oa]?[sz]e-?suffix$/i],
  },
  {
    key: 'conjugation',
    patterns: [/^conjugation$/i, /^спряжение$/i],
  },
  {
    key: 'url',
    patterns: [/^url$/i, /^link$/i, /^источник$/i],
  },
];

/**
 * Поле заметки -> ключ наших данных.
 *
 * Шаблоны внутри правила упорядочены по приоритету: срабатывает первый, под который
 * вообще нашлись поля. Благодаря этому «Word Meaning (Russian)» вытесняет английское
 * «Word Meaning», но одно значение при этом может попасть сразу в несколько полей
 * одного приоритета (expression и cloze-body).
 */
export function mapFields(fieldNames: string[]): Map<string, CardKey> {
  const mapping = new Map<string, CardKey>();

  for (const rule of RULES) {
    for (const pattern of rule.patterns) {
      const matches = fieldNames.filter((name) => !mapping.has(name) && pattern.test(name.trim()));
      if (matches.length === 0) continue;
      for (const name of matches) mapping.set(name, rule.key);
      break;
    }
  }

  return mapping;
}

/** Готовые значения полей заметки для выбранного типа. */
export function fillFields(fieldNames: string[], card: CardFields): Record<string, string> {
  const mapping = mapFields(fieldNames);
  const result: Record<string, string> = {};
  for (const [fieldName, key] of mapping) {
    const value = card[key];
    if (value) result[fieldName] = value;
  }
  return result;
}
