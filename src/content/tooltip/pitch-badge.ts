import { patternName, pitchRuns, morae, type PitchHit } from '../../shared/pitch';

/** Словарная форма, которую назвала модель; фон проверит её правилами. */
type Lemma = { term: string; reading: string };

/**
 * Рисунок интонации рядом с чтением в карточке слова — как в Kaishi: черта над высокими
 * морами, у места падения она загибается вниз. Берётся из словаря интонации (Kanjium
 * ставится вместе со сборкой); слова нет в словаре — нет и рисунка.
 */

let queue: Array<{ surface: string; reading: string; lemma?: Lemma; resolve: (hit: PitchHit | null) => void }> = [];
let timer = 0;

function flush(): void {
  timer = 0;
  const batch = queue;
  queue = [];
  chrome.runtime
    .sendMessage({ type: 'pitch:lookup', words: batch.map(({ surface, reading, lemma }) => ({ surface, reading, lemma })) })
    .then((response: { hits?: Array<PitchHit | null> } | undefined) => {
      batch.forEach((item, index) => item.resolve(response?.hits?.[index] ?? null));
    })
    .catch(() => batch.forEach((item) => item.resolve(null)));
}

function find(surface: string, reading: string, lemma?: Lemma): Promise<PitchHit | null> {
  return new Promise((resolve) => {
    queue.push({ surface, reading, lemma, resolve });
    if (!timer) timer = window.setTimeout(flush, 120);
  });
}

function graph(reading: string, accent: number): HTMLElement {
  const box = document.createElement('span');
  box.className = 'jpm-pitch-graph';
  for (const run of pitchRuns(reading, accent)) {
    const part = document.createElement('span');
    part.textContent = run.text;
    if (run.high) part.className = run.drop ? 'jpm-pitch-h jpm-pitch-drop' : 'jpm-pitch-h';
    box.append(part);
  }
  return box;
}

/**
 * @param title строка заголовка карточки; reading — элемент с чтением формы из текста:
 *   если словарная форма та же, рисунок заменяет его, иначе встаёт рядом.
 */
export function attachPitch(
  title: HTMLElement,
  readingEl: HTMLElement | null,
  surface: string,
  reading: string,
  lemma?: Lemma,
): void {
  if (!surface.trim()) return;
  void find(surface, reading, lemma).then((hit) => {
    if (!hit || !title.isConnected) return;
    const chip = document.createElement('span');
    chip.className = 'jpm-pitch';
    hit.accents.slice(0, 2).forEach((accent, index) => {
      if (index > 0) {
        const or = document.createElement('span');
        or.className = 'jpm-pitch-or';
        or.textContent = '・';
        chip.append(or);
      }
      chip.append(graph(hit.reading, accent));
    });
    const count = morae(hit.reading).length;
    const kinds = hit.accents.map((accent) => `[${accent}] ${patternName(count, accent)}`).join('\n');
    const form = hit.term !== surface ? `\nСловарная форма: ${hit.term}（${hit.reading}）` : '';
    chip.title = `Интонация · ${hit.dict}\n${kinds}${form}`;
    if (readingEl && hit.reading === reading && hit.term === surface) readingEl.replaceWith(chip);
    else title.append(chip);
  });
}
