import { findVideo } from './capture';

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
    return canvas.toDataURL('image/jpeg', 0.9);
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

const STYLE_ID = 'tsumugi-ocr-style';
const STYLE = `
.tsumugi-ocr { all: initial; position: fixed; z-index: 2147483646; display: flex; flex-direction: column;
  justify-content: center; gap: 4px; box-sizing: border-box; padding: 8px 14px; border-radius: 10px;
  background: rgba(14, 16, 22, 0.88); color: #f4f5f8; font-family: "Noto Sans JP", "Yu Gothic UI", "Hiragino Sans", "Meiryo", sans-serif;
  box-shadow: 0 8px 28px rgba(0, 0, 0, 0.45); border: 1px solid rgba(252, 215, 80, 0.35); }
.tsumugi-ocr[hidden] { display: none; }
.tsumugi-ocr-lines { display: block; user-select: text; -webkit-user-select: text; cursor: text; }
.tsumugi-ocr-line { display: block; line-height: 1.45; white-space: pre-wrap; text-align: center; }
.tsumugi-ocr-status { font: 13px/1.4 system-ui, sans-serif; color: #b9bdc8; text-align: center; }
.tsumugi-ocr-bar { position: absolute; top: -30px; right: 0; display: flex; gap: 4px; }
.tsumugi-ocr-btn { all: initial; font: 12px/1 system-ui, sans-serif; color: #e7e9ee; cursor: pointer; padding: 6px 9px;
  border-radius: 7px; background: rgba(14, 16, 22, 0.88); border: 1px solid rgba(255, 255, 255, 0.14); }
.tsumugi-ocr-btn:hover { border-color: #fcd750; color: #fcd750; }
.tsumugi-ocr-pick { all: initial; position: fixed; z-index: 2147483647; cursor: crosshair; background: rgba(0, 0, 0, 0.25); }
.tsumugi-ocr-pick-box { position: absolute; border: 2px solid #fcd750; background: rgba(252, 215, 80, 0.12); }
.tsumugi-ocr-pick-hint { position: absolute; left: 50%; top: 12px; transform: translateX(-50%); padding: 6px 10px;
  border-radius: 8px; background: rgba(14, 16, 22, 0.9); color: #f4f5f8; font: 13px/1.4 system-ui, sans-serif; }
`;

/** Нажатия по полосе плееру не отдаём: иначе щелчок ставит видео на паузу. mouseup не трогаем — по нему ловится выделение. */
const SWALLOWED = ['mousedown', 'pointerdown', 'click', 'dblclick'] as const;

export class FrameOcr {
  private root: HTMLDivElement | null = null;
  private linesEl: HTMLDivElement | null = null;
  private video: HTMLVideoElement | null = null;
  private region: Region = DEFAULT_REGION;
  private mask: Mask | null = null;
  private shownAt = 0;
  private watch = 0;
  private busy = false;

  /** @param keep пока возвращает true, полосу не прячем: например, открыт разбор строки из неё. */
  constructor(private readonly keep: () => boolean = () => false) {
    document.addEventListener('fullscreenchange', () => this.place());
    window.addEventListener('resize', () => this.place());
  }

  /** Хоткей: показать строки текущего кадра — из памяти, а если блок новый, распознать. */
  async trigger(force = false): Promise<string | null> {
    if (this.busy) return null;
    const video = findVideo();
    if (!video) return 'На странице нет видео с готовым кадром.';

    this.video = video;
    this.region = await loadRegion();
    const mask = fingerprint(video, this.region);
    if (!mask) return 'Кадр защищён от копирования (DRM) — распознать его нельзя.';

    const key = videoKey();
    const cached = force ? null : findCached(key, mask);
    this.mask = mask;
    this.mount();

    if (cached) {
      this.showLines(cached.lines, 'из памяти');
      return null;
    }

    const image = cropFrame(video, this.region);
    if (!image) return 'Не удалось снять кадр.';

    this.busy = true;
    this.showStatus('Распознаю субтитры…');
    try {
      const response = (await chrome.runtime.sendMessage({ type: 'ocr:frame', dataUrl: image })) as
        | { ok: true; lines: string[]; model: string }
        | { ok: false; message: string; hint?: string };
      if (!response?.ok) {
        this.showStatus(response ? [response.message, response.hint].filter(Boolean).join(' ') : 'Нет ответа.');
        return null;
      }
      remember({ video: key, mask, lines: response.lines });
      if (response.lines.length === 0) this.showStatus('Субтитров в этой области не нашлось. Поправьте область — «▭».');
      else this.showLines(response.lines);
      return null;
    } catch {
      this.showStatus('Расширение обновилось — перезагрузите страницу.');
      return null;
    } finally {
      this.busy = false;
    }
  }

  close(): void {
    window.clearInterval(this.watch);
    this.watch = 0;
    this.root?.remove();
    this.root = null;
    this.linesEl = null;
  }

  private mount(): void {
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
        <div class="tsumugi-ocr-bar">
          <button class="tsumugi-ocr-btn" data-act="area" title="Указать, где на видео субтитры">▭ область</button>
          <button class="tsumugi-ocr-btn" data-act="again" title="Распознать этот кадр заново">⟳</button>
          <button class="tsumugi-ocr-btn" data-act="close" title="Закрыть (Esc)">✕</button>
        </div>
        <div class="tsumugi-ocr-lines" data-tsumugi-ocr></div>`;
      root.addEventListener('click', (event) => {
        const act = (event.target as Element).closest<HTMLElement>('[data-act]')?.dataset['act'];
        if (act === 'close') this.close();
        else if (act === 'again') void this.trigger(true);
        else if (act === 'area') this.pickRegion();
      });
      // Гасим на самой полосе, при всплытии: кнопки свои нажатия получают, а плеер
      // (в полноэкранном режиме полоса лежит внутри него) — уже нет.
      for (const type of SWALLOWED) root.addEventListener(type, (event) => event.stopPropagation());
      root.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') this.close();
      });
      this.root = root;
      this.linesEl = root.querySelector<HTMLDivElement>('[data-tsumugi-ocr]');
    }
    // В полноэкранном режиме видно только содержимое полноэкранного элемента.
    const host = document.fullscreenElement ?? document.body;
    if (this.root.parentElement !== host) host.append(this.root);
    this.place();
  }

  /** Полоса ложится ровно на область субтитров поверх картинки видео. */
  private place(): void {
    if (!this.root || !this.video) return;
    const frame = contentRect(this.video);
    const left = frame.left + this.region.x * frame.width;
    const top = frame.top + this.region.y * frame.height;
    const width = this.region.w * frame.width;
    const height = this.region.h * frame.height;
    Object.assign(this.root.style, {
      left: `${Math.round(left)}px`,
      top: `${Math.round(top)}px`,
      width: `${Math.round(width)}px`,
      minHeight: `${Math.round(Math.min(height, 120))}px`,
      maxHeight: `${Math.round(Math.max(height, 120))}px`,
    });
    const lines = this.linesEl?.childElementCount || 3;
    const size = Math.max(16, Math.min(34, (height / Math.max(lines, 3)) * 0.55));
    if (this.linesEl) this.linesEl.style.fontSize = `${Math.round(size)}px`;
  }

  private showStatus(text: string): void {
    if (!this.linesEl || !this.root) return;
    const status = document.createElement('div');
    status.className = 'tsumugi-ocr-status';
    status.textContent = text;
    this.linesEl.replaceChildren(status);
    this.place();
  }

  private showLines(lines: string[], note?: string): void {
    if (!this.linesEl) return;
    this.linesEl.replaceChildren(
      ...lines.map((text) => {
        const line = document.createElement('div');
        line.className = 'tsumugi-ocr-line';
        line.dataset['line'] = '';
        line.textContent = text;
        return line;
      }),
    );
    if (this.root) this.root.title = note ? `Строки ${note}: повторный запрос не понадобился` : '';
    this.place();
    this.startWatch();
  }

  /** Строки живут, пока на видео тот же блок. Сменился блок — прячем, чтобы не врать. */
  private startWatch(): void {
    this.shownAt = Date.now();
    window.clearInterval(this.watch);
    this.watch = window.setInterval(() => {
      if (!this.video || !this.mask || !this.root?.isConnected) return this.close();
      this.place();
      if (Date.now() - this.shownAt < GRACE_MS || this.keep()) return;
      // Пока пользователь выделяет текст или читает разбор, полосу не трогаем.
      const selection = document.getSelection();
      if (selection && !selection.isCollapsed && this.root.contains(selection.anchorNode)) return;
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
      void saveRegion(region).then(() => this.trigger());
    });
    for (const type of ['mousedown', 'click', 'dblclick'] as const) {
      pick.addEventListener(type, (event) => event.stopPropagation());
    }
  }
}
