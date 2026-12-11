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

const STYLE = `
[${ROOT_ATTR}] {
  position: absolute; left: 50%; transform: translateX(-50%);
  z-index: 40; max-width: 82%; width: max-content;
  display: flex; flex-direction: column; align-items: center; gap: 2px;
  pointer-events: none; transition: bottom 200ms cubic-bezier(.2,.8,.2,1);
  font-family: "YouTube Noto", Roboto, "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", sans-serif;
}
[${ROOT_ATTR}] .tsumugi-cap {
  pointer-events: auto; user-select: text; -webkit-user-select: text; cursor: text;
  -webkit-user-drag: none;
  background: rgba(8, 8, 8, 0.75); color: #fff; padding: 0.08em 0.35em; border-radius: 3px;
  line-height: 1.35; text-align: center; white-space: pre-wrap;
  transition: opacity 220ms ease, color 220ms ease;
}
[${ROOT_ATTR}] .tsumugi-cap[data-age]:not([data-age="0"]) { opacity: 0.62; }
[${ROOT_ATTR}] .tsumugi-cap[data-age="0"] { opacity: 1; }
[${ROOT_ATTR}] .tsumugi-cap:hover { opacity: 1; }
[${ROOT_ATTR}] .tsumugi-cap::selection { background: rgba(255, 212, 71, 0.55); color: #000; }
[${ROOT_ATTR}] .tsumugi-cap.is-new { animation: tsumugi-cap-in 220ms cubic-bezier(.2,.8,.2,1); }
@keyframes tsumugi-cap-in { from { opacity: 0; transform: translateY(6px); } }
@media (prefers-reduced-motion: reduce) {
  [${ROOT_ATTR}], [${ROOT_ATTR}] .tsumugi-cap { transition: none; }
  [${ROOT_ATTR}] .tsumugi-cap.is-new { animation: none; }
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

  /** @param keep открыт разбор — строки не трогаем, пока его читают. */
  constructor(private readonly keep: () => boolean) {}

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

    this.root.replaceChildren(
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
