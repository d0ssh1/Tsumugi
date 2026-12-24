import { UNCOUNTED_ENDINGS } from '../../shared/deinflect';
/** Словарная форма, которую назвала модель; фон проверит её правилами. */
type Lemma = { term: string; reading: string };

/**
 * Бейдж частоты в карточке слова.
 *
 * Число — место слова в частотном словаре (JPDB и т. п.), импортированном в
 * настройках: чем меньше, тем чаще слово встречается. Цвет сразу говорит, стоит ли
 * учить: зелёное — в первую очередь, серое — можно отложить. Словаря нет или слово
 * не нашлось — бейджа просто нет.
 */

interface FreqHit {
  dict: string;
  term: string;
  reading: string;
  value: number;
  display: string;
}

const TIERS: Array<[limit: number, label: string]> = [
  [1500, 'очень частое — учить в первую очередь'],
  [5000, 'частое — стоит выучить'],
  [10000, 'среднее — полезно знать'],
  [25000, 'редкое — можно отложить'],
  [Number.POSITIVE_INFINITY, 'очень редкое'],
];

/** Запросы собираем пачкой: карточки слов появляются по одной, пока печатается разбор. */
/** Ответ на одно слово: нашлось / не нашлось / словарей нет вовсе (тогда бейджа не нужно). */
type Result = { hit: FreqHit | null; noDicts: boolean };
let queue: Array<{ surface: string; reading: string; lemma?: Lemma; resolve: (result: Result) => void }> = [];
let timer = 0;

function flush(): void {
  timer = 0;
  const batch = queue;
  queue = [];
  chrome.runtime
    .sendMessage({ type: 'freq:lookup', words: batch.map(({ surface, reading, lemma }) => ({ surface, reading, lemma })) })
    .then((response: { ok?: boolean; hits?: Array<FreqHit | null>; dicts?: number } | undefined) => {
      const noDicts = !response?.ok || response.dicts === 0;
      batch.forEach((item, index) => item.resolve({ hit: response?.hits?.[index] ?? null, noDicts }));
    })
    .catch(() => batch.forEach((item) => item.resolve({ hit: null, noDicts: true })));
}

function find(surface: string, reading: string, lemma?: Lemma): Promise<Result> {
  return new Promise((resolve) => {
    queue.push({ surface, reading, lemma, resolve });
    if (!timer) timer = window.setTimeout(flush, 120);
  });
}

function format(display: string, value: number): string {
  // «1234» → «1 234»; пометки словаря вроде «㋕» (частота написания каной) оставляем.
  const match = /^(\d+)(.*)$/.exec(display.trim());
  if (!match) return display || value.toLocaleString('ru');
  const mark = (match[2] ?? '').trim();
  // Пометку отделяем узким пробелом: «49㋕» читалось слитно.
  return `${Number(match[1]).toLocaleString('ru')}${mark ? ` ${mark}` : ''}`;
}

const KANA_ONLY = /^[぀-ゟ゠-ヿー]+$/;

/** Почему у слова нет частоты — чтобы пустое место не выглядело как поломка. */
function missingReason(surface: string): string {
  if (UNCOUNTED_ENDINGS.has(surface.trim())) {
    return `Частоты нет: ${surface.trim()} — окончание глагола, а не отдельное слово. Частотные словари его не считают (под этим написанием у них другое слово, например 升 или 鯛).`;
  }
  if (KANA_ONLY.test(surface) && surface.length <= 3) {
    return 'Частоты нет: частицы, окончания, междометия и разговорные стяжения (んっ, ね, っす) частотные словари не считают отдельными словами.';
  }
  return 'Частоты нет: слова не нашлось в словаре — оно редкое, это имя или название, либо разговорная форма, которую не удалось свести к словарной.';
}

export function attachFrequency(side: HTMLElement, surface: string, reading: string, lemma?: Lemma): void {
  if (!surface.trim()) return;
  // Заглушка сразу: без неё не понять, частоты нет или она ещё грузится.
  const badge = document.createElement('span');
  badge.className = 'jpm-freq is-loading';
  badge.textContent = '···';
  badge.title = 'Частота загружается…';
  side.prepend(badge);

  void find(surface, reading, lemma).then(({ hit, noDicts }) => {
    if (!side.isConnected) return;
    badge.classList.remove('is-loading');
    if (!hit) {
      if (noDicts) {
        badge.remove();
        return;
      }
      badge.dataset['tier'] = 'none';
      badge.textContent = '—';
      badge.title = missingReason(surface);
      return;
    }
    const tier = TIERS.findIndex(([limit]) => hit.value <= limit);
    badge.dataset['tier'] = String(tier + 1);
    // ㋕ у JPDB значит «это частота написания каной». У слова, которое и так написано
    // каной (います, って), пометка ничего не сообщает — показываем её только там, где
    // в тексте кандзи, а чаще слово встречается каной (居る → いる).
    const kanaWritten = KANA_ONLY.test(surface);
    const display = kanaWritten ? hit.display.replace('㋕', '') : hit.display;
    badge.textContent = format(display, hit.value);
    const form = hit.term !== surface ? ` · словарная форма: ${hit.term}${hit.reading ? `（${hit.reading}）` : ''}` : '';
    const kana = !kanaWritten && hit.display.includes('㋕') ? ' · ㋕ — чаще это слово встречается написанным каной' : '';
    badge.title = `${hit.dict}: ${hit.value.toLocaleString('ru')}-е по частоте — ${TIERS[tier]?.[1] ?? ''}${form}${kana}`;
  });
}
