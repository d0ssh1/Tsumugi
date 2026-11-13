import { collapseWhitespace, isBoundary, sentenceAround } from '../shared/japanese';
import type { ContextMode } from '../types';

const MAX_BLOCK = 1200;
const MAX_SENTENCE = 600;

export interface CapturedContext {
  selection: string;
  context: string;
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

/** Собирает фрагмент + окружающий контекст для запроса к модели. */
export function captureContext(range: Range, mode: ContextMode): CapturedContext {
  const raw = rangeText(range);
  const selection = collapseWhitespace(raw);
  const element = findContextElement(range.commonAncestorContainer);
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

  const sentence = collapseWhitespace(sentenceAround(full, start, end, MAX_SENTENCE));
  // Если разбор офсетов дал бессмыслицу — лучше отдать сам фрагмент, чем обрывок.
  return { selection, context: sentence.includes(selection) || sentence.length > selection.length ? sentence : selection };
}
