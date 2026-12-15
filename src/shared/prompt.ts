import type { ExplainRequest } from '../types';
import { collapseWhitespace, kanjiOf, truncate } from './japanese';

const MAX_CONTEXT = 1200;
const MAX_SELECTION = 400;

/**
 * Соседние предложения — только чтобы понять смысл: кто говорит, о чём речь, к чему
 * относится местоимение. Разбирать их модель не должна, иначе разбор и ответ
 * выросли бы втрое. Каждый сосед уже обрезан до нескольких десятков знаков.
 */
function surroundings(request: ExplainRequest): string[] {
  const before = collapseWhitespace(request.before ?? '');
  const after = collapseWhitespace(request.after ?? '');
  if (!before && !after) return [];
  const lines = ['Соседний текст — только для понимания смысла, не разбирай и не переводи его:'];
  if (before) lines.push(`до: 「${before}」`);
  if (after) lines.push(`после: 「${after}」`);
  lines.push('');
  return lines;
}

/**
 * Пользовательская часть запроса. Системный промпт задаётся в настройках,
 * здесь только данные: фрагмент, контекст и источник.
 */
export function buildUserPrompt(request: ExplainRequest): string {
  const selection = truncate(collapseWhitespace(request.selection), MAX_SELECTION);
  const context = truncate(collapseWhitespace(request.context), MAX_CONTEXT);
  const lines: string[] = [];

  lines.push('Контекст (предложение целиком):', `「${context || selection}」`, '');
  lines.push(...surroundings(request));
  lines.push('Разбираемый фрагмент:', `「${selection}」`);

  // Готовый перечень знаков: считать кандзи в уме модели получается плохо.
  const kanji = kanjiOf(selection);
  if (kanji.length > 1) {
    lines.push(
      '',
      `Кандзи фрагмента по порядку, всего ${kanji.length}: ${kanji.join(' ')}.`,
      'Разбирая слово по знакам, объясни каждый из них и не пропусти ни одного. Этот разбор идёт внутри пояснения к слову: отдельную запись на каждый знак заводить нельзя, слово остаётся одной единицей.',
    );
  }

  // Заголовок и адрес страницы модели не отправляются: URL с параметрами уходил бы
  // провайдеру, а модель всё равно делала из названия выводы о сюжете.
  return lines.join('\n');
}

/* --------------------------- генерация карточки --------------------------- */

export const CARD_SYSTEM_PROMPT = `Ты готовишь данные для карточки Anki по японскому языку. Отвечай ТОЛЬКО одним JSON-объектом, без markdown-обёрток, без пояснений до и после.

Схема (все значения — строки):
{
  "term": "словарная форма целевого слова кандзи+кана, как в словаре",
  "reading": "чтение term ТОЛЬКО хираганой/катаканой, без пробелов и латиницы",
  "surfaceReading": "чтение формы, которая реально стоит в предложении, каной",
  "meaning": "значение по-русски, 2-6 слов, без пояснений в скобках",
  "sentenceTranslation": "естественный перевод всего предложения на русский",
  "notes": "одна-две строки по-русски: конструкция и её оттенок. Без списков и заголовков",
  "conjugation": "форма целевого слова, например «повелительное наклонение» или «прошедшее вежливое»; пустая строка, если слово не изменяется",
  "tokens": [{"surface": "слово или конструкция ровно как в предложении", "meaning": "значение по-русски, 1-3 слова"}],
  "words": [{"term": "знаменательное слово из term в словарной записи с кандзи", "reading": "его чтение каной"}]
}

Про words: знаменательные слова, из которых состоит term, по порядку, без частиц и связок. Пиши их так, как они стоят в словаре, даже если в term они каной: у 「汗をかく」 это [{"term":"汗","reading":"あせ"},{"term":"掻く","reading":"かく"}], у 「かく」 в значении «потеть» — [{"term":"掻く","reading":"かく"}]. Нужно, чтобы найти слова в словаре интонации.

Про tokens: пройди по блоку «Предложение целиком» от первого символа до последнего и разбери его на значимые единицы в порядке появления — не ограничивайся целевым фрагментом, слова после него и до него тоже нужны. Грамматические конструкции бери целиком (「なければならない」 — одна единица, а не три). Одиночные падежные частицы отдельными элементами не выноси. Поле surface обязано встречаться в предложении дословно.

Требования:
- reading и surfaceReading обязаны быть только каной — это чтение попадёт в фуригану, ошибка испортит карточку;
- term — именно словарная форма, а не форма из предложения;
- если целевой фрагмент состоит из нескольких слов, term — весь фрагмент целиком, а не одно из его слов: у 「かわい過ぎて笑っちゃう」 term будет 「かわい過ぎて笑っちゃう」, а не 「笑っちゃう」. К словарной форме приводи только последнюю изменяемую часть, и то если это не ломает фразу;
- никакого LaTeX, никакого markdown внутри значений.`;

export function buildCardPrompt(request: ExplainRequest): string {
  const selection = truncate(collapseWhitespace(request.selection), MAX_SELECTION);
  const context = truncate(collapseWhitespace(request.context), MAX_CONTEXT);
  return [
    'Предложение целиком:',
    `「${context || selection}」`,
    '',
    ...surroundings(request),
    'Целевой фрагмент (для него делается карточка):',
    `「${selection}」`,
  ].join('\n');
}

/**
 * Чинит две типовые беды генерации: буквальные переводы строк внутри строковых
 * значений и обрыв ответа на середине (упёрлись в лимит токенов).
 */
function repairJson(candidate: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  let depth = 0;

  for (const char of candidate) {
    if (escaped) {
      result += char;
      escaped = false;
      continue;
    }
    if (char === '\\') {
      result += char;
      escaped = true;
      continue;
    }
    if (char === '"') {
      inString = !inString;
      result += char;
      continue;
    }
    if (inString && (char === '\n' || char === '\r')) {
      result += ' ';
      continue;
    }
    if (!inString) {
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
    }
    result += char;
  }

  if (inString) result += '"';
  result = result.replace(/,\s*$/, '');
  result += '}'.repeat(Math.max(0, depth));
  return result.replace(/,(\s*[}\]])/g, '$1');
}

/**
 * Ответ дошёл целиком: JSON разбирается как есть, без починки. Починка закрывает
 * оборванную строку — и тогда в поле молча оставался обрывок вроде «Даже если я, не».
 */
export function isCompleteJson(raw: string): boolean {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const candidate = (fenced?.[1] ?? raw).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return false;
  try {
    JSON.parse(candidate.slice(start, end + 1));
    return true;
  } catch {
    return false;
  }
}

/** Достаёт JSON даже если модель обернула его в ```json, добавила текст вокруг или оборвалась. */
export function extractJson(raw: string): Record<string, unknown> | null {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)(?:```|$)/i);
  const candidate = (fenced?.[1] ?? raw).trim();
  const start = candidate.indexOf('{');
  if (start < 0) return null;

  const end = candidate.lastIndexOf('}');
  const attempts = [
    end > start ? candidate.slice(start, end + 1) : '',
    repairJson(candidate.slice(start)),
  ].filter(Boolean);

  for (const attempt of attempts) {
    try {
      const parsed: unknown = JSON.parse(attempt);
      if (parsed && typeof parsed === 'object') return parsed as Record<string, unknown>;
    } catch {
      /* пробуем следующий вариант */
    }
  }
  return null;
}
