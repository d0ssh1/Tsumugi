import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { JAPANESE_RUN } from '../../shared/japanese';

marked.setOptions({ gfm: true, breaks: true });

const SKIP_TAGS = new Set(['CODE', 'PRE', 'SCRIPT', 'STYLE']);

/**
 * Модели иногда сваливаются в LaTeX ($\rightarrow$ и подобное) — в тултипе это выглядит
 * как мусор. Заменяем ходовые команды символами и снимаем обёртку $…$.
 */
const MATH_COMMANDS: Array<[RegExp, string]> = [
  [/\\(?:rightarrow|Rightarrow|to|longrightarrow)\b/g, '→'],
  [/\\(?:leftarrow|Leftarrow|gets|longleftarrow)\b/g, '←'],
  [/\\(?:leftrightarrow|Leftrightarrow)\b/g, '↔'],
  [/\\(?:times)\b/g, '×'],
  [/\\(?:approx)\b/g, '≈'],
  [/\\(?:neq|ne)\b/g, '≠'],
  [/\\(?:ldots|dots)\b/g, '…'],
  [/\\text\{([^{}]*)\}/g, '$1'],
  [/\\mathrm\{([^{}]*)\}/g, '$1'],
];

/**
 * CommonMark не закрывает **жирный**, если перед закрывающими звёздочками стоит
 * японская пунктуация: в 「**深夜（しんや）**にラーメン」 закрывающая пара не считается
 * «правофланговой», и звёздочки остаются видны в тексте. Закрываем такие пары сами —
 * результат всё равно проходит через DOMPurify.
 */
function closeCjkEmphasis(markdown: string): string {
  return markdown.replace(/\*\*(?!\s)([^*\n]+?)\*\*/g, '<strong>$1</strong>');
}

function stripMath(markdown: string): string {
  let result = markdown;
  for (const [pattern, replacement] of MATH_COMMANDS) result = result.replace(pattern, replacement);
  // $…$ и \(…\) вокруг короткого содержимого — снимаем скобки, содержимое оставляем
  result = result.replace(/\$\$?([^$\n]{1,120}?)\$\$?/g, '$1');
  result = result.replace(/\\\(([^\n]{1,120}?)\\\)/g, '$1');
  return result;
}

/**
 * Оборачивает японские последовательности в <span class="jpm-jp">,
 * чтобы иероглифы рендерились японским шрифтом и подсвечивались.
 */
function highlightJapanese(root: HTMLElement): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent || SKIP_TAGS.has(parent.tagName) || parent.classList.contains('jpm-jp')) {
        return NodeFilter.FILTER_REJECT;
      }
      // JAPANESE_RUN объявлена с флагом /g: .test() двигает lastIndex и на следующем
      // узле начинает поиск не с начала. Сбрасываем перед каждой проверкой.
      JAPANESE_RUN.lastIndex = 0;
      return JAPANESE_RUN.test(node.nodeValue ?? '') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    },
  });

  const targets: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    targets.push(node as Text);
  }

  for (const textNode of targets) {
    const value = textNode.nodeValue ?? '';
    const fragment = document.createDocumentFragment();
    let lastIndex = 0;

    JAPANESE_RUN.lastIndex = 0;
    for (let match = JAPANESE_RUN.exec(value); match; match = JAPANESE_RUN.exec(value)) {
      if (match.index > lastIndex) {
        fragment.append(value.slice(lastIndex, match.index));
      }
      const span = document.createElement('span');
      span.className = 'jpm-jp';
      span.textContent = match[0];
      fragment.append(span);
      lastIndex = match.index + match[0].length;
    }

    if (lastIndex < value.length) fragment.append(value.slice(lastIndex));
    textNode.replaceWith(fragment);
  }
}

/**
 * Переносит разметку в живой блок поабзацно.
 *
 * Полная подмена innerHTML на каждом кадре стриминга перерисовывала весь ответ:
 * текст мигал и появлялся рывками. Здесь совпадающее начало остаётся нетронутым,
 * меняется только хвост, а действительно новые абзацы проявляются плавно.
 */
function patchBlocks(live: HTMLElement, staged: HTMLElement): void {
  const before = Array.from(live.children);
  const after = Array.from(staged.children);

  let same = 0;
  while (same < before.length && same < after.length && before[same]?.outerHTML === after[same]?.outerHTML) {
    same += 1;
  }

  for (let index = before.length - 1; index >= same; index -= 1) before[index]?.remove();
  for (let index = same; index < after.length; index += 1) {
    const block = after[index];
    if (!block) continue;
    // Дописанный абзац проявляем; тот, что просто дорос, оставляем как есть,
    // иначе анимация перезапускалась бы на каждом кадре.
    if (index >= before.length) block.classList.add('jpm-fade-in');
    live.append(block);
  }
}

/** Markdown -> безопасный HTML внутри Shadow DOM. Вызывается на каждый кадр стриминга. */
export function renderMarkdown(markdown: string, target: HTMLElement): void {
  const html = marked.parse(closeCjkEmphasis(stripMath(markdown)), { async: false }) as string;

  const staged = document.createElement('div');
  staged.innerHTML = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    // img запрещён: через текст страницы в контексте модель можно уговорить вставить
    // картинку с чужого сервера, и тултип сам сходил бы по этому адресу.
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'img'],
    FORBID_ATTR: ['style', 'srcset'],
  });

  for (const anchor of Array.from(staged.querySelectorAll('a'))) {
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener noreferrer');
  }

  highlightJapanese(staged);
  patchBlocks(target, staged);
}
