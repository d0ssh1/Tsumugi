import { collapseWhitespace, containsJapanese, isBoundary, sentenceBounds } from '../shared/japanese';
import { captionTextBefore, isCaptionNode } from './captions/caption-history';
import { trackNeighbors, trackSentence } from './captions/caption-track';
import type { ContextMode } from '../types';

const MAX_BLOCK = 1200;
const MAX_SENTENCE = 600;

/**
 * Сколько знаков соседнего предложения уходит модели. Сосед нужен, чтобы понять,
 * о чём речь, — разбирать его модель не будет, поэтому хватает хвоста предыдущей
 * фразы и начала следующей. Больше — и запрос разбухает, а на сбойных субтитрах
 * в соседи попадала бы целая простыня текста.
 */
const NEIGHBOR_MAX = 80;

export interface CapturedContext {
  selection: string;
  context: string;
  /** Конец предыдущего предложения — только для понимания смысла. */
  before?: string;
  /** Начало следующего предложения — только для понимания смысла. */
  after?: string;
}

/** Хвост текста не длиннее max: начало обрезаем, по возможности на границе фразы. */
export function clipTail(text: string, max: number): string {
  const clean = collapseWhitespace(text);
  if (clean.length <= max) return clean;
  let cut = clean.slice(-max);
  const pause = cut.search(/[、。，,！？!?]/);
  if (pause >= 0 && pause < max / 2) cut = cut.slice(pause + 1);
  return `…${cut.trim()}`;
}

/** Начало текста не длиннее max. */
function clipHead(text: string, max: number): string {
  const clean = collapseWhitespace(text);
  return clean.length <= max ? clean : `${clean.slice(0, max).trim()}…`;
}

function neighbor(text: string, clip: (value: string, max: number) => string): string | undefined {
  const value = clip(text, NEIGHBOR_MAX);
  return containsJapanese(value) ? value : undefined;
}

function isBlockLike(element: Element): boolean {
  const display = getComputedStyle(element).display;
  return (
    display === 'block' ||
    display === 'flex' ||
    display === 'grid' ||
    display === 'list-item' ||
    display === 'table-cell' ||
    display === 'flow-root'
  );
}

/**
 * Ищем ближайший осмысленный контейнер: блочный предок с достаточным количеством текста.
 * Умеет выходить из Shadow DOM страницы (плееры вроде asbplayer рисуют субтитры внутри shadow root).
 */
export function findContextElement(node: Node): HTMLElement {
  let element: HTMLElement | null =
    node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;

  let depth = 0;
  while (element && depth < 12) {
    if (element === document.body || element === document.documentElement) break;
    const text = element.textContent ?? '';
    if (text.trim().length >= 4 && text.length <= MAX_BLOCK * 4 && isBlockLike(element)) {
      return element;
    }

    const parent: HTMLElement | null = element.parentElement;
    if (parent) {
      element = parent;
    } else {
      const root = element.getRootNode();
      element = root instanceof ShadowRoot ? (root.host as HTMLElement) : null;
    }
    depth += 1;
  }

  return (element ?? document.body ?? document.documentElement) as HTMLElement;
}

/**
 * Текст диапазона без фуриганы.
 *
 * На страницах с разметкой <ruby> обычный range.toString() забирает и подпись:
 * 図書館 с чтением としょかん превращается в «図書館としょかん». Такой фрагмент и
 * вдвое длиннее настоящего, и для модели бессмыслица — она разбирает слово,
 * которого в тексте нет, а в карточку Anki уходит склейка слова с его чтением.
 *
 * Пропускаем сами подписи вместе со скобками-запасками <rp>, которые показываются
 * браузерам без поддержки ruby, а заодно текст скриптов и стилей.
 *
 * Обходим текстовые узлы, а не копируем содержимое через cloneContents(): копия
 * клонирует и картинки, а клон тут же пытается их загрузить уже от имени нашего
 * content script. На YouTube в блок попадали иконки SponsorBlock, и Chrome сыпал
 * в журнал расширения «Unsafe attempt to load URL chrome-extension://…».
 */
const SKIPPED_TEXT = 'rt, rp, script, style, noscript';

function rangeText(range: Range): string {
  const root = range.commonAncestorContainer;
  const skipped = (node: Node): boolean => Boolean(node.parentElement?.closest(SKIPPED_TEXT));
  const piece = (node: Node): string => {
    const value = node.nodeValue ?? '';
    const from = node === range.startContainer ? range.startOffset : 0;
    const to = node === range.endContainer ? range.endOffset : value.length;
    return value.slice(from, to);
  };

  if (root.nodeType === Node.TEXT_NODE) return skipped(root) ? '' : piece(root);

  let text = '';
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (range.intersectsNode(node) && !skipped(node)) text += piece(node);
  }
  return text;
}

function contentsText(element: HTMLElement): string {
  const range = document.createRange();
  range.selectNodeContents(element);
  return rangeText(range);
}

/** Длина текста контейнера до начала выделения — даёт точные офсеты внутри contentsText(). */
function offsetOfRangeStart(element: HTMLElement, range: Range): number {
  try {
    const probe = document.createRange();
    probe.selectNodeContents(element);
    probe.setEnd(range.startContainer, range.startOffset);
    // Той же мерой, что и contentsText: иначе смещение не сойдётся с текстом,
    // по которому ищутся границы предложения, и срез уедет на длину всех чтений.
    return rangeText(probe).length;
  } catch {
    return -1;
  }
}

/**
 * Окно блока вокруг выделения.
 *
 * Раньше длинный блок просто резался с начала, и у страницы вроде учебного текста
 * выделение за тысяча-двухсотым знаком в контекст не попадало вовсе: модель получала
 * абзац, в котором разбираемого слова нет. Теперь окно строится от выделения, а края
 * подводятся к границам предложений, чтобы оно не начиналось с середины слова.
 */
function windowAround(text: string, start: number, end: number, max: number): string {
  if (text.length <= max) return text;

  const pad = Math.max(40, Math.floor((max - (end - start)) / 2));
  let from = Math.max(0, start - pad);
  let to = Math.min(text.length, end + pad);

  while (from > 0 && from < start && !isBoundary(text, from - 1)) from += 1;
  const limit = Math.min(text.length, from + max);
  while (to < limit && !isBoundary(text, to - 1)) to += 1;

  return text.slice(from, to);
}

/**
 * Строки, распознанные с кадра (см. frame-ocr.ts).
 *
 * Если в строках есть знаки конца предложения, они идут сплошным текстом: предложение
 * часто переносится на следующую строку, и границы ищутся как в обычном абзаце. Если
 * знаков нет совсем (каналы, где каждая строка — отдельная реплика), предложением
 * служит сама строка, а соседями — строки выше и ниже.
 */
function ocrLines(range: Range): HTMLElement | null {
  const node = range.commonAncestorContainer;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  return element?.closest<HTMLElement>('[data-tsumugi-ocr]') ?? null;
}

function captureOcrByLine(range: Range, root: HTMLElement, selection: string): CapturedContext {
  const lines = Array.from(root.querySelectorAll<HTMLElement>('[data-line]'));
  const lineOf = (node: Node): number =>
    lines.findIndex((line) => line === node || line.contains(node));
  const first = Math.max(0, lineOf(range.startContainer));
  const last = Math.max(first, lineOf(range.endContainer));
  const text = (index: number): string => collapseWhitespace(lines[index]?.textContent ?? '');
  const context = lines.slice(first, last + 1).map((line) => collapseWhitespace(line.textContent ?? '')).join('');
  return {
    selection,
    context: context || selection,
    before: first > 0 ? neighbor(text(first - 1), clipTail) : undefined,
    after: last + 1 < lines.length ? neighbor(text(last + 1), clipHead) : undefined,
  };
}

/**
 * Выделение через несколько строк панели субтитров: контекст — только задетые строки.
 * Общий блок у них — вся панель, вместе с прошлой и следующей фразой.
 */
function captionRows(range: Range): string | null {
  const node = range.commonAncestorContainer;
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  const panel = element?.closest('[data-tsumugi-captions]');
  if (!panel || element?.closest('.tsumugi-cap')) return null;
  const rows = Array.from(panel.querySelectorAll<HTMLElement>('.tsumugi-cap:not(.is-cut):not([data-leaving])'));
  return rows.filter((row) => range.intersectsNode(row)).map((row) => row.textContent ?? '').join('') || null;
}

/** Собирает фрагмент + окружающий контекст для запроса к модели. */
export function captureContext(range: Range, mode: ContextMode): CapturedContext {
  const raw = rangeText(range);
  const selection = collapseWhitespace(raw);
  const ocr = ocrLines(range);
  if (ocr && !/[。．！？!?]/.test(ocr.textContent ?? '')) {
    // «Весь блок» — значит все строки с кадра: без знаков препинания их склеиваем через
    // пробел, чтобы реплики не слились в одно слово.
    if (mode === 'block') {
      const block = Array.from(ocr.querySelectorAll<HTMLElement>('[data-line]'))
        .map((line) => collapseWhitespace(line.textContent ?? ''))
        .filter(Boolean)
        .join(' ');
      return { selection, context: block.slice(0, MAX_BLOCK) || selection };
    }
    return captureOcrByLine(range, ocr, selection);
  }
  const element = ocr ?? findContextElement(range.commonAncestorContainer);
  const full = contentsText(element);

  const start = offsetOfRangeStart(element, range);
  if (start < 0) {
    // Где выделение внутри блока — неизвестно (обычно его текст лежит в чужом
    // shadow root). Контекст без разбираемого слова вреднее, чем его отсутствие.
    return { selection, context: selection };
  }
  const end = start + raw.length;

  if (mode === 'block') {
    return { selection, context: collapseWhitespace(windowAround(full, start, end, MAX_BLOCK)) || selection };
  }

  const [from, to] = sentenceBounds(full, start, end, MAX_SENTENCE);
  const sentence = collapseWhitespace(full.slice(from, to));
  // Если разбор офсетов дал бессмыслицу — лучше отдать сам фрагмент, чем обрывок.
  let context = sentence.includes(selection) || sentence.length > selection.length ? sentence : selection;

  // Соседние предложения из того же блока. Предыдущее ищем по точке внутри него,
  // а не по самой границе: иначе снова попали бы в текущее предложение.
  let before: string | undefined =
    from > 1 ? neighbor(full.slice(...sentenceBounds(full, from - 2, from - 1, NEIGHBOR_MAX * 3)), clipTail) : undefined;
  let after: string | undefined =
    to < full.length ? neighbor(full.slice(...sentenceBounds(full, to, to + 1, NEIGHBOR_MAX * 3)), clipHead) : undefined;

  // В субтитрах на экране только текущая реплика. Лучший источник соседей — дорожка,
  // полученная от плеера целиком: в ней есть и прошлое, и будущее, без сбоев экрана.
  // Без неё предыдущую реплику берём из истории, которую расширение копит само.
  if (isCaptionNode(range.commonAncestorContainer)) {
    // Длинная фраза разложена на несколько строк — для разбора собираем её обратно.
    context = captionRows(range) ?? context;
    context = trackSentence(context) ?? context;
    const track = trackNeighbors(context);
    if (track) {
      before = neighbor(track.before, clipTail);
      after = neighbor(track.after, clipHead);
    } else if (!before) {
      before = neighbor(captionTextBefore(sentence), clipTail);
    }
  }

  return { selection, context, before, after };
}
