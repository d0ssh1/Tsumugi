import { collapseWhitespace } from '../shared/japanese';
import type { ContextMode } from '../types';

const SENTENCE_BOUNDARY = /[。．｡!！?？…‥\n\r]/;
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

function contentsText(element: HTMLElement): string {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.toString();
}

/** Длина текста контейнера до начала выделения — даёт точные офсеты внутри contentsText(). */
function offsetOfRangeStart(element: HTMLElement, range: Range): number {
  try {
    const probe = document.createRange();
    probe.selectNodeContents(element);
    probe.setEnd(range.startContainer, range.startOffset);
    return probe.toString().length;
  } catch {
    return -1;
  }
}

function expandToSentence(text: string, start: number, end: number): string {
  let from = start;
  while (from > 0 && !SENTENCE_BOUNDARY.test(text[from - 1] ?? '')) from -= 1;

  let to = end;
  while (to < text.length && !SENTENCE_BOUNDARY.test(text[to] ?? '')) to += 1;
  if (to < text.length) to += 1; // включаем саму точку/восклицательный знак

  // Слишком длинный «абзац без точек» подрезаем симметрично вокруг выделения.
  if (to - from > MAX_SENTENCE) {
    const pad = Math.floor((MAX_SENTENCE - (end - start)) / 2);
    from = Math.max(from, start - Math.max(pad, 40));
    to = Math.min(to, end + Math.max(pad, 40));
  }

  return text.slice(from, to);
}

/** Собирает фрагмент + окружающий контекст для запроса к модели. */
export function captureContext(range: Range, mode: ContextMode): CapturedContext {
  const selection = collapseWhitespace(range.toString());
  const element = findContextElement(range.commonAncestorContainer);
  const full = contentsText(element);

  if (mode === 'block') {
    return { selection, context: collapseWhitespace(full).slice(0, MAX_BLOCK) || selection };
  }

  const start = offsetOfRangeStart(element, range);
  if (start < 0) {
    return { selection, context: collapseWhitespace(full).slice(0, MAX_SENTENCE) || selection };
  }

  const sentence = collapseWhitespace(expandToSentence(full, start, start + range.toString().length));
  // Если разбор офсетов дал бессмыслицу — лучше отдать сам фрагмент, чем обрывок.
  return { selection, context: sentence.includes(selection) || sentence.length > selection.length ? sentence : selection };
}
