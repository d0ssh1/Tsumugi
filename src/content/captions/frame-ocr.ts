import { RecordingCancelled, seek } from '../anki/audio-capture';
import { findVideo } from '../anki/capture';
import type { CueTiming } from './caption-history';

/**
 * Вшитые субтитры: распознаём текст прямо с кадра видео и показываем его строками,
 * которые можно выделять и разбирать как обычный текст.
 *
 * Кадр рисуется с самого элемента <video>, а не снимается с экрана. Поэтому в него не
 * попадают ни полоса прогресса, ни название, ни иконки плеера, и неважно, открыто видео
 * на весь экран, в театральном режиме или в маленьком окне.
 *
 * Один и тот же блок текста в модель дважды не уходит. Для области субтитров считается
 * «отпечаток» — где на уменьшенной картинке лежат светлые точки букв. Это локальный
 * расчёт без сети. Совпал отпечаток с уже распознанным блоком — строки берутся из
 * памяти; не совпал — текст новый, и только тогда кадр отправляется модели.
 */

/** Область субтитров в долях кадра. */
interface Region {
  x: number;
  y: number;
  w: number;
  h: number;
}

const DEFAULT_REGION: Region = { x: 0, y: 0.55, w: 1, h: 0.45 };
const REGIONS_KEY = 'ocrRegions';

/** Отпечаток: маска светлых точек на картинке FP_W × FP_H. */
const FP_W = 128;
const FP_H = 32;
/** С какой похожести отпечатков блок считается тем же. */
const SAME = 0.85;
/** Сколько распознанных блоков держать в памяти вкладки. */
const CACHE_LIMIT = 120;
/** Как часто проверять, не сменился ли блок под показанными строками. */
const WATCH_MS = 600;
/** Первые секунды строки не прячем: блок мог смениться, пока шёл запрос. */
const GRACE_MS = 3000;

type Mask = Uint8Array;

interface CachedBlock {
  video: string;
  mask: Mask;
  lines: string[];
  /** Какая модель читала кадр — видно в подписи полосы. */
  model: string;
}

const cache: CachedBlock[] = [];

function videoKey(): string {
  try {
    const url = new URL(location.href);
    return url.searchParams.get('v') ?? `${url.hostname}${url.pathname}`;
  } catch {
    return location.href;
  }
}

/** Канал, чтобы помнить область субтитров: у разных авторов она своя. */
function channelKey(): string {
  const owner = document.querySelector<HTMLAnchorElement>(
    'ytd-watch-metadata ytd-channel-name a, ytd-video-owner-renderer a.yt-simple-endpoint',
  );
  const handle = owner?.getAttribute('href');
  return handle ? `${location.hostname}${handle}` : location.hostname;
}

async function loadRegion(): Promise<Region> {
  try {
    const stored = (await chrome.storage.local.get(REGIONS_KEY))[REGIONS_KEY] as Record<string, Region> | undefined;
    return stored?.[channelKey()] ?? DEFAULT_REGION;
  } catch {
    return DEFAULT_REGION;
  }
}

async function saveRegion(region: Region): Promise<void> {
  try {
    const stored = ((await chrome.storage.local.get(REGIONS_KEY))[REGIONS_KEY] as Record<string, Region>) ?? {};
    stored[channelKey()] = region;
    await chrome.storage.local.set({ [REGIONS_KEY]: stored });
  } catch {
    /* не запомнилось — в следующий раз будет область по умолчанию */
  }
}

function sourceRect(video: HTMLVideoElement, region: Region): [number, number, number, number] {
  return [
    region.x * video.videoWidth,
    region.y * video.videoHeight,
    region.w * video.videoWidth,
    region.h * video.videoHeight,
  ];
}

/**
 * Отпечаток области: какие точки светлые. Буквы субтитров почти всегда светлые с тёмной
 * обводкой, поэтому силуэт текста почти не зависит от того, что меняется за ним. Если
 * светлого слишком много (тёмные буквы на светлом фоне), берём наоборот тёмные точки.
 */
function fingerprint(video: HTMLVideoElement, region: Region): Mask | null {
  const canvas = document.createElement('canvas');
  canvas.width = FP_W;
  canvas.height = FP_H;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return null;
  try {
    context.drawImage(video, ...sourceRect(video, region), 0, 0, FP_W, FP_H);
    const { data } = context.getImageData(0, 0, FP_W, FP_H);
    const mask = new Uint8Array(FP_W * FP_H);
    let bright = 0;
    for (let index = 0; index < mask.length; index += 1) {
      const luma = 0.299 * data[index * 4]! + 0.587 * data[index * 4 + 1]! + 0.114 * data[index * 4 + 2]!;
      if (luma > 190) {
        mask[index] = 1;
        bright += 1;
      }
    }
    if (bright > mask.length * 0.6) for (let index = 0; index < mask.length; index += 1) mask[index] = mask[index] ? 0 : 1;
    return mask;
  } catch {
    return null; // DRM: кадр не читается
  }
}

/** Сколько примерно звучит знак: кандзи — около двух слогов, маленькие кана — ничего. */
function weight(char: string): number {
  if (/\p{Script=Han}/u.test(char)) return 2;
  if (/[ぁぃぅぇぉゃゅょゎァィゥェォャュョヮ]/.test(char)) return 0;
  if (/[\p{Script=Hiragana}\p{Script=Katakana}ー]/u.test(char)) return 1;
  if (/[A-Za-z0-9]/.test(char)) return 0.6;
  if (/[、，,]/.test(char)) return 1; // короткая пауза
  if (/[。！？!?…]/.test(char)) return 1.5;
  return 0;
}

/**
 * Где предложение лежит внутри блока — долями «времени звучания». null, если оно и
 * есть весь блок (или найти его не удалось): тогда пишем блок целиком.
 */
function portionOf(block: string, sentence: string): { from: number; to: number } | null {
  const chars = [...block.replace(/\s+/g, '')];
  const target = sentence.replace(/\s+/g, '');
  const joined = chars.join('');
  const at = target ? joined.indexOf(target) : -1;
  if (at < 0) return null;
  const total = chars.reduce((sum, char) => sum + weight(char), 0);
  if (total <= 0) return null;
  const prefix = [...joined.slice(0, at)].reduce((sum, char) => sum + weight(char), 0);
  const own = [...target].reduce((sum, char) => sum + weight(char), 0);
  const from = prefix / total;
  const to = (prefix + own) / total;
  return to - from > 0.9 ? null : { from, to };
}

/** Дождаться, пока после перемотки на видео окажется новый кадр. */
function nextFrame(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, 200);
    const withCallback = video as HTMLVideoElement & {
      requestVideoFrameCallback?: (callback: () => void) => number;
    };
    withCallback.requestVideoFrameCallback?.(() => {
      window.clearTimeout(timer);
      resolve();
    });
  });
}

/** Похожесть двух отпечатков: доля общих точек среди всех отмеченных. */
function similarity(a: Mask, b: Mask): number {
  let both = 0;
  let any = 0;
  for (let index = 0; index < a.length; index += 1) {
    if (a[index] && b[index]) both += 1;
    if (a[index] || b[index]) any += 1;
  }
  return any < 8 ? 1 : both / any;
}

function findCached(video: string, mask: Mask): CachedBlock | null {
  let best: CachedBlock | null = null;
  let bestScore = SAME;
  for (const block of cache) {
    if (block.video !== video) continue;
    const score = similarity(block.mask, mask);
    if (score >= bestScore) {
      best = block;
      bestScore = score;
    }
  }
  return best;
}

function remember(block: CachedBlock): void {
  cache.push(block);
  if (cache.length > CACHE_LIMIT) cache.shift();
}

/** Кадр области субтитров для модели: в родном разрешении, но не шире 1280 точек. */
function cropFrame(video: HTMLVideoElement, region: Region): string | null {
  const [sx, sy, sw, sh] = sourceRect(video, region);
  const scale = Math.min(1, 1280 / sw);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(sw * scale));
  canvas.height = Math.max(1, Math.round(sh * scale));
  const context = canvas.getContext('2d');
  if (!context) return null;
  try {
    context.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
    // PNG без сжатия: JPEG размывает мелкие штрихи каны и кандзи, а модель платит
    // за картинку по её размеру в точках, а не в байтах.
    return canvas.toDataURL('image/png');
  } catch {
    return null;
  }
}

/** Где на экране лежит сама картинка видео: без чёрных полей по краям элемента. */
function contentRect(video: HTMLVideoElement): DOMRect {
  const box = video.getBoundingClientRect();
  const ratio = video.videoWidth / video.videoHeight;
  if (!ratio || !box.width || !box.height) return box;
  let width = box.width;
  let height = box.height;
  if (width / height > ratio) width = height * ratio;
  else height = width / ratio;
  return new DOMRect(box.left + (box.width - width) / 2, box.top + (box.height - height) / 2, width, height);
}


/* ------------------------------------ полоса ------------------------------------ */

/** Где и какого размера показывать полосу — в долях кадра. Своя для каждого канала. */
interface Layout {
  x: number;
  y: number;
  w: number;
  h: number;
}

const LAYOUTS_KEY = 'ocrLayouts';
const OPACITY_KEY = 'ocrOpacity';
const DEFAULT_OPACITY = 0.9;

async function readStored<T>(key: string): Promise<T | undefined> {
  try {
    return (await chrome.storage.local.get(key))[key] as T | undefined;
  } catch {
    return undefined;
  }
}

async function loadLayout(): Promise<Layout | null> {
  return (await readStored<Record<string, Layout>>(LAYOUTS_KEY))?.[channelKey()] ?? null;
}

async function saveLayout(layout: Layout | null): Promise<void> {
  const stored = (await readStored<Record<string, Layout>>(LAYOUTS_KEY)) ?? {};
  if (layout) stored[channelKey()] = layout;
  else delete stored[channelKey()];
  await chrome.storage.local.set({ [LAYOUTS_KEY]: stored }).catch(() => undefined);
}

/** Короткое имя модели для подписи: gemini-flash-lite-latest → flash-lite. */
function shortModel(model: string): string {
  return model.replace(/^gemini-/, '').replace(/-latest$/, '');
}

const JAPANESE = /[぀-ヿ㐀-鿿ｦ-ﾟ]/;

/**
 * Подозрительный кусок латиницы: одна-четыре строчные буквы, вклеенные между японскими
 * знаками без пробелов, как в 「切orsは」. Английские слова в речи (frenemy, iPhone) так
 * обычно не выглядят, но исключать их нельзя — поэтому только мягкая пометка пунктиром,
 * без автоматического перераспознавания и без правки текста.
 */
function isDoubtful(segment: string, before: string, after: string): boolean {
  return /^[a-z]{1,4}$/.test(segment) && JAPANESE.test(before.slice(-1)) && JAPANESE.test(after.slice(0, 1));
}

const segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('ja', { granularity: 'word' }) : null;

const STYLE_ID = 'tsumugi-ocr-style';
const EASE = 'cubic-bezier(.2,.8,.2,1)';
const STYLE = `
@keyframes tsumugi-ocr-in { from { opacity: 0; transform: translateY(8px); } }
@keyframes tsumugi-ocr-pulse { 50% { opacity: 0.45; } }
.tsumugi-ocr { all: initial; position: fixed; z-index: 2147483646; box-sizing: border-box; display: flex;
  flex-direction: column; justify-content: center; padding: 12px 18px; border-radius: 14px;
  --tsumugi-alpha: ${DEFAULT_OPACITY};
  background: rgba(13, 15, 20, var(--tsumugi-alpha)); backdrop-filter: blur(14px) saturate(1.2);
  -webkit-backdrop-filter: blur(14px) saturate(1.2);
  border: 1px solid rgba(255, 255, 255, 0.08); box-shadow: 0 12px 40px rgba(0, 0, 0, 0.45);
  color: #f5f6f8; font-family: "Noto Sans JP", "Yu Gothic UI", "Hiragino Sans", "Meiryo", sans-serif;
  animation: tsumugi-ocr-in 180ms ${EASE};
  transition: left 200ms ${EASE}, top 200ms ${EASE}, bottom 200ms ${EASE}, width 200ms ${EASE},
    height 200ms ${EASE}, opacity 160ms ${EASE}, transform 160ms ${EASE}; }
.tsumugi-ocr.is-dragging { transition: none; }
.tsumugi-ocr.is-hidden { opacity: 0; transform: translateY(6px); pointer-events: none; }
.tsumugi-ocr-lines { display: flex; flex-direction: column; align-items: center; overflow: auto; min-height: 0;
  user-select: text; -webkit-user-select: text; cursor: text; }
.tsumugi-ocr-text { display: inline-block; text-align: left; max-width: 100%; }
.tsumugi-ocr-line { display: block; line-height: 1.5; white-space: pre-wrap; letter-spacing: 0.01em; }
.tsumugi-ocr-lines ::selection { background: rgba(252, 215, 80, 0.4); color: #fff; }
.tsumugi-w { border-radius: 4px; transition: background-color 90ms linear; }
.tsumugi-w:hover { background: rgba(252, 215, 80, 0.16); }
.tsumugi-w-doubt { text-decoration: underline dotted rgba(252, 215, 80, 0.9); text-underline-offset: 5px; }
.tsumugi-ocr-status { font: 14px/1.5 system-ui, sans-serif; color: #b9bdc8; text-align: center; }
.tsumugi-ocr-status.is-busy { animation: tsumugi-ocr-pulse 1.1s ease-in-out infinite; }
.tsumugi-ocr-tools { position: absolute; top: -40px; right: 0; display: flex; align-items: center; gap: 2px;
  padding: 3px; border-radius: 10px; background: rgba(13, 15, 20, 0.92); border: 1px solid rgba(255, 255, 255, 0.1);
  opacity: 0; transform: translateY(4px); pointer-events: none; transition: opacity 140ms ${EASE}, transform 140ms ${EASE}; }
.tsumugi-ocr:hover .tsumugi-ocr-tools, .tsumugi-ocr.is-dragging .tsumugi-ocr-tools
  { opacity: 1; transform: none; pointer-events: auto; }
.tsumugi-ocr-tools::after { content: ""; position: absolute; left: 0; right: 0; top: 100%; height: 8px; }
.tsumugi-ocr-btn { all: initial; box-sizing: border-box; height: 28px; min-width: 28px; padding: 0 8px; display: inline-flex;
  align-items: center; justify-content: center; border-radius: 7px; color: #d9dce3; cursor: pointer;
  font: 13px/1 system-ui, sans-serif; transition: background-color 100ms linear, color 100ms linear; }
.tsumugi-ocr-btn:hover { background: rgba(255, 255, 255, 0.08); color: #fcd750; }
.tsumugi-ocr-handle { cursor: grab; }
.tsumugi-ocr.is-dragging .tsumugi-ocr-handle { cursor: grabbing; }
.tsumugi-ocr-alpha { width: 72px; height: 28px; margin: 0 6px; accent-color: #fcd750; cursor: pointer; }
.tsumugi-ocr-sep { width: 1px; height: 18px; margin: 0 3px; background: rgba(255, 255, 255, 0.12); }
.tsumugi-ocr-meta { position: absolute; left: 14px; bottom: -22px; font: 11px/1.4 system-ui, sans-serif; color: #b4b9c4;
  white-space: nowrap; opacity: 0; transition: opacity 140ms linear; pointer-events: none; text-shadow: 0 1px 3px #000; }
.tsumugi-ocr:hover .tsumugi-ocr-meta { opacity: 1; }
.tsumugi-ocr-resize { position: absolute; right: 3px; bottom: 3px; width: 14px; height: 14px; cursor: nwse-resize;
  opacity: 0; transition: opacity 140ms linear; border-right: 2px solid rgba(255, 255, 255, 0.4);
  border-bottom: 2px solid rgba(255, 255, 255, 0.4); border-bottom-right-radius: 6px; box-sizing: border-box; }
.tsumugi-ocr:hover .tsumugi-ocr-resize { opacity: 1; }
.tsumugi-ocr-pill { all: initial; position: fixed; z-index: 2147483646; height: 30px; padding: 0 12px; border-radius: 15px;
  display: inline-flex; align-items: center; gap: 6px; background: rgba(13, 15, 20, 0.85); color: #fcd750; cursor: pointer;
  border: 1px solid rgba(252, 215, 80, 0.4); font: 13px/1 "Noto Sans JP", system-ui, sans-serif;
  animation: tsumugi-ocr-in 160ms ${EASE}; box-shadow: 0 6px 20px rgba(0, 0, 0, 0.4); }
.tsumugi-ocr-pill:hover { background: rgba(13, 15, 20, 0.95); }
.tsumugi-ocr-pick { all: initial; position: fixed; z-index: 2147483647; cursor: crosshair; background: rgba(0, 0, 0, 0.3); }
.tsumugi-ocr-pick-box { position: absolute; border: 2px solid #fcd750; border-radius: 6px; background: rgba(252, 215, 80, 0.12); }
.tsumugi-ocr-pick-hint { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); padding: 7px 12px;
  border-radius: 9px; background: rgba(13, 15, 20, 0.92); color: #f5f6f8; font: 13px/1.4 system-ui, sans-serif; }
@media (prefers-reduced-motion: reduce) {
  .tsumugi-ocr, .tsumugi-ocr-pill, .tsumugi-ocr-tools { animation: none; transition: none; }
}
`;

/** Нажатия по полосе плееру не отдаём: иначе щелчок ставит видео на паузу. mouseup не трогаем — по нему ловится выделение. */
const SWALLOWED = ['mousedown', 'pointerdown', 'click', 'dblclick', 'wheel'] as const;

export interface FrameOcrOptions {
  /** Пока возвращает true, полосу не прячем: например, открыт разбор строки из неё. */
  keep: () => boolean;
  /** Щелчок по слову: разобрать его. */
  pick: (range: Range) => void;
}

type Mode = 'normal' | 'again' | 'better';

export class FrameOcr {
  private root: HTMLDivElement | null = null;
  private linesEl: HTMLDivElement | null = null;
  private metaEl: HTMLDivElement | null = null;
  private alphaEl: HTMLInputElement | null = null;
  private pill: HTMLButtonElement | null = null;
  private video: HTMLVideoElement | null = null;
  private region: Region = DEFAULT_REGION;
  private layout: Layout | null = null;
  private mask: Mask | null = null;
  private lines: string[] = [];
  private hidden = false;
  private shownAt = 0;
  private watch = 0;
  private busy = false;
  /** Момент видео, когда блок точно был на экране: по нему снят отпечаток. */
  private seenAt = 0;

  constructor(private readonly options: FrameOcrOptions) {
    document.addEventListener('fullscreenchange', () => this.place());
    window.addEventListener('resize', () => this.place());
    window.addEventListener(
      'keydown',
      (event) => {
        if (event.key !== 'Escape' || !this.root || this.options.keep()) return;
        this.close();
      },
      true,
    );
  }

  /**
   * Хоткей: показать строки текущего кадра — из памяти, а если блок новый, распознать.
   * Повторное нажатие на том же блоке прячет полосу и возвращает её.
   */
  async trigger(mode: Mode = 'normal'): Promise<string | null> {
    if (this.busy) return null;
    const video = findVideo();
    if (!video) return 'На странице нет видео с готовым кадром.';

    this.video = video;
    [this.region, this.layout] = await Promise.all([loadRegion(), loadLayout()]);
    const mask = fingerprint(video, this.region);
    if (!mask) return 'Кадр защищён от копирования (DRM) — распознать его нельзя.';

    if (mode === 'normal' && this.root && this.mask && this.lines.length > 0 && similarity(mask, this.mask) >= SAME) {
      this.setHidden(!this.hidden);
      return null;
    }

    const key = videoKey();
    const cached = mode === 'normal' ? findCached(key, mask) : null;
    this.mask = mask;
    this.seenAt = video.currentTime;
    await this.mount();
    this.setHidden(false);

    if (cached) {
      this.showLines(cached.lines, cached.model, true);
      return null;
    }

    const image = cropFrame(video, this.region);
    if (!image) return 'Не удалось снять кадр.';

    this.busy = true;
    this.showStatus(mode === 'better' ? 'Перечитываю моделью посильнее…' : 'Распознаю субтитры…', true);
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'ocr:frame',
        dataUrl: image,
        better: mode === 'better',
      })) as { ok: true; lines: string[]; model: string } | { ok: false; message: string; hint?: string };
      if (!response?.ok) {
        this.showStatus(response ? [response.message, response.hint].filter(Boolean).join(' ') : 'Нет ответа.');
        return null;
      }
      // Перечитанный блок заменяет прежний: в памяти остаётся последний вариант.
      const stale = cache.findIndex((block) => block.video === key && similarity(block.mask, mask) >= SAME);
      if (stale >= 0) cache.splice(stale, 1);
      remember({ video: key, mask, lines: response.lines, model: response.model });
      if (response.lines.length === 0) this.showStatus('Субтитров в этой области не нашлось. Поправьте область — «▭».');
      else this.showLines(response.lines, response.model, false);
      return null;
    } catch {
      this.showStatus('Расширение обновилось — перезагрузите страницу.');
      return null;
    } finally {
      this.busy = false;
    }
  }

  /**
   * Границы фразы для записи звука — по самому кадру, раз дорожки субтитров нет.
   *
   * Края блока ищем перемоткой, только когда звук действительно пишут: шагами
   * 0,5 → 1 → 2 → 4… с, пока на кадре тот же блок, затем делением пополам до 0,1 с —
   * около десятка перемоток в каждую сторону, без потолка на длину блока.
   *
   * На экране часто несколько предложений сразу, а в карточку идёт одно. Где оно звучит
   * внутри блока, оцениваем по доле текста (кандзи — примерно два слога), пишем с
   * запасом и обрезаем по ближайшим паузам в речи (audio-trim.ts).
   *
   * Всё снимается сразу: пока открыт разбор, полоса может смениться, а писать надо ту
   * фразу, из которой взято слово.
   *
   * @param sentence предложение карточки — тот же контекст, что ушёл модели.
   */
  timing(sentence = ''): CueTiming | null {
    const video = this.video;
    const mask = this.mask;
    if (!video || !mask || this.lines.length === 0) return null;
    const region = this.region;
    const seenAt = this.seenAt;
    const portion = portionOf(this.lines.join(''), sentence);

    const sameBlock = (): boolean => {
      const now = fingerprint(video, region);
      return now !== null && similarity(now, mask) >= SAME;
    };
    let cancel: AbortSignal | undefined;
    const sameAt = async (time: number): Promise<boolean> => {
      if (cancel?.aborted) throw new RecordingCancelled();
      await seek(video, time);
      await nextFrame(video);
      return sameBlock();
    };

    /** Край блока в сторону direction (−1 — начало, +1 — конец). */
    const edge = async (direction: -1 | 1, limit: number): Promise<number> => {
      let inside = seenAt;
      let outside: number | null = null;
      for (let step = 0.5; ; step *= 2) {
        const time = direction < 0 ? Math.max(limit, seenAt - step) : Math.min(limit, seenAt + step);
        if (await sameAt(time)) inside = time;
        else outside = time;
        if (outside !== null || time === limit) break;
      }
      if (outside === null) return inside;
      let gap: number = outside;
      while (Math.abs(inside - gap) > 0.1) {
        const middle: number = (inside + gap) / 2;
        if (await sameAt(middle)) inside = middle;
        else gap = middle;
      }
      return inside;
    };

    const timing: CueTiming = {
      start: seenAt,
      end: null,
      text: this.lines.join(''),
      showing: sameBlock,
      // Вшитый блок может висеть дольше обычной реплики — пишем его целиком.
      maxSeconds: 60,
      locate: async (signal) => {
        cancel = signal;
        const start = await edge(-1, 0);
        timing.start = start;
        if (!portion) return; // нужно всё, что на экране, — конец найдёт сама запись
        const duration = Number.isFinite(video.duration) ? video.duration : seenAt + 120;
        const end = await edge(1, duration);
        const length = end - start;
        timing.start = start + length * portion.from;
        timing.end = start + length * portion.to;
        // Ошибка оценки растёт с длиной блока: на 15 с — около секунды.
        timing.estimated = Math.min(2.5, Math.max(1, length * 0.1));
      },
    };
    return timing;
  }

  close(): void {
    window.clearInterval(this.watch);
    this.watch = 0;
    this.root?.remove();
    this.pill?.remove();
    this.root = null;
    this.pill = null;
    this.linesEl = null;
    this.metaEl = null;
    this.alphaEl = null;
    this.lines = [];
    this.hidden = false;
  }

  private async mount(): Promise<void> {
    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = STYLE;
      (document.head ?? document.documentElement).append(style);
    }
    if (!this.root) {
      const root = document.createElement('div');
      root.className = 'tsumugi-ocr';
      root.innerHTML = `
        <div class="tsumugi-ocr-tools">
          <span class="tsumugi-ocr-btn tsumugi-ocr-handle" data-drag="move" title="Перетащить. Двойной щелчок — вернуть на место">⠿</span>
          <input class="tsumugi-ocr-alpha" type="range" min="20" max="100" step="5" title="Прозрачность фона" />
          <span class="tsumugi-ocr-sep"></span>
          <button class="tsumugi-ocr-btn" data-act="hide" title="Скрыть на время (повторный хоткей — тоже)">◐</button>
          <button class="tsumugi-ocr-btn" data-act="area" title="Указать, где на видео субтитры">▭</button>
          <button class="tsumugi-ocr-btn" data-act="again" title="Распознать кадр заново">⟳</button>
          <button class="tsumugi-ocr-btn" data-act="better" title="Перечитать кадр основной, более сильной моделью (тратит её запрос)">⟳✦</button>
          <button class="tsumugi-ocr-btn" data-act="close" title="Закрыть (Esc)">✕</button>
        </div>
        <div class="tsumugi-ocr-lines" data-tsumugi-ocr></div>
        <div class="tsumugi-ocr-meta"></div>
        <div class="tsumugi-ocr-resize" data-drag="resize" title="Изменить размер"></div>`;

      root.addEventListener('click', (event) => {
        const target = event.target as Element;
        const act = target.closest<HTMLElement>('[data-act]')?.dataset['act'];
        if (act === 'close') this.close();
        else if (act === 'hide') this.setHidden(true);
        else if (act === 'again') void this.trigger('again');
        else if (act === 'better') void this.trigger('better');
        else if (act === 'area') this.pickRegion();
        else this.pickWord(target);
      });
      for (const type of SWALLOWED) root.addEventListener(type, (event) => event.stopPropagation());
      root.addEventListener('pointerdown', (event) => this.startDrag(event));
      root.querySelector('[data-drag="move"]')?.addEventListener('dblclick', () => {
        this.layout = null;
        void saveLayout(null);
        this.place();
      });

      const alpha = root.querySelector<HTMLInputElement>('.tsumugi-ocr-alpha');
      this.alphaEl = alpha;
      this.applyOpacity(root, (await readStored<number>(OPACITY_KEY)) ?? DEFAULT_OPACITY);
      let saveTimer = 0;
      alpha?.addEventListener('input', () => {
        const value = Number(alpha.value) / 100;
        this.applyOpacity(root, value);
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(
          () => void chrome.storage.local.set({ [OPACITY_KEY]: value }).catch(() => undefined),
          300,
        );
      });

      this.root = root;
      this.linesEl = root.querySelector<HTMLDivElement>('[data-tsumugi-ocr]');
      this.metaEl = root.querySelector<HTMLDivElement>('.tsumugi-ocr-meta');
    }
    // В полноэкранном режиме видно только содержимое полноэкранного элемента.
    const host = document.fullscreenElement ?? document.body;
    if (this.root.parentElement !== host) host.append(this.root);
    if (this.pill && this.pill.parentElement !== host) host.append(this.pill);
    this.place();
  }

  private applyOpacity(root: HTMLElement, value: number): void {
    const clamped = Math.min(1, Math.max(0.2, value));
    root.style.setProperty('--tsumugi-alpha', String(clamped));
    if (this.alphaEl) this.alphaEl.value = String(Math.round(clamped * 100));
  }

  /**
   * По умолчанию полоса стоит над областью субтитров и прижата к её низу: субтитры растут
   * снизу вверх, и так полоса накрывает их целиком, а не обрезает нижнюю строку. Если
   * полосу перетащили или поменяли ей размер — стоит там, где её оставили.
   */
  private place(): void {
    // Пока полосу тянут, её положение задаёт мышь: периодический пересчёт иначе дёргал её обратно.
    if (!this.root || !this.video || this.root.classList.contains('is-dragging')) return;
    const frame = contentRect(this.video);
    let height: number;

    if (this.layout) {
      height = this.layout.h * frame.height;
      Object.assign(this.root.style, {
        left: `${Math.round(frame.left + this.layout.x * frame.width)}px`,
        top: `${Math.round(frame.top + this.layout.y * frame.height)}px`,
        bottom: 'auto',
        width: `${Math.round(this.layout.w * frame.width)}px`,
        height: `${Math.round(height)}px`,
        maxHeight: 'none',
      });
    } else {
      height = this.region.h * frame.height;
      const bottom = window.innerHeight - (frame.top + (this.region.y + this.region.h) * frame.height);
      Object.assign(this.root.style, {
        left: `${Math.round(frame.left + this.region.x * frame.width)}px`,
        top: 'auto',
        bottom: `${Math.round(Math.max(0, bottom))}px`,
        width: `${Math.round(this.region.w * frame.width)}px`,
        height: 'auto',
        maxHeight: `${Math.round(Math.max(height, 120))}px`,
      });
    }
    const size = Math.max(15, Math.min(36, (height / Math.max(this.lines.length, 3)) * 0.55));
    if (this.linesEl) this.linesEl.style.fontSize = `${Math.round(size)}px`;
    this.placePill();
  }

  private placePill(): void {
    if (!this.pill || !this.video) return;
    const frame = contentRect(this.video);
    Object.assign(this.pill.style, {
      right: `${Math.round(window.innerWidth - frame.right + 16)}px`,
      bottom: `${Math.round(window.innerHeight - frame.bottom + 64)}px`,
    });
  }

  private setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.root?.classList.toggle('is-hidden', hidden);
    if (hidden && !this.pill && this.root) {
      const pill = document.createElement('button');
      pill.className = 'tsumugi-ocr-pill';
      pill.title = 'Показать распознанные строки';
      pill.textContent = '「」 строки';
      for (const type of SWALLOWED) pill.addEventListener(type, (event) => event.stopPropagation());
      pill.addEventListener('click', () => this.setHidden(false));
      (this.root.parentElement ?? document.body).append(pill);
      this.pill = pill;
      this.placePill();
    } else if (!hidden) {
      this.pill?.remove();
      this.pill = null;
    }
  }

  private showStatus(text: string, busy = false): void {
    if (!this.linesEl) return;
    const status = document.createElement('div');
    status.className = `tsumugi-ocr-status${busy ? ' is-busy' : ''}`;
    status.textContent = text;
    this.linesEl.replaceChildren(status);
    this.lines = [];
    if (this.metaEl) this.metaEl.textContent = '';
    this.place();
  }

  /** Строка из слов-span'ов: по ним работают подсветка, щелчок и пометка сомнительного. */
  private renderLine(text: string): { line: HTMLElement; doubtful: boolean } {
    const line = document.createElement('div');
    line.className = 'tsumugi-ocr-line';
    line.dataset['line'] = '';
    let doubtful = false;
    if (!segmenter) {
      line.textContent = text;
      return { line, doubtful };
    }
    const segments = Array.from(segmenter.segment(text));
    segments.forEach((part, index) => {
      if (!part.isWordLike) {
        line.append(part.segment);
        return;
      }
      const word = document.createElement('span');
      word.className = 'tsumugi-w';
      word.textContent = part.segment;
      if (isDoubtful(part.segment, segments[index - 1]?.segment ?? '', segments[index + 1]?.segment ?? '')) {
        word.classList.add('tsumugi-w-doubt');
        word.title = 'Возможно, ошибка распознавания. Если так — «⟳✦» перечитает кадр моделью посильнее.';
        doubtful = true;
      }
      line.append(word);
    });
    return { line, doubtful };
  }

  private showLines(lines: string[], model: string, fromMemory: boolean): void {
    if (!this.linesEl) return;
    this.lines = lines;
    const block = document.createElement('div');
    block.className = 'tsumugi-ocr-text';
    let doubtful = false;
    for (const text of lines) {
      const rendered = this.renderLine(text);
      doubtful ||= rendered.doubtful;
      block.append(rendered.line);
    }
    this.linesEl.replaceChildren(block);
    block.animate?.([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
    if (this.metaEl) {
      this.metaEl.textContent = [
        `прочитала ${shortModel(model)}`,
        fromMemory ? 'из памяти, без запроса' : '',
        doubtful ? 'пунктир — возможная ошибка распознавания' : '',
      ]
        .filter(Boolean)
        .join(' · ');
    }
    this.place();
    this.startWatch();
  }

  /** Щелчок по слову без протягивания: выделить слово целиком и разобрать. */
  private pickWord(target: Element): void {
    const word = target.closest<HTMLElement>('.tsumugi-w');
    if (!word) return;
    const selection = document.getSelection();
    if (selection && !selection.isCollapsed) return; // это было протягивание — его разберёт обычный путь
    const range = document.createRange();
    range.selectNodeContents(word);
    selection?.removeAllRanges();
    selection?.addRange(range);
    this.options.pick(range);
  }

  /** Перетаскивание за ручку и изменение размера за уголок. Во время движения — без анимации. */
  private startDrag(event: PointerEvent): void {
    const kind = (event.target as Element).closest<HTMLElement>('[data-drag]')?.dataset['drag'];
    if (!kind || !this.root || !this.video || event.button !== 0) return;
    event.preventDefault();
    const root = this.root;
    const frame = contentRect(this.video);
    const start = root.getBoundingClientRect();
    const from = { x: event.clientX, y: event.clientY };
    root.classList.add('is-dragging');
    root.setPointerCapture(event.pointerId);
    // Переходим к явным координатам: дальше полоса стоит там, где её оставили.
    Object.assign(root.style, {
      left: `${start.left}px`,
      top: `${start.top}px`,
      bottom: 'auto',
      width: `${start.width}px`,
      height: `${start.height}px`,
      maxHeight: 'none',
    });

    const move = (moveEvent: PointerEvent): void => {
      const dx = moveEvent.clientX - from.x;
      const dy = moveEvent.clientY - from.y;
      if (kind === 'move') {
        root.style.left = `${Math.round(start.left + dx)}px`;
        root.style.top = `${Math.round(start.top + dy)}px`;
      } else {
        root.style.width = `${Math.round(Math.max(220, start.width + dx))}px`;
        root.style.height = `${Math.round(Math.max(60, start.height + dy))}px`;
      }
    };
    const end = (): void => {
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerup', end);
      root.removeEventListener('pointercancel', end);
      root.classList.remove('is-dragging');
      const box = root.getBoundingClientRect();
      this.layout = {
        x: (box.left - frame.left) / frame.width,
        y: (box.top - frame.top) / frame.height,
        w: box.width / frame.width,
        h: box.height / frame.height,
      };
      void saveLayout(this.layout);
      this.place();
    };
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerup', end);
    root.addEventListener('pointercancel', end);
  }

  /** Строки живут, пока на видео тот же блок. Сменился блок — прячем, чтобы не врать. */
  private startWatch(): void {
    this.shownAt = Date.now();
    window.clearInterval(this.watch);
    this.watch = window.setInterval(() => {
      if (!this.video || !this.mask || !this.root?.isConnected) return this.close();
      this.place();
      if (Date.now() - this.shownAt < GRACE_MS || this.options.keep() || this.hidden) return;
      // Пока пользователь выделяет текст, держит мышь над полосой или читает разбор — не трогаем.
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && this.root.contains(selection.anchorNode)) return;
      if (this.root.matches(':hover')) return;
      const now = fingerprint(this.video, this.region);
      if (now && similarity(now, this.mask) < SAME) this.close();
    }, WATCH_MS);
  }

  /** Указать мышью, где на этом канале субтитры. Запоминается для канала. */
  private pickRegion(): void {
    const video = this.video;
    if (!video) return;
    const frame = contentRect(video);
    const pick = document.createElement('div');
    pick.className = 'tsumugi-ocr-pick';
    Object.assign(pick.style, {
      left: `${frame.left}px`,
      top: `${frame.top}px`,
      width: `${frame.width}px`,
      height: `${frame.height}px`,
    });
    pick.innerHTML = '<div class="tsumugi-ocr-pick-hint">Обведите область, где появляются субтитры. Esc — отмена</div>';
    const box = document.createElement('div');
    box.className = 'tsumugi-ocr-pick-box';
    box.hidden = true;
    pick.append(box);
    (document.fullscreenElement ?? document.body).append(pick);
    this.close();

    let start: { x: number; y: number } | null = null;
    const done = (): void => {
      pick.remove();
      window.removeEventListener('keydown', onKey, true);
    };
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      done();
    };
    window.addEventListener('keydown', onKey, true);

    pick.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      event.stopPropagation();
      start = { x: event.clientX - frame.left, y: event.clientY - frame.top };
      pick.setPointerCapture(event.pointerId);
      box.hidden = false;
    });
    pick.addEventListener('pointermove', (event) => {
      if (!start) return;
      const x = event.clientX - frame.left;
      const y = event.clientY - frame.top;
      Object.assign(box.style, {
        left: `${Math.min(x, start.x)}px`,
        top: `${Math.min(y, start.y)}px`,
        width: `${Math.abs(x - start.x)}px`,
        height: `${Math.abs(y - start.y)}px`,
      });
    });
    pick.addEventListener('pointerup', (event) => {
      if (!start) return;
      const clamp = (value: number): number => Math.min(1, Math.max(0, value));
      const x1 = clamp(Math.min(start.x, event.clientX - frame.left) / frame.width);
      const y1 = clamp(Math.min(start.y, event.clientY - frame.top) / frame.height);
      const x2 = clamp(Math.max(start.x, event.clientX - frame.left) / frame.width);
      const y2 = clamp(Math.max(start.y, event.clientY - frame.top) / frame.height);
      done();
      if (x2 - x1 < 0.05 || y2 - y1 < 0.03) return; // случайный щелчок
      const region = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      // Новая область — и полоса возвращается на неё, а не остаётся там, куда её утащили.
      void Promise.all([saveRegion(region), saveLayout(null)]).then(() => this.trigger('again'));
    });
    for (const type of ['mousedown', 'click', 'dblclick'] as const) {
      pick.addEventListener(type, (event) => event.stopPropagation());
    }
  }
}
