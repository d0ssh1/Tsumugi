import { isEpisodePath, type PageInfo } from '../shared/episode';

/**
 * Что страница говорит о себе: заголовки, разметка для поисковиков, выбранная серия.
 * Разбирает это shared/episode.ts — здесь только сбор.
 */

const clean = (text: string | null | undefined): string => (text ?? '').replace(/\s+/g, ' ').trim();

interface Linked {
  /** Название сериала. */
  series: string[];
  /** Остальное: у ролика это может быть и название серии. */
  names: string[];
  season?: number;
  episode?: number;
}

/** JSON-LD — разметка для поисковиков: у многих сайтов там точное название и номер серии. */
function linkedData(): Linked {
  const found: Linked = { series: [], names: [] };
  const name = (value: unknown, into = found.names): void => {
    for (const item of Array.isArray(value) ? value : [value]) if (typeof item === 'string' && item.length < 200) into.push(clean(item));
  };
  const visit = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 4) return;
    if (Array.isArray(node)) {
      for (const item of node.slice(0, 20)) visit(item, depth + 1);
      return;
    }
    const item = node as Record<string, unknown>;
    const type = String(item['@type'] ?? '');
    if (/Episode/.test(type)) {
      const number = Number(item['episodeNumber']);
      if (Number.isFinite(number) && number > 0) found.episode ??= number;
      const season = Number((item['partOfSeason'] as Record<string, unknown> | undefined)?.['seasonNumber']);
      if (Number.isFinite(season) && season > 0) found.season ??= season;
      name((item['partOfSeries'] as Record<string, unknown> | undefined)?.['name'], found.series);
      name((item['partOfTVSeries'] as Record<string, unknown> | undefined)?.['name'], found.series);
    } else if (/TVSeries|Movie|CreativeWork$|VideoObject/.test(type)) {
      const into = /TVSeries/.test(type) ? found.series : found.names;
      name(item['name'], into);
      name(item['alternateName'], into);
      name(item['alternativeHeadline'], into);
    }
    if (item['@graph']) visit(item['@graph'], depth + 1);
  };
  for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]')).slice(0, 8)) {
    try {
      visit(JSON.parse(script.textContent ?? ''), 0);
    } catch {
      /* кривая разметка — обойдёмся без неё */
    }
  }
  return found;
}

const NUMBERED = /^(?:(?:серия|эпизод|episode|ep\.?|第|#)\s*)?\d{1,4}(?:\.5)?\s*(?:-?я)?\s*(?:серия|эпизод|話|集)?(?:[\s.:—–-].{0,60})?$/iu;
const SEASONED = /сезон|season|第\s*\d+\s*期|シーズン/iu;
const WORDED = /сери[яи]|эпизод|episode|(?:^|\s)ep\.?\s*\d|第.{1,4}[話集]/iu;
/** Списки серий узнаём по имени класса: у голого «5» в кружке другой подсказки нет. */
const LIST = '[class*="episod" i], [id*="episod" i], [class*="series" i], [id*="series" i], [class*="serie" i], [class*="eps" i], [class*="ep-" i], [data-episode], [class*="seriya" i]';
const CHOSEN =
  '[class*="active" i], [class*="current" i], [class*="selected" i], [class*="playing" i], [aria-current]:not([aria-current="false"]), [aria-selected="true"], [aria-checked="true"]';

/** Выбранные пункты: «5 серия» в списке плеера, подсвеченная пятёрка в списке под ним. */
function controls(): string[] {
  const found: string[] = [];
  for (const select of Array.from(document.querySelectorAll('select')).slice(0, 12)) {
    const text = clean(select.selectedOptions[0]?.textContent);
    if (!text || text.length > 80) continue;
    if (SEASONED.test(text) || WORDED.test(text)) found.push(text);
    else if (/^\d{1,4}$/.test(text) && select.closest(LIST)) found.push(`${text} серия`);
  }
  let seen = 0;
  for (const element of Array.from(document.querySelectorAll<HTMLElement>(CHOSEN))) {
    // Активных пунктов меню бывают сотни: дальше первых трёх сотен серии не ищем.
    seen += 1;
    if (seen > 300 || found.length > 6) break;
    if (element.childElementCount > 6) continue;
    const text = clean(element.textContent);
    if (!text || text.length > 80 || !NUMBERED.test(text)) continue;
    if (WORDED.test(text)) found.push(text);
    else if (element.closest(LIST)) found.push(`${/^#?\s*(\d{1,4}(?:\.5)?)/.exec(text)?.[1] ?? ''} серия`);
  }
  return found.filter((text) => /\d/.test(text));
}

/** Netflix показывает название вместе с кнопками плеера — запоминаем, пока видно. */
let seenTitle: { url: string; titles: string[]; controls: string[] } | null = null;

function netflix(): { titles: string[]; controls: string[] } {
  const box = document.querySelector('[data-uia="video-title"]');
  if (box) {
    const title = clean(box.querySelector('h4')?.textContent) || clean(box.textContent);
    const rest = Array.from(box.querySelectorAll('span')).map((span) => clean(span.textContent)).filter(Boolean);
    if (title) seenTitle = { url: location.href, titles: [title], controls: rest.filter((text) => /\d/.test(text) && text.length < 20) };
  }
  return seenTitle && seenTitle.url === location.href ? seenTitle : { titles: [], controls: [] };
}

const ALTERNATIVE = '[itemprop="alternateName"], [itemprop="alternativeHeadline"], [class*="alternat" i], [class*="original" i][class*="tit" i], [class*="orig-" i], [class*="romaji" i], [class*="name-en" i], [class*="title-en" i]';

/**
 * Ссылки со страницы серии на раздел сериала: «/anime/frieren» со страницы «/anime/frieren/5».
 * Подписаны они обычно названием — это надёжнее заголовка, в котором бывает только номер.
 */
function sectionLinks(): string[] {
  const here = decodeURI(location.pathname).replace(/\/+$/, '').toLowerCase();
  let best = '';
  let titled: string[] = [];
  let plain: string[] = [];
  for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>('a[href]')).slice(0, 2500)) {
    if (link.hostname !== location.hostname) continue;
    let path: string;
    try {
      path = decodeURI(link.pathname).replace(/\/+$/, '').toLowerCase();
    } catch {
      continue;
    }
    if (path.length < best.length || !here.startsWith(`${path}/`) || !/\p{L}{3}/u.test(path.split('/').pop() ?? '')) continue;
    // Дальше в адресе должна идти серия: «/fantasy» для «/fantasy/12-frieren.html» — жанр, а не сериал.
    if (!isEpisodePath(here.slice(path.length + 1))) continue;
    // Чем длиннее общая часть, тем точнее раздел: «/anime/frieren», а не «/anime».
    if (path.length > best.length) {
      best = path;
      titled = [];
      plain = [];
    }
    const heading = link.closest('h1, h2, h3, h4, [class*="breadcrumb" i], [class*="title" i]') ?? link.querySelector('h1, h2, h3, h4');
    // В одной ссылке бывает два названия, каждое своим блоком.
    const lines = link.innerText.split('\n').map(clean).filter((text) => text.length > 1 && text.length <= 160);
    (heading ? titled : plain).push(...lines.slice(0, 3));
  }
  return [...new Set([...titled, ...plain])].slice(0, 8);
}

export function pageInfo(): PageInfo {
  const linked = linkedData();
  const own = /(^|\.)netflix\.com$/.test(location.hostname) ? netflix() : { titles: [], controls: [] };
  const meta = clean(document.querySelector<HTMLMetaElement>('meta[property="og:title"]')?.content);
  const heads = Array.from(document.querySelectorAll('h1')).slice(0, 3).map((head) => clean(head.textContent));
  const others = Array.from(document.querySelectorAll(ALTERNATIVE))
    .slice(0, 6)
    .map((element) => clean(element.textContent))
    .filter((text) => text.length <= 160);
  const near = Array.from(document.querySelectorAll('h2, h3'))
    .slice(0, 12)
    .map((head) => clean(head.textContent))
    .filter((text) => text.length > 1 && text.length <= 160);
  const names = [...own.titles, ...linked.series, ...sectionLinks()];
  const titles = [...linked.names, clean(document.title), meta, ...heads, ...others].filter((text) => text && text.length <= 300);
  return {
    url: location.href,
    titles: [...new Set(titles)].slice(0, 14),
    names: [...new Set(names)].slice(0, 12),
    near: [...new Set(near)],
    controls: [...own.controls, ...controls()].slice(0, 6),
    ...(linked.season !== undefined ? { season: linked.season } : {}),
    ...(linked.episode !== undefined ? { episode: linked.episode } : {}),
  };
}
