import { collapseWhitespace, containsJapanese, hasKanji } from '../../shared/japanese';

/**
 * Разбор ответа модели в структуру для интерфейса.
 *
 * Модель отвечает строками «метка|поля» (см. ANALYSIS_FORMAT). Каждая запись
 * умещается в одну строку, поэтому разбор можно показывать прямо во время стрима:
 * дописалась строка — появилась карточка слова.
 */

const KANA_ONLY = /^[ぁ-ゟ゠-ヿー・]+$/;

/** Скобки, кавычки и прочая пунктуация вокруг единицы — в разбор она не входит. */
const EDGE_PUNCTUATION = /^[\s（）()「」『』【】《》〈〉、。，．,.!?！？…‥・:：;；♪♫“”"'—–\-]+|[\s（）()「」『』【】《》〈〉、。，．,.!?！？…‥・:：;；♪♫“”"'—–\-]+$/g;

export interface AnalysisWord {
  /** Единица ровно так, как она стоит в предложении. */
  surface: string;
  /** Чтение каной — пустое для слов без кандзи. */
  reading: string;
  /** Короткая метка: «сущ.», «частица», «грамматика N3». */
  kind: string;
  meaning: string;
  detail: string;
  /** Словарная форма по мнению модели (入って → 入る:はいる) — для частоты и интонации. */
  lemma?: { term: string; reading: string };
}

export interface Analysis {
  /** Перевод предложения; часть, отвечающая фрагменту, помечена **звёздочками**. */
  translation: string;
  /** Разбор выделенного фрагмента целиком — только в режиме «фрагмент». */
  summary: string;
  words: AnalysisWord[];
  notes: string[];
  /** Всё, что не легло в формат: страховка на случай ответа обычным текстом. */
  prose: string;
}

/** Кусок предложения: либо разобранное слово (с индексом карточки), либо связка между ними. */
export interface SentencePart {
  text: string;
  /** Индекс карточки разбора; -1 — кусок, который модель не разобрала. */
  index: number;
  /** Смещение куска от начала предложения. */
  start: number;
}

function clean(value: string | undefined): string {
  return collapseWhitespace(value ?? '')
    .replace(/\*\*/g, '')
    .replace(/^[•\-–—]\s*/, '');
}

/**
 * В русском предложении полноширинные скобки 「（）」 занимают целый кегль и рвут строку:
 * 「過ぎる（すぎる, превышать）в форме…」 читается с провалами. Внутри пояснений заменяем их
 * обычными и приводим пробелы в порядок. Само японское предложение это не трогает.
 */
function normalizeParens(value: string): string {
  return value
    .replace(/\s*（\s*/g, ' (')
    .replace(/\s*）\s*/g, ') ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s+([,.;:!?»…])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Русские значения модель нередко пишет со строчной — в интерфейсе это выглядит недописанным. */
function sentenceCase(value: string): string {
  const first = value.charAt(0);
  return first && first !== first.toUpperCase() ? first.toUpperCase() + value.slice(1) : value;
}

/** Обычный текст из поля: «|» — служебный разделитель, на экране ему делать нечего. */
function plain(value: string): string {
  return value.split('|').map((part) => clean(part)).filter(Boolean).join(' ');
}

/**
 * Нюансы из одной строки N.
 *
 * Просим по нюансу на строку, но модель нередко пишет все подряд через «|», и палочка
 * попадала в текст. Каждый кусок — отдельный пункт. Исключение — «форма|что она значит»:
 * кусок без русских слов или продолжение со строчной буквы относится к соседнему.
 */
function splitNotes(rest: string): string[] {
  const notes: string[] = [];
  let open = false;
  for (const part of rest.split('|')) {
    const text = clean(part);
    // «N» внутри строки — метка следующего нюанса, а не текст.
    if (!text || /^N$/i.test(text)) continue;
    const last = notes.length - 1;
    if (last >= 0 && (open || (/^[а-яё]/.test(text) && !/[.!?…]$/.test(notes[last]!)))) notes[last] += ` – ${text}`;
    else notes.push(text);
    open = !/[а-яё]/i.test(text);
  }
  return notes.map((note) => sentenceCase(normalizeParens(note)));
}

/** Длина, после которой значение перестаёт быть подписью и становится абзацем. */
const MAX_MEANING = 90;

/** Ярлыки типа из формата разбора: их нельзя принять за уехавшее значение. */
const TYPE_LABEL =
  /^(сущ|глагол|и-прил|い-прил|な-прил|на-прил|частиц|союз|наречие|фраза|грамматика|суффикс|префикс|местоимение|числительное|связка|междометие|счётн)/i;

/** Делит текст после первой законченной фразы: голова остаётся подписью, хвост уходит в пояснение. */
function splitFirstSentence(text: string): [string, string] | null {
  if (text.length <= MAX_MEANING) return null;
  const at = text.search(/[.!?…]\s+\S/);
  if (at < 0) return null;

  const head = text.slice(0, at + 1).trim();
  const tail = text.slice(at + 1).trim();
  return head && tail ? [head, tail] : null;
}

/**
 * Возвращает поля на свои места.
 *
 * У частиц модель обычно пропускает поле типа — у 「に」 и 「が」 тип и значение для неё
 * одно и то же. Поля тогда съезжают: значение оказывается в «типе», пояснение — в
 * «значении», а последнее поле пустует. Карточка из-за этого теряла раскрывашку и
 * вываливала абзац прямо в заголовок: рядом с обычными карточками это выглядело как
 * пропавший спойлер. Сдвигаем поля обратно, длинное всегда прячем под раскрывашку.
 */
function balance(word: AnalysisWord): AnalysisWord {
  let { kind, meaning, detail } = word;

  if (!detail && meaning.length > MAX_MEANING && kind && !TYPE_LABEL.test(kind)) {
    detail = meaning;
    meaning = sentenceCase(normalizeParens(kind));
    kind = '';
  }

  // Типа не было вовсе — подписью оставляем первую фразу, остальное уходит вниз.
  if (!detail) {
    const split = splitFirstSentence(meaning);
    if (split) [meaning, detail] = split;
  }

  return { ...word, kind, meaning, detail: sentenceCase(detail) };
}

/**
 * @param raw   всё, что пришло от модели к этому моменту
 * @param final поток завершён; пока нет — последняя строка может быть недописана
 */
export function parseAnalysis(raw: string, final: boolean): Analysis {
  const lines = raw.split('\n');
  if (!final) lines.pop();

  const analysis: Analysis = { translation: '', summary: '', words: [], notes: [], prose: '' };
  const prose: string[] = [];

  for (const line of lines) {
    const text = line.trim();
    if (!text) continue;

    const bar = text.indexOf('|');
    const tag = bar > 0 ? text.slice(0, bar).trim().toUpperCase() : '';
    const rest = bar > 0 ? text.slice(bar + 1) : '';

    if (tag === 'T') {
      analysis.translation = sentenceCase(plain(rest));
    } else if (tag === 'S') {
      analysis.summary = sentenceCase(normalizeParens(plain(rest)));
    } else if (tag === 'N') {
      analysis.notes.push(...splitNotes(rest));
    } else if (tag === 'W') {
      const word = parseWord(rest);
      if (word) analysis.words.push(word);
    } else {
      prose.push(text);
    }
  }

  analysis.prose = prose.join('\n');
  return analysis;
}

function parseWord(rest: string): AnalysisWord | null {
  const parts = rest.split('|');
  // Знаки препинания по краям модель иногда прихватывает к слову — обрезаем их,
  // иначе единица не найдётся в предложении и карточка повиснет отдельно.
  const surface = clean(parts[0]).replace(EDGE_PUNCTUATION, '');
  // Разбирать «?», «B» или пометку говорящего «（女子）» незачем: карточки с ними
  // только засоряют разбор. Оставляем лишь то, в чём есть японский текст.
  if (!surface || !containsJapanese(surface)) return null;

  // «はいって → 入る:はいる»: чтение формы из текста и словарная форма, которую назвала
  // модель. Словарную форму потом проверяют правила (deinflect.ts) — выдумать слово,
  // которое из этой формы не получается, модель не может.
  const [readingPart = '', lemmaPart = ''] = clean(parts[1]).split(/\s*(?:→|->|⇒)\s*/);
  const reading = readingPart.trim();
  const lemma = parseLemma(lemmaPart);
  return balance({
    surface,
    ...(lemma ? { lemma } : {}),
    // Чтение показываем только там, где есть кандзи: подписывать кану каной незачем.
    // Заодно отсекаем мусор — в это поле иногда попадает ромадзи или перевод.
    reading: hasKanji(surface) && KANA_ONLY.test(reading) && reading !== surface ? reading : '',
    kind: clean(parts[2]),
    meaning: sentenceCase(normalizeParens(clean(parts[3]))),
    // Пояснение модель иногда делит через «|» — собираем хвост обратно.
    detail: sentenceCase(normalizeParens(plain(parts.slice(4).join('|')))),
  });
}

/** «入る:はいる» → { term: 入る, reading: はいる }. Чтение — только кана, иначе формы нет. */
function parseLemma(text: string): { term: string; reading: string } | undefined {
  const [term = '', reading = ''] = text.split(/[:：]/).map((part) => part.trim());
  if (!term || !containsJapanese(term)) return undefined;
  const kana = reading || (KANA_ONLY.test(term) ? term : '');
  return KANA_ONLY.test(kana) ? { term, reading: kana } : undefined;
}

/**
 * Раскладывает предложение на разобранные слова и связки между ними.
 * Слова ищутся слева направо, поэтому повторы в предложении не путаются местами.
 * index === -1 — кусок, который модель не разобрала: он показывается обычным текстом.
 */
export function splitSentence(sentence: string, words: AnalysisWord[]): SentencePart[] {
  const parts: SentencePart[] = [];
  let cursor = 0;

  words.forEach((word, index) => {
    const at = sentence.indexOf(word.surface, cursor);
    if (at < 0) return;
    if (at > cursor) parts.push({ text: sentence.slice(cursor, at), index: -1, start: cursor });
    parts.push({ text: word.surface, index, start: at });
    cursor = at + word.surface.length;
  });

  if (cursor < sentence.length) parts.push({ text: sentence.slice(cursor), index: -1, start: cursor });
  return parts;
}

/**
 * Режим «фрагмент»: оставляем только те единицы, которые пересекаются с выделением.
 * Промпт просит о том же, но полагаться на послушность модели тут нельзя — иначе
 * переключатель обещал бы одно, а показывал другое.
 */
export function limitToFragment(analysis: Analysis, fragment: string): Analysis {
  const target = collapseWhitespace(fragment);
  if (!target) return analysis;

  return {
    ...analysis,
    // Единица либо лежит внутри выделения, либо накрывает его целиком —
    // выделение часто обрывает слово на середине, и тогда нужна вся единица.
    words: analysis.words.filter(
      (word) => target.includes(word.surface) || word.surface.includes(target),
    ),
  };
}

/** Читаемый текст разбора — то, что уходит в буфер обмена. */
export function analysisToText(analysis: Analysis): string {
  const lines: string[] = [];
  if (analysis.translation) lines.push(analysis.translation.replace(/\*\*/g, ''), '');
  if (analysis.summary) lines.push(analysis.summary, '');

  for (const word of analysis.words) {
    const head = [word.surface, word.reading && `(${word.reading})`, word.kind && `— ${word.kind}`]
      .filter(Boolean)
      .join(' ');
    lines.push(`${head}: ${word.meaning}`);
    if (word.detail) lines.push(`  ${word.detail}`);
  }

  if (analysis.notes.length > 0) {
    lines.push('', 'Нюансы употребления:');
    for (const note of analysis.notes) lines.push(`• ${note}`);
  }
  if (analysis.prose) lines.push('', analysis.prose);

  return lines.join('\n').trim();
}
