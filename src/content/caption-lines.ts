import { currentCues, type TrackCue } from './caption-track';

/**
 * Многострочные субтитры YouTube: текущая реплика и несколько предыдущих.
 *
 * Плеер держит на экране две строки, и в быстрой речи они сменяются раньше, чем
 * успеваешь выделить слово. Здесь строки берутся из дорожки, которую плеер и так
 * загрузил (caption-track.ts), — с точными временами и без сбоев экрана, поэтому
 * разбор, соседние фразы и запись звука работают для любой из показанных строк.
 *
 * Родные субтитры на это время только становятся невидимыми: их DOM остаётся, и
 * история экрана (caption-history.ts) продолжает работать как запасной путь.
 *
 * Пока пользователь выделяет текст, держит мышь нажатой или читает разбор, строки
 * не сдвигаются: иначе выделение уехало бы из-под курсора вместе со строкой.
 */

const ROOT_ATTR = 'data-tsumugi-captions';
const STYLE_ID = 'tsumugi-caption-lines-style';
const HIDE_NATIVE_ID = 'tsumugi-caption-lines-hide';
const TICK_MS = 150;
const POINTER_EVENTS = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick', 'dragstart'] as const;

const OPACITY_KEY = 'captionOpacity';
const DEFAULT_OPACITY = 0.82;

const STYLE = `
[${ROOT_ATTR}] {
  position: absolute; left: 50%; transform: translateX(-50%);
  z-index: 40; max-width: 84%; width: max-content;
  display: flex; flex-direction: column; align-items: center;
  pointer-events: none; transition: bottom 220ms cubic-bezier(.2,.8,.2,1);
  font-family: "YouTube Noto", Roboto, "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", sans-serif;
  --tsumugi-cap-alpha: ${DEFAULT_OPACITY};
}
[${ROOT_ATTR}] .tsumugi-cap-box {
  pointer-events: auto;
  display: flex; flex-direction: column; align-items: center; gap: 0.12em;
  padding: 0.4em 0.9em 0.45em;
  border-radius: 0.55em;
  background: rgba(12, 14, 20, var(--tsumugi-cap-alpha));
  -webkit-backdrop-filter: blur(calc(var(--tsumugi-cap-alpha) * 10px)) saturate(1.2);
  backdrop-filter: blur(calc(var(--tsumugi-cap-alpha) * 10px)) saturate(1.2);
  box-shadow: 0 10px 30px rgba(0, 0, 0, calc(var(--tsumugi-cap-alpha) * 0.45)),
    inset 0 0 0 1px rgba(255, 255, 255, calc(var(--tsumugi-cap-alpha) * 0.07));
  transition: background-color 160ms ease;
}
[${ROOT_ATTR}] .tsumugi-cap-box:empty { display: none; }
[${ROOT_ATTR}] .tsumugi-cap {
  user-select: text; -webkit-user-select: text; cursor: text; -webkit-user-drag: none;
  color: #fff; line-height: 1.4; text-align: center; white-space: pre-wrap;
  letter-spacing: 0.01em;
  /* Обводка-тень: текст читается и на светлом кадре при прозрачном фоне. */
  text-shadow: 0 0 2px rgba(0, 0, 0, 0.9), 0 1px 3px rgba(0, 0, 0, 0.8);
  transition: color 240ms ease, font-size 240ms ease;
}
/* Прошлые реплики приглушены цветом, а не прозрачностью: фон под ними тот же. */
[${ROOT_ATTR}] .tsumugi-cap:not([data-age="0"]) { color: rgba(214, 219, 230, 0.78); font-size: 0.88em; }
[${ROOT_ATTR}] .tsumugi-cap[data-age="0"] { font-weight: 500; }
[${ROOT_ATTR}] .tsumugi-cap:hover { color: #fff; }
[${ROOT_ATTR}] .tsumugi-cap::selection { background: rgba(255, 212, 71, 0.6); color: #000; text-shadow: none; }
[${ROOT_ATTR}] .tsumugi-cap.is-new { animation: tsumugi-cap-in 240ms cubic-bezier(.2,.8,.2,1); }
@keyframes tsumugi-cap-in { from { opacity: 0; transform: translateY(0.35em); } }

/* Ползунок прозрачности — появляется при наведении, над панелью. */
[${ROOT_ATTR}] .tsumugi-cap-tools {
  pointer-events: auto; align-self: flex-end;
  display: flex; align-items: center; gap: 8px;
  margin-bottom: 6px; padding: 4px 10px;
  border-radius: 999px; background: rgba(12, 14, 20, 0.85);
  -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
  color: rgba(214, 219, 230, 0.85); font: 500 12px/1 system-ui, sans-serif;
  opacity: 0; transform: translateY(4px); transition: opacity 160ms ease, transform 160ms ease;
}
[${ROOT_ATTR}]:hover .tsumugi-cap-tools,
[${ROOT_ATTR}] .tsumugi-cap-tools:focus-within { opacity: 1; transform: none; }
[${ROOT_ATTR}] .tsumugi-cap-tools input { width: 90px; accent-color: #ffd447; cursor: pointer; }
@media (prefers-reduced-motion: reduce) {
  [${ROOT_ATTR}], [${ROOT_ATTR}] * { transition: none !important; animation: none !important; }
}
`;

function player(): HTMLElement | null {
  return document.querySelector<HTMLElement>('#movie_player, .html5-video-player');
}

/** Последняя реплика, начавшаяся к этому моменту (реплики отсортированы по началу). */
function lastStarted(cues: TrackCue[], time: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  let found = -1;
  while (lo <= hi) {
    const middle = (lo + hi) >> 1;
    if ((cues[middle]?.start ?? Infinity) <= time + 0.05) {
      found = middle;
      lo = middle + 1;
    } else {
      hi = middle - 1;
    }
  }
  return found;
}

export class CaptionLines {
  private count = 0;
  private timer = 0;
  private root: HTMLDivElement | null = null;
  private shown = '';
  private pressed = false;
  private box: HTMLDivElement | null = null;
  private opacity = DEFAULT_OPACITY;

  private applyOpacity(): void {
    this.root?.style.setProperty('--tsumugi-cap-alpha', String(this.opacity));
  }

  /** Ползунок прозрачности фона: значение запоминается для всех видео. */
  private mountTools(root: HTMLDivElement): void {
    const tools = document.createElement('label');
    tools.className = 'tsumugi-cap-tools';
    tools.title = 'Прозрачность фона субтитров';
    const caption = document.createElement('span');
    caption.textContent = 'Фон';
    const range = document.createElement('input');
    range.type = 'range';
    range.min = '0';
    range.max = '100';
    range.step = '5';
    range.value = String(Math.round(this.opacity * 100));
    range.addEventListener('input', () => {
      this.opacity = Number(range.value) / 100;
      this.applyOpacity();
    });
    range.addEventListener('change', () => {
      void chrome.storage.local.set({ [OPACITY_KEY]: this.opacity }).catch(() => undefined);
    });
    tools.append(caption, range);
    root.append(tools);
    this.applyOpacity();
  }

  /** @param keep открыт разбор — строки не трогаем, пока его читают. */
  constructor(private readonly keep: () => boolean) {
    void chrome.storage.local
      .get(OPACITY_KEY)
      .then((stored) => {
        const value = Number(stored[OPACITY_KEY]);
        if (Number.isFinite(value) && value >= 0 && value <= 1) {
          this.opacity = value;
          this.applyOpacity();
          const range = this.root?.querySelector<HTMLInputElement>('.tsumugi-cap-tools input');
          if (range) range.value = String(Math.round(value * 100));
        }
      })
      .catch(() => undefined);
  }

  /** Сколько строк держать; 0 — выключить и вернуть родные субтитры. */
  setCount(count: number): void {
    if (count === this.count) return;
    this.count = count;
    if (count > 0 && !this.timer) {
      this.timer = window.setInterval(() => this.tick(), TICK_MS);
      for (const type of POINTER_EVENTS) window.addEventListener(type, this.onPointer, true);
    }
    if (count <= 0) this.stop();
    this.shown = '';
    this.tick();
  }

  private stop(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
    for (const type of POINTER_EVENTS) window.removeEventListener(type, this.onPointer, true);
    this.root?.remove();
    this.root = null;
    this.box = null;
    this.showNative(true);
  }

  /**
   * Нажатия по строкам не должны доходить до плеера: он ставил бы видео на паузу и
   * тащил окно вместо выделения. Перехват на window в фазе захвата — раньше плеера.
   */
  private onPointer = (event: Event): void => {
    const target = event.target as Element | null;
    const node = target instanceof Element ? target : (target as Node | null)?.parentElement;
    if (!node?.closest?.(`[${ROOT_ATTR}]`)) {
      if (event.type === 'mouseup' || event.type === 'pointerup') this.pressed = false;
      return;
    }
    if (event.type === 'mousedown' || event.type === 'pointerdown') this.pressed = true;
    if (event.type === 'mouseup' || event.type === 'pointerup') this.pressed = false;
    event.stopPropagation();
    if (event.type === 'dragstart') event.preventDefault();
  };

  /** Выделение внутри строк, нажатая мышь или открытый разбор — строки замирают. */
  private frozen(): boolean {
    if (!this.root) return false;
    if (this.pressed || this.keep()) return true;
    const selection = document.getSelection();
    return Boolean(selection && !selection.isCollapsed && this.root.contains(selection.anchorNode));
  }

  private showNative(visible: boolean): void {
    const existing = document.getElementById(HIDE_NATIVE_ID);
    if (visible) {
      existing?.remove();
      return;
    }
    if (existing) return;
    const style = document.createElement('style');
    style.id = HIDE_NATIVE_ID;
    // Только невидимыми: DOM родных субтитров нужен истории экрана как запасной путь.
    style.textContent = '.ytp-caption-window-container { opacity: 0 !important; pointer-events: none !important; }';
    (document.head ?? document.documentElement).append(style);
  }

  private tick(): void {
    if (this.count <= 0) return;
    const host = player();
    const video = host?.querySelector('video');
    const cues = currentCues();
    // Нет дорожки (субтитры выключены, реклама, другой сайт) — показываем родные.
    if (!host || !video || !cues || cues.length === 0 || host.classList.contains('ad-showing')) {
      this.root?.remove();
      this.root = null;
      this.shown = '';
      this.showNative(true);
      return;
    }

    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = STYLE;
      (document.head ?? document.documentElement).append(style);
    }
    if (!this.root || !host.contains(this.root)) {
      this.root?.remove();
      this.root = document.createElement('div');
      this.root.setAttribute(ROOT_ATTR, '');
      this.mountTools(this.root);
      this.box = document.createElement('div');
      this.box.className = 'tsumugi-cap-box';
      this.root.append(this.box);
      host.append(this.root);
      this.shown = '';
    }
    this.showNative(false);
    this.place(host);
    if (this.frozen()) return;

    const index = lastStarted(cues, video.currentTime);
    const visible = index < 0 ? [] : cues.slice(Math.max(0, index - this.count + 1), index + 1);
    const key = visible.map((cue) => `${cue.start}`).join('|');
    if (key === this.shown) return;
    const previous = new Set(this.shown.split('|'));
    this.shown = key;

    this.box?.replaceChildren(
      ...visible.map((cue, position) => {
        const line = document.createElement('div');
        line.className = 'tsumugi-cap';
        line.dataset['age'] = String(visible.length - 1 - position);
        if (!previous.has(`${cue.start}`)) line.classList.add('is-new');
        line.textContent = cue.text;
        return line;
      }),
    );
  }

  /** Над панелью управления, когда она видна; размер шрифта — от высоты плеера. */
  private place(host: HTMLElement): void {
    if (!this.root) return;
    const height = host.clientHeight;
    const controls = !host.classList.contains('ytp-autohide');
    this.root.style.bottom = `${Math.round(controls ? Math.max(56, height * 0.1) : height * 0.04)}px`;
    this.root.style.fontSize = `${Math.round(Math.min(34, Math.max(14, height * 0.042)))}px`;
  }
}
