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
let queue: Array<{ surface: string; reading: string; resolve: (hit: FreqHit | null) => void }> = [];
let timer = 0;

function flush(): void {
  timer = 0;
  const batch = queue;
  queue = [];
  chrome.runtime
    .sendMessage({ type: 'freq:lookup', words: batch.map(({ surface, reading }) => ({ surface, reading })) })
    .then((response: { ok?: boolean; hits?: Array<FreqHit | null> } | undefined) => {
      batch.forEach((item, index) => item.resolve(response?.hits?.[index] ?? null));
    })
    .catch(() => batch.forEach((item) => item.resolve(null)));
}

function find(surface: string, reading: string): Promise<FreqHit | null> {
  return new Promise((resolve) => {
    queue.push({ surface, reading, resolve });
    if (!timer) timer = window.setTimeout(flush, 120);
  });
}

function format(display: string, value: number): string {
  // «1234» → «1 234»; пометки словаря вроде «㋕» (чаще пишут каной) оставляем.
  const match = /^(\d+)(.*)$/.exec(display.trim());
  return match ? `${Number(match[1]).toLocaleString('ru')}${match[2] ?? ''}` : display || value.toLocaleString('ru');
}

export function attachFrequency(side: HTMLElement, surface: string, reading: string): void {
  if (!surface.trim()) return;
  void find(surface, reading).then((hit) => {
    if (!hit || !side.isConnected) return;
    const tier = TIERS.findIndex(([limit]) => hit.value <= limit);
    const badge = document.createElement('span');
    badge.className = 'jpm-freq';
    badge.dataset['tier'] = String(tier + 1);
    badge.textContent = format(hit.display, hit.value);
    const form = hit.term !== surface ? ` · словарная форма: ${hit.term}${hit.reading ? `（${hit.reading}）` : ''}` : '';
    const kana = hit.display.includes('㋕') ? ' · ㋕ — так слово обычно пишут каной' : '';
    badge.title = `${hit.dict}: ${hit.value.toLocaleString('ru')}-е по частоте — ${TIERS[tier]?.[1] ?? ''}${form}${kana}`;
    side.prepend(badge);
  });
}
