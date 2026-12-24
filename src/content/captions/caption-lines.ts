import { logEvent } from '../../shared/debug';
import { currentOffset, nudge } from './anime-subs';
import { currentCues, hasExternalCues, originalTrack, type TrackCue } from './caption-track';
import { cut, sentencesOf } from './cue-layout';
import { reportPart, takeReport, type PendingReport } from '../debug-report';
import { IS_YOUTUBE, mainVideo, player } from '../stage';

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
 * Что умеет панель:
 * - строки переезжают плавно: новая въезжает снизу, старые поднимаются, самая
 *   старая растворяется (FLIP — каждая строка едет из прежнего места в новое);
 * - перетаскивание за ручку ⠿, двойной щелчок по ней возвращает на место;
 * - размер — кнопками A−/A+ или Ctrl + колесо над панелью;
 * - прозрачность фона — в маленьком меню за кнопкой ◐;
 * - караоке: у автосубтитров есть время каждого слова, и слова подсвечиваются
 *   ровно под звук. У обычных субтитров времени слов нет — там строка просто белая.
 *
 * Пока пользователь выделяет текст, держит мышь нажатой или читает разбор, строки
 * не сдвигаются: иначе выделение уехало бы из-под курсора вместе со строкой.
 * Подсветка караоке при этом идёт дальше — она меняет только классы, не текст.
 *
 * Стрелки ← → (seek) ходят по тем же строкам, что на экране, — к началу строки выше
 * или ниже текущей — либо по целым предложениям.
 */

const ROOT_ATTR = 'data-tsumugi-captions';
const STYLE_ID = 'tsumugi-caption-lines-style';
const HIDE_NATIVE_ID = 'tsumugi-caption-lines-hide';
const TICK_MS = 150;
/** Перематываем чуть раньше первого слова, чтобы не срезать его начало. Меньше допуска в lastStarted. */
const SEEK_LEAD = 0.04;
/** Стрелку держат: строки листаются не чаще этого, мс. */
const SEEK_REPEAT_MS = 180;
/** Столько после перемотки не даём плееру увести видео, мс; и насколько оно может уйти само, с. */
const HOLD_MS = 800;
const HOLD_SLACK = 2.5;
/** Предложение только началось (секунд) — ← ведёт уже к прошлому, а не снова к его началу. */
const SENTENCE_FRESH = 1;
const POINTER_EVENTS = ['mousedown', 'mouseup', 'pointerdown', 'pointerup', 'click', 'dblclick', 'dragstart'] as const;

const PREFS_KEY = 'captionPanel';
interface Prefs {
  opacity: number;
  scale: number;
  karaoke: boolean;
  /** Центр панели по горизонтали и её нижний край — доли размера плеера; null — авто. */
  place: { x: number; y: number } | null;
}
const DEFAULTS: Prefs = { opacity: 0.82, scale: 1, karaoke: true, place: null };
const MIN_SCALE = 0.6;
const MAX_SCALE = 2.2;

/** Место над строками под панель инструментов и зазор до края плеера, px. */
const TOP_ROOM = 44;
/** Прошлые и следующие строки не занимают больше этой доли плеера. */
const CONTEXT_SHARE = 0.6;
const MIN_FONT = 13;
/** Столько после конца реплики строки ещё висят: успеть дочитать и выделить слово. */
const QUIET_SECONDS = 6;

const EASE = 'cubic-bezier(.2,.8,.2,1)';
const MOVE_MS = 320;
/** Имя анимации высоты панели — чтобы отменять её, не трогая чужие. */
const BOX_MOVE = 'tsumugi-box';

const STYLE = `
[${ROOT_ATTR}] {
  position: absolute; transform: translateX(-50%);
  z-index: 40; max-width: min(92%, 29em); width: max-content;
  display: flex; flex-direction: column; align-items: center;
  pointer-events: none;
  transition: bottom 240ms ${EASE}, left 240ms ${EASE};
  font-family: "YouTube Noto", Roboto, "Hiragino Sans", "Noto Sans JP", "Yu Gothic UI", sans-serif;
  --cap-alpha: ${DEFAULTS.opacity};
}
[${ROOT_ATTR}].is-dragging { transition: none; }
[${ROOT_ATTR}] .tsumugi-cap-box {
  pointer-events: auto; position: relative; overflow: hidden; box-sizing: border-box;
  display: flex; flex-direction: column; align-items: center; justify-content: flex-end; gap: 0.14em;
  padding: 0.42em 0.95em 0.48em;
  border-radius: 0.6em;
  background: rgba(12, 14, 20, var(--cap-alpha));
  -webkit-backdrop-filter: blur(calc(var(--cap-alpha) * 12px)) saturate(1.2);
  backdrop-filter: blur(calc(var(--cap-alpha) * 12px)) saturate(1.2);
  box-shadow: 0 12px 32px rgba(0, 0, 0, calc(var(--cap-alpha) * 0.45)),
    inset 0 0 0 1px rgba(255, 255, 255, calc(var(--cap-alpha) * 0.08));
}
[${ROOT_ATTR}] .tsumugi-cap-box:empty { display: none; }
[${ROOT_ATTR}] .tsumugi-cap {
  user-select: text; -webkit-user-select: text; cursor: text; -webkit-user-drag: none;
  color: rgba(214, 219, 230, 0.74); line-height: 1.42; text-align: center; white-space: pre-wrap;
  letter-spacing: 0.01em; will-change: transform;
  /* Перенос по смысловым группам: «1|時間半» и «来ないと|か、» больше не рвутся, а строки
     выходят примерно равными. auto-phrase работает только с lang="ja" на панели. */
  word-break: auto-phrase; line-break: strict; overflow-wrap: anywhere; text-wrap: balance;
  text-shadow: 0 0 2px rgba(0, 0, 0, 0.9), 0 1px 3px rgba(0, 0, 0, 0.75);
  transition: color 320ms ease;
}
[${ROOT_ATTR}] .tsumugi-cap.is-cut { display: none; }
[${ROOT_ATTR}] .tsumugi-cap-probe { position: absolute; left: 0; bottom: 0; visibility: hidden; pointer-events: none; font-weight: 500; }
[${ROOT_ATTR}] .tsumugi-cap[data-age="0"] { color: #fff; font-weight: 500; }
/* Следующая реплика — приглушённее прошлых: её ещё не произнесли. */
[${ROOT_ATTR}] .tsumugi-cap[data-age="-1"] { color: rgba(214, 219, 230, 0.5); }
[${ROOT_ATTR}] .tsumugi-cap:hover { color: #fff; }
/* Выделение — мягкая полупрозрачная заливка акцентом, текст остаётся белым и читаемым. */
[${ROOT_ATTR}] .tsumugi-cap::selection,
[${ROOT_ATTR}] .tsumugi-cap *::selection { background: rgba(255, 212, 71, 0.26); color: #fff; }

/* Караоке: ещё не прозвучавшие слова текущей строки приглушены, звучащее — акцентом. */
[${ROOT_ATTR}] .tsumugi-cap[data-age="0"].is-karaoke .tsumugi-w { color: rgba(255, 255, 255, 0.5); transition: color 140ms linear; }
[${ROOT_ATTR}] .tsumugi-cap[data-age="0"].is-karaoke .tsumugi-w.is-sung { color: #fff; }
[${ROOT_ATTR}] .tsumugi-cap[data-age="0"].is-karaoke .tsumugi-w.is-now {
  color: #ffd447; text-shadow: 0 0 2px rgba(0, 0, 0, 0.9), 0 0 12px rgba(255, 212, 71, 0.45);
}

/* Панель инструментов — появляется при наведении, тонкой «таблеткой» над строками. */
[${ROOT_ATTR}] .tsumugi-cap-tools {
  pointer-events: auto; align-self: center; position: relative; z-index: 3;
  display: flex; align-items: center; gap: 2px;
  margin-bottom: 6px; padding: 3px;
  border-radius: 999px; background: rgba(12, 14, 20, 0.78);
  -webkit-backdrop-filter: blur(10px); backdrop-filter: blur(10px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.35), inset 0 0 0 1px rgba(255, 255, 255, 0.06);
  font: 500 12px/1 system-ui, sans-serif;
  opacity: 0; transform: translateY(4px) scale(0.98); translate: 0 0;
  transition: opacity 180ms ease, transform 180ms ${EASE}, translate 260ms ${EASE}, background-color 180ms ease;
}
/* Курсор на кнопках: панелька стоит на месте, а блок меняется под ней (см. holdTools). */
[${ROOT_ATTR}] .tsumugi-cap-tools.is-held {
  background: rgba(12, 14, 20, 0.94);
  transition: opacity 180ms ease, transform 180ms ${EASE}, background-color 180ms ease;
}
[${ROOT_ATTR}]:hover .tsumugi-cap-tools,
[${ROOT_ATTR}].is-dragging .tsumugi-cap-tools,
[${ROOT_ATTR}] .tsumugi-cap-tools.is-open { opacity: 1; transform: none; }
[${ROOT_ATTR}] .tsumugi-cap-btn {
  all: unset; box-sizing: border-box; min-width: 26px; height: 24px; padding: 0 7px;
  display: inline-grid; place-items: center; border-radius: 999px;
  color: rgba(226, 230, 240, 0.85); cursor: pointer; font: inherit; letter-spacing: 0;
  transition: background-color 120ms ease, color 120ms ease;
}
[${ROOT_ATTR}] .tsumugi-cap-btn:hover { background: rgba(255, 255, 255, 0.1); color: #fff; }
[${ROOT_ATTR}] .tsumugi-cap-btn.is-on { color: #ffd447; }
[${ROOT_ATTR}] .tsumugi-cap-btn[data-act="move"] { cursor: grab; font-size: 14px; }
[${ROOT_ATTR}].is-dragging .tsumugi-cap-btn[data-act="move"] { cursor: grabbing; }
[${ROOT_ATTR}] .tsumugi-cap-sep { width: 1px; height: 14px; margin: 0 3px; background: rgba(255, 255, 255, 0.12); }
[${ROOT_ATTR}] .tsumugi-cap-time { display: flex; align-items: center; gap: 2px; }
[${ROOT_ATTR}] .tsumugi-cap-time[hidden] { display: none; }
[${ROOT_ATTR}] .tsumugi-cap-time .tsumugi-cap-size { min-width: 44px; }
[${ROOT_ATTR}] .tsumugi-cap-size { min-width: 34px; text-align: center; color: rgba(214, 219, 230, 0.7); font-variant-numeric: tabular-nums; }

/* Меню прозрачности — маленькое всплывающее окошко под кнопкой ◐. */
[${ROOT_ATTR}] .tsumugi-cap-pop {
  position: absolute; bottom: calc(100% + 6px); right: 0;
  display: flex; align-items: center; gap: 8px; padding: 8px 10px;
  border-radius: 10px; background: rgba(12, 14, 20, 0.92);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45), inset 0 0 0 1px rgba(255, 255, 255, 0.07);
  color: rgba(214, 219, 230, 0.85); white-space: nowrap;
  opacity: 0; transform: translateY(4px); pointer-events: none;
  transition: opacity 160ms ease, transform 160ms ${EASE};
}
[${ROOT_ATTR}] .tsumugi-cap-tools.is-open .tsumugi-cap-pop { opacity: 1; transform: none; pointer-events: auto; }
[${ROOT_ATTR}] .tsumugi-cap-pop input { width: 110px; accent-color: #ffd447; cursor: pointer; }
[${ROOT_ATTR}] .tsumugi-cap-pop output { min-width: 32px; text-align: right; font-variant-numeric: tabular-nums; }

/* Отчёт «что-то не так» — такое же окошко, с полем для пояснения. */
[${ROOT_ATTR}] .tsumugi-cap-report {
  position: absolute; bottom: calc(100% + 6px); left: 50%; width: 300px; box-sizing: border-box;
  display: flex; flex-direction: column; gap: 8px; padding: 10px;
  border-radius: 12px; background: rgba(12, 14, 20, 0.95); z-index: 2;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.45), inset 0 0 0 1px rgba(255, 255, 255, 0.08);
  color: rgba(214, 219, 230, 0.8); line-height: 1.4; text-align: left;
  opacity: 0; transform: translate(-50%, 4px) scale(0.98); pointer-events: none; visibility: hidden;
  transition: opacity 160ms ease, transform 180ms ${EASE}, visibility 160ms;
}
[${ROOT_ATTR}] .tsumugi-cap-report.is-below { bottom: auto; top: calc(100% + 6px); }
[${ROOT_ATTR}] .tsumugi-cap-tools.is-report { opacity: 1; transform: none; }
[${ROOT_ATTR}] .tsumugi-cap-tools.is-report .tsumugi-cap-report { opacity: 1; transform: translate(-50%, 0); pointer-events: auto; visibility: visible; transition-duration: 160ms, 180ms, 0s; }
[${ROOT_ATTR}] .tsumugi-cap-report input {
  all: unset; box-sizing: border-box; width: 100%; padding: 7px 9px; border-radius: 8px;
  background: rgba(255, 255, 255, 0.07); color: #fff; font: 400 13px/1.3 system-ui, "Noto Sans JP", sans-serif; cursor: text;
}
[${ROOT_ATTR}] .tsumugi-cap-report input:focus { box-shadow: 0 0 0 1.5px rgba(255, 212, 71, 0.6); }
[${ROOT_ATTR}] .tsumugi-cap-report input::placeholder { color: rgba(214, 219, 230, 0.45); }
[${ROOT_ATTR}] .tsumugi-cap-report small { font-size: 11px; color: rgba(214, 219, 230, 0.6); white-space: normal; }
[${ROOT_ATTR}] .tsumugi-cap-save {
  all: unset; box-sizing: border-box; padding: 8px 10px; border-radius: 8px; text-align: center; cursor: pointer;
  background: #ffd447; color: #14171f; font-weight: 600; transition: filter 120ms ease;
}
[${ROOT_ATTR}] .tsumugi-cap-save:hover { filter: brightness(1.08); }

@media (prefers-reduced-motion: reduce) {
  [${ROOT_ATTR}], [${ROOT_ATTR}] * { transition: none !important; }
}
`;

/**
 * Чем строка отличается от других. Одного времени начала мало: у исправленных
 * субтитров (subtitle-fix.ts) фраза начинается там же, где исходная строка, и панель
 * оставляла бы на экране старый текст.
 */
function cueKey(cue: TrackCue): string {
  return `${cue.start}|${cue.words ? 'w' : ''}|${cue.text}`;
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

/** Включены ли субтитры в самом плеере, и японские ли они. */
function nativeJapanese(host: HTMLElement): boolean {
  const lang = originalTrack()?.lang ?? '';
  return (lang === '' || lang.startsWith('ja')) && host.querySelector('.ytp-subtitles-button')?.getAttribute('aria-pressed') === 'true';
}

const reducedMotion = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

export class CaptionLines {
  private count = 0;
  /** Сколько следующих реплик показывать под текущей. */
  private ahead = 0;
  private solo = false;
  private letGo: (() => void) | null = null;
  private timeOffset = 0;
  private timer = 0;
  private frame = 0;
  private root: HTMLDivElement | null = null;
  private box: HTMLDivElement | null = null;
  private tools: HTMLDivElement | null = null;
  private shown = '';
  /** Начало строки, которая на экране стоит текущей. */
  private current: number | null = null;
  private soughtAt = 0;
  /** Предложения дорожки: считаются один раз, пока реплики те же. */
  private sentences = new WeakMap<TrackCue[], TrackCue[]>();
  /** Реплики, разложенные на ряды: мерить каждую заново на каждом шаге незачем. */
  private rowCache = new Map<string, TrackCue[]>();
  /** Условия последней подгонки под плеер: пока не меняются, мерить заново незачем. */
  private fitted = '';
  private pressed = false;
  private video: HTMLVideoElement | null = null;
  private prefs: Prefs = { ...DEFAULTS };
  /** Где стоит панелька кнопок, пока на ней курсор, — от левого верхнего угла плеера. */
  private held: { x: number; y: number } | null = null;
  private offset = { x: 0, y: 0 };
  private releaseTimer = 0;
  /** Снимок, сделанный в момент нажатия ⚑; ждёт пояснения. */
  private report: PendingReport | null = null;

  /** @param keep открыт разбор — строки не трогаем, пока его читают. */
  constructor(private readonly keep: () => boolean) {
    reportPart('captions', () => this.describe());
    void chrome.storage.local
      .get(PREFS_KEY)
      .then((stored) => {
        const saved = stored[PREFS_KEY] as Partial<Prefs> | undefined;
        if (saved) this.prefs = { ...DEFAULTS, ...saved };
        this.applyPrefs();
      })
      .catch(() => undefined);
  }

  /**
   * Сколько строк держать; 0 — выключить и вернуть родные субтитры.
   * @param solo как обычные субтитры: только текущая реплика, договорили — пропала.
   */
  setCount(count: number, ahead = false, solo = false): void {
    // Следующая реплика под текущей — только когда строк хватает и на прошлые.
    const next = count >= 3 && ahead && !solo ? 1 : 0;
    // Загруженные субтитры могли сменить или сдвинуть: кнопки времени показывают это сразу.
    this.showTime();
    if (count === this.count && next === this.ahead && solo === this.solo) return;
    this.solo = solo;
    this.ahead = next;
    if (count === this.count) {
      this.shown = '';
      this.tick();
      return;
    }
    this.count = count;
    if (count > 0 && !this.timer) {
      this.timer = window.setInterval(() => this.tick(), TICK_MS);
      for (const type of POINTER_EVENTS) window.addEventListener(type, this.onPointer, true);
      this.frame = requestAnimationFrame(() => this.sing());
    }
    if (count <= 0) this.stop();
    this.shown = '';
    this.tick();
  }

  /**
   * Перемотка назад (-1) или вперёд (1). Работает и без панели, по репликам родных
   * субтитров. false — перематывать не по чему, нажатие остаётся плееру (обычные 5 секунд).
   */
  seek(direction: -1 | 1, by: 'row' | 'sentence', repeat = false): boolean {
    const host = player();
    const video = mainVideo();
    const cues = currentCues();
    if (!host || !video || !cues || cues.length === 0 || host.classList.contains('ad-showing')) return false;
    if (!this.root && !nativeJapanese(host)) return false;
    if (repeat && performance.now() - this.soughtAt < SEEK_REPEAT_MS) return true;

    // Строки замерли (открыт разбор, выделен текст), а видео могло уйти вперёд: считаем от того, что на экране.
    const now = video.currentTime;
    const from = this.frozen() && this.current !== null ? this.current : now;
    const target =
      by === 'sentence'
        ? this.sentenceTo(direction, cues, from, now)
        : this.rowTo(direction, this.rowsAround(cues, from, host, Math.max(2, this.count)), now);
    if (!target) return false;

    this.soughtAt = performance.now();
    video.currentTime = Math.max(0, target.start - SEEK_LEAD);
    if (!IS_YOUTUBE) this.hold(video, video.currentTime);
    logEvent('перемотка', `${now.toFixed(2)} → ${target.start.toFixed(2)} ${target.text}`);
    // Выделение держало бы строки на месте; при открытом разборе оно принадлежит ему.
    if (this.frozen() && !this.keep()) document.getSelection()?.removeAllRanges();
    this.tick(true);
    return true;
  }

  /**
   * Плеер сайта мог узнать о стрелке своим путём и следом сдвинуть видео на свои 5 секунд.
   * Недолго после перемотки возвращаем его на строку. Щелчок или клавиша — уже новая воля.
   */
  private hold(video: HTMLVideoElement, time: number): void {
    this.letGo?.();
    let tries = 3;
    const back = (): void => {
      if (Math.abs(video.currentTime - time) < HOLD_SLACK) return;
      logEvent('перемотка', `плеер увёл на ${video.currentTime.toFixed(2)}, возвращаем ${time.toFixed(2)}`);
      if ((tries -= 1) < 0) return letGo();
      video.currentTime = time;
    };
    const letGo = (): void => {
      window.clearTimeout(timer);
      video.removeEventListener('seeking', back);
      for (const type of ['pointerdown', 'keydown'] as const) window.removeEventListener(type, letGo, true);
      this.letGo = null;
    };
    const timer = window.setTimeout(letGo, HOLD_MS);
    video.addEventListener('seeking', back);
    for (const type of ['pointerdown', 'keydown'] as const) window.addEventListener(type, letGo, true);
    this.letGo = letGo;
  }

  /** Видео сейчас двинут по другой просьбе: место после стрелки больше не держим. */
  release(): void {
    this.letGo?.();
  }

  /** Строка выше или ниже текущей — тех самых, что видны на экране. */
  private rowTo(direction: -1 | 1, around: { rows: TrackCue[]; index: number }, now: number): TrackCue | undefined {
    const { rows, index } = around;
    const here = rows[index]?.start ?? -Infinity;
    let to = index + direction;
    // Начавшиеся одновременно — для перемотки одна строка, иначе ← застряла бы на месте.
    while (direction < 0 && to >= 0 && rows[to]!.start > here - 0.06) to -= 1;
    // Выше первой строки ничего нет: сначала к её началу, а оттуда — уже как в плеере.
    if (to < 0 && index >= 0 && now > here + 0.5) to = 0;
    return rows[to];
  }

  /** ← к началу этого предложения, а от самого начала — к прошлому; → к следующему. */
  private sentenceTo(direction: -1 | 1, cues: TrackCue[], from: number, now: number): TrackCue | undefined {
    let list = this.sentences.get(cues);
    if (!list) {
      list = sentencesOf(cues);
      this.sentences.set(cues, list);
    }
    const index = lastStarted(list, from);
    const here = list[index]?.start ?? -Infinity;
    if (direction > 0) return list[index + 1];
    if (index >= 0 && now > here + SENTENCE_FRESH) return list[index];
    let to = index - 1;
    while (to >= 0 && list[to]!.start > here - 0.06) to -= 1;
    return list[to];
  }

  private stop(): void {
    window.clearInterval(this.timer);
    this.timer = 0;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    for (const type of POINTER_EVENTS) window.removeEventListener(type, this.onPointer, true);
    this.root?.remove();
    this.root = null;
    this.box = null;
    this.tools = null;
    this.showNative(true);
  }

  private save(): void {
    void chrome.storage.local.set({ [PREFS_KEY]: this.prefs }).catch(() => undefined);
  }

  private applyPrefs(): void {
    if (!this.root) return;
    this.root.style.setProperty('--cap-alpha', String(this.prefs.opacity));
    const range = this.root.querySelector<HTMLInputElement>('.tsumugi-cap-pop input');
    if (range) range.value = String(Math.round(this.prefs.opacity * 100));
    const output = this.root.querySelector('.tsumugi-cap-pop output');
    if (output) output.textContent = `${Math.round(this.prefs.opacity * 100)}%`;
    this.showTime();
    const size = this.root.querySelector('.tsumugi-cap-tools > .tsumugi-cap-size');
    if (size) size.textContent = `${Math.round(this.prefs.scale * 100)}%`;
    this.root.querySelector('[data-act="karaoke"]')?.classList.toggle('is-on', this.prefs.karaoke);
    const host = player();
    if (host) this.place(host);
  }

  /* ----------------------------- нажатия ------------------------------ */

  /**
   * Нажатия по панели не должны доходить до плеера: он ставил бы видео на паузу и
   * тащил окно вместо выделения. Перехват на window в фазе захвата — раньше плеера;
   * поэтому и кнопки панели обрабатываются прямо здесь: до их собственных
   * обработчиков событие уже не дошло бы.
   */
  private onPointer = (event: Event): void => {
    const target = event.target as Element | null;
    const node = target instanceof Element ? target : (target as Node | null)?.parentElement;
    if (!node?.closest?.(`[${ROOT_ATTR}]`)) {
      if (event.type === 'mouseup' || event.type === 'pointerup') this.pressed = false;
      // Щелчок мимо закрывает меню прозрачности.
      if (event.type === 'mousedown') {
        this.tools?.classList.remove('is-open');
        this.closeReport();
      }
      return;
    }
    event.stopPropagation();
    if (event.type === 'dragstart') event.preventDefault();

    const act = node.closest<HTMLElement>('[data-act]')?.dataset['act'];
    if (event.type === 'pointerdown' && act === 'move') {
      this.startDrag(event as PointerEvent);
      return;
    }
    if (event.type === 'dblclick' && act === 'move') {
      this.prefs.place = null;
      this.save();
      this.applyPrefs();
      return;
    }
    if (event.type === 'click' && act) {
      this.act(act, event as MouseEvent);
      return;
    }
    // Ползунок и подписи в меню — обычные элементы формы, им нужно только не пустить событие к плееру.
    if (node.closest('.tsumugi-cap-tools')) return;
    if (event.type === 'mousedown' || event.type === 'pointerdown') this.pressed = true;
    if (event.type === 'mouseup' || event.type === 'pointerup') this.pressed = false;
  };

  private act(act: string, event: MouseEvent): void {
    if (act === 'smaller' || act === 'bigger') this.resize(act === 'bigger' ? 0.1 : -0.1);
    else if (act === 'earlier' || act === 'later') nudge((act === 'later' ? 1 : -1) * (event.shiftKey ? 1 : 0.1));
    else if (act === 'alpha') this.tools?.classList.toggle('is-open');
    else if (act === 'report') this.toggleReport();
    else if (act === 'report-save') void this.saveReport();
    else if (act === 'karaoke') {
      this.prefs.karaoke = !this.prefs.karaoke;
      this.save();
      this.applyPrefs();
      // Строки переиспользуются по ключу — здесь их разметка меняется, собираем заново.
      this.box?.replaceChildren();
      this.shown = '';
      this.tick();
    }
  }

  /** Обычное место панельки: середина блока, над его верхним краем. */
  private toolsHome(): { x: number; y: number } | null {
    const root = this.root?.getBoundingClientRect();
    const host = player()?.getBoundingClientRect();
    return root && host ? { x: root.left + root.width / 2 - host.left, y: root.top - host.top } : null;
  }

  /**
   * Блок прижат к низу и растёт вверх, поэтому с каждым нажатием A+ кнопки уезжали
   * из-под курсора. Пока курсор на панельке, сдвигаем её обратно ровно на столько, на
   * сколько уехал блок, — каждый кадр, чтобы она не дрожала и при смене строк.
   */
  private holdTools(): void {
    const tools = this.tools;
    const home = this.held && this.toolsHome();
    if (!tools || !this.held || !home) return;
    if (this.root?.classList.contains('is-dragging')) {
      // Перетаскивают весь блок — панелька едет вместе с ним и остаётся там, где отпустили.
      this.held = { x: home.x + this.offset.x, y: home.y + this.offset.y };
      return;
    }
    const x = this.held.x - home.x;
    const y = this.held.y - home.y;
    if (Math.abs(x - this.offset.x) < 0.1 && Math.abs(y - this.offset.y) < 0.1) return;
    this.offset = { x, y };
    tools.style.translate = `${x.toFixed(1)}px ${y.toFixed(1)}px`;
  }

  private grabTools = (): void => {
    window.clearTimeout(this.releaseTimer);
    if (this.held) return;
    const home = this.toolsHome();
    if (!home) return;
    // Могла ещё ехать назад к блоку — подхватываем там, где её застали.
    const [x = 0, y = 0] = this.tools ? getComputedStyle(this.tools).translate.split(' ').map((part) => parseFloat(part) || 0) : [];
    this.held = { x: home.x + x, y: home.y + y };
    this.offset = { x, y };
    if (this.tools) this.tools.style.translate = `${x}px ${y}px`;
    this.tools?.classList.add('is-held');
  };

  /** Курсор ушёл: чуть ждём (мог соскользнуть) и плавно возвращаем панельку к блоку. */
  private releaseTools = (): void => {
    window.clearTimeout(this.releaseTimer);
    this.releaseTimer = window.setTimeout(() => {
      if (this.root?.classList.contains('is-dragging')) {
        this.releaseTools();
        return;
      }
      this.held = null;
      this.offset = { x: 0, y: 0 };
      this.tools?.classList.remove('is-held');
      if (this.tools) this.tools.style.translate = '';
    }, 350);
  };

  private toggleReport(): void {
    const tools = this.tools;
    const form = tools?.querySelector<HTMLElement>('.tsumugi-cap-report');
    const host = player();
    if (!tools || !form || !host) return;
    if (this.report) {
      this.closeReport();
      return;
    }
    this.report = takeReport();
    // Над панелью места может не быть — тогда окошко ложится поверх строк.
    const above = tools.getBoundingClientRect().top - host.getBoundingClientRect().top;
    form.classList.toggle('is-below', above < form.offsetHeight + 10);
    tools.classList.remove('is-open');
    tools.classList.add('is-report');
    form.querySelector('input')?.focus({ preventScroll: true });
  }

  private closeReport(): void {
    this.report = null;
    this.tools?.classList.remove('is-report');
    const input = this.tools?.querySelector<HTMLInputElement>('.tsumugi-cap-report input');
    if (input) {
      input.value = '';
      input.blur();
    }
  }

  private async saveReport(): Promise<void> {
    const report = this.report;
    const button = this.tools?.querySelector<HTMLElement>('.tsumugi-cap-save');
    if (!report || !button) return;
    // Второе нажатие, пока файл собирается, второго файла не создаёт.
    this.report = null;
    const comment = this.tools?.querySelector<HTMLInputElement>('.tsumugi-cap-report input')?.value ?? '';
    const label = button.textContent;
    try {
      await report.save(comment);
      button.textContent = 'Сохранено в загрузки';
    } catch {
      button.textContent = 'Не получилось — обновите страницу';
    }
    window.setTimeout(() => {
      button.textContent = label;
      // За это время могли начать новый отчёт — его не закрываем.
      if (!this.report) this.closeReport();
    }, 1600);
  }

  /** Что сейчас на экране — для отчёта. */
  private describe(): unknown {
    const host = player();
    const rect = (element: Element | null | undefined): string | null => {
      const value = element?.getBoundingClientRect();
      const from = host?.getBoundingClientRect();
      if (!value || !from) return null;
      return `x ${Math.round(value.left - from.left)}, y ${Math.round(value.top - from.top)}, ${Math.round(value.width)}×${Math.round(value.height)}`;
    };
    return {
      count: this.count,
      ahead: this.ahead,
      prefs: this.prefs,
      frozen: this.frozen(),
      player: host ? `${host.clientWidth}×${host.clientHeight}` : null,
      font: this.root?.style.fontSize ?? null,
      box: rect(this.box),
      lines: this.liveLines().map((line) => ({
        age: line.dataset['age'],
        start: line.dataset['start'],
        text: line.textContent,
        hidden: line.classList.contains('is-cut'),
        rect: rect(line),
        sung: line.querySelectorAll('.is-sung').length,
        words: line.querySelectorAll('.tsumugi-w').length,
      })),
      native: Array.from(host?.querySelectorAll('.ytp-caption-segment') ?? []).map((segment) => segment.textContent),
    };
  }

  private resize(delta: number): void {
    const next = Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, this.prefs.scale + delta)) * 10) / 10;
    if (next === this.prefs.scale) return;
    this.prefs.scale = next;
    this.save();
    // Другой шрифт — другие ряды: собираем сразу и без анимации, это не смена строк.
    if (!this.frozen()) {
      this.box?.replaceChildren();
      this.shown = '';
      this.tick();
    }
    this.applyPrefs();
    this.holdTools();
  }

  /** Ctrl + колесо над панелью — размер; страница при этом не масштабируется. */
  private onWheel = (event: WheelEvent): void => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    this.resize(event.deltaY < 0 ? 0.1 : -0.1);
  };

  private startDrag(event: PointerEvent): void {
    const root = this.root;
    const host = player();
    if (!root || !host) return;
    event.preventDefault();
    const frame = host.getBoundingClientRect();
    const rect = root.getBoundingClientRect();
    const grabX = event.clientX - (rect.left + rect.width / 2);
    const grabY = rect.bottom - event.clientY;
    root.classList.add('is-dragging');

    const move = (moveEvent: PointerEvent): void => {
      const half = rect.width / 2;
      const x = Math.min(frame.width - half, Math.max(half, moveEvent.clientX - grabX - frame.left));
      const bottom = Math.min(frame.height - rect.height, Math.max(0, frame.bottom - (moveEvent.clientY + grabY)));
      this.prefs.place = { x: x / frame.width, y: bottom / frame.height };
      this.place(host);
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      root.classList.remove('is-dragging');
      this.save();
    };
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
  }

  /* ----------------------------- отрисовка ----------------------------- */

  /** Выделение внутри строк, нажатая мышь или открытый разбор — строки замирают. */
  private frozen(): boolean {
    if (!this.root) return false;
    if (this.pressed || this.keep() || this.root.classList.contains('is-dragging')) return true;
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

  private mount(host: HTMLElement): void {
    this.root?.remove();
    const root = document.createElement('div');
    root.setAttribute(ROOT_ATTR, '');
    root.innerHTML = `
      <div class="tsumugi-cap-tools">
        <button class="tsumugi-cap-btn" data-act="move" title="Перетащить · двойной щелчок — вернуть на место">⠿</button>
        <span class="tsumugi-cap-sep"></span>
        <button class="tsumugi-cap-btn" data-act="smaller" title="Мельче (Ctrl + колесо)">A−</button>
        <span class="tsumugi-cap-size"></span>
        <button class="tsumugi-cap-btn" data-act="bigger" title="Крупнее (Ctrl + колесо)">A+</button>
        <span class="tsumugi-cap-sep"></span>
        <span class="tsumugi-cap-time" hidden>
          <button class="tsumugi-cap-btn" data-act="earlier" title="Субтитры отстают от звука — показывать раньше (с Shift — на секунду)">−</button>
          <span class="tsumugi-cap-size" title="Сдвиг субтитров"></span>
          <button class="tsumugi-cap-btn" data-act="later" title="Субтитры спешат — показывать позже (с Shift — на секунду)">+</button>
          <span class="tsumugi-cap-sep"></span>
        </span>
        <button class="tsumugi-cap-btn" data-act="karaoke" title="Подсветка слов под звук (у автосубтитров)">♪</button>
        <button class="tsumugi-cap-btn" data-act="alpha" title="Прозрачность фона">◐</button>
        <button class="tsumugi-cap-btn" data-act="report" title="Что-то не так — сохранить отчёт для отладки">⚑</button>
        <label class="tsumugi-cap-pop">Фон <input type="range" min="0" max="100" step="5" /><output></output></label>
        <div class="tsumugi-cap-report">
          <input type="text" maxlength="500" placeholder="Что не так? Можно не писать" />
          <button class="tsumugi-cap-save" data-act="report-save">Сохранить отчёт</button>
          <small>Файл останется на компьютере. Внутри — адрес видео, субтитры вокруг этого места, последние разборы и журнал. Ключей API нет.</small>
        </div>
      </div>
      <div class="tsumugi-cap-box"></div>`;
    this.tools = root.querySelector('.tsumugi-cap-tools');
    this.box = root.querySelector('.tsumugi-cap-box');
    window.clearTimeout(this.releaseTimer);
    this.held = null;
    this.tools?.addEventListener('pointerenter', this.grabTools);
    this.tools?.addEventListener('pointerleave', this.releaseTools);
    root.querySelector<HTMLInputElement>('.tsumugi-cap-pop input')?.addEventListener('input', (event) => {
      this.prefs.opacity = Number((event.target as HTMLInputElement).value) / 100;
      this.applyPrefs();
    });
    root.querySelector('.tsumugi-cap-pop input')?.addEventListener('change', () => this.save());
    root.addEventListener('wheel', this.onWheel, { passive: false });
    // Печать в поле отчёта — не горячие клавиши плеера.
    const comment = root.querySelector<HTMLInputElement>('.tsumugi-cap-report input');
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
      comment?.addEventListener(type, (event) => {
        event.stopPropagation();
        if (type !== 'keydown' || event.isComposing) return;
        if (event.key === 'Enter') void this.saveReport();
        else if (event.key === 'Escape') this.closeReport();
      });
    }
    host.append(root);
    this.root = root;
    this.shown = '';
    this.fitted = '';
    this.applyPrefs();
  }

  /** @param force перемотка стрелкой: строки сдвигаются, даже если замерли. */
  private tick(force = false): void {
    if (this.count <= 0) return;
    const host = player();
    const video = mainVideo();
    const cues = currentCues();
    this.video = video;
    // Нет дорожки (субтитры выключены, реклама, другой сайт) — показываем родные.
    if (!host || !video || !cues || cues.length === 0 || host.classList.contains('ad-showing')) {
      this.root?.remove();
      this.root = null;
      this.box = null;
      this.shown = '';
      this.current = null;
      this.showNative(true);
      return;
    }

    if (!document.getElementById(STYLE_ID)) {
      const style = document.createElement('style');
      style.id = STYLE_ID;
      style.textContent = STYLE;
      (document.head ?? document.documentElement).append(style);
    }
    if (!this.root || !host.contains(this.root)) this.mount(host);
    this.showNative(false);
    this.place(host);
    // Подсветка идёт и по таймеру: кадры анимации в фоновой вкладке не приходят.
    this.sing(false);
    if (!force && this.frozen()) return;

    const { rows, index, cueStart, cueEnd } = this.rowsAround(cues, video.currentTime, host, this.count);
    // Без следующей строки остаток текущей фразы всё равно виден: полфразы не прочитать.
    const ahead = this.ahead || Math.min(this.count - 1, Math.max(0, cueEnd - 1 - index));
    const back = this.count - 1 - ahead;
    const quiet = this.silent(cues, video.currentTime);
    const visible = quiet || (index < 0 && !this.ahead) ? [] : this.solo ? rows.slice(cueStart, cueEnd) : rows.slice(Math.max(0, index - back), index + 1 + ahead);
    const current = quiet || index < 0 ? undefined : rows[index];
    // Текущая — тоже в ключе: ряды одной фразы сменяются, а набор строк остаётся прежним.
    const key = `${this.prefs.karaoke}|${current?.start ?? ''}|${visible.map(cueKey).join('\n')}`;
    if (key === this.shown) return;
    this.shown = key;
    logEvent('строки', visible.map((cue) => `${cue === current ? '▶ ' : ''}${cue.start.toFixed(2)} ${cue.text}`));
    const rewind = current !== undefined && this.current !== null && current.start < this.current;
    this.current = current?.start ?? null;
    this.render(visible, current, rewind);
  }

  /**
   * Ряды вокруг этого момента и номер текущего. Всё считаем рядами, а не репликами: длинная
   * фраза в два ряда иначе вытесняла прошлую строку, и текущая оказывалась то посередине, то сверху.
   */
  private rowsAround(
    cues: TrackCue[],
    time: number,
    host: HTMLElement,
    reach: number,
  ): { rows: TrackCue[]; index: number; cueStart: number; cueEnd: number } {
    const cue = lastStarted(cues, time);
    const rows: TrackCue[] = [];
    let cueStart = 0;
    let cueEnd = 0;
    for (let at = Math.max(0, cue - reach); at <= Math.min(cues.length - 1, cue + reach); at += 1) {
      if (at === cue) cueStart = rows.length;
      rows.push(...this.rowsOf(cues[at]!, cues[at + 1], host));
      if (at === cue) cueEnd = rows.length;
    }
    return { rows, index: lastStarted(rows, time), cueStart, cueEnd };
  }

  /**
   * Давно молчат. В загруженных субтитрах конец реплики известен точно, и в заставке или
   * немой сцене прошлая фраза не должна висеть поверх картинки.
   */
  private silent(cues: TrackCue[], time: number): boolean {
    if (!hasExternalCues()) return false;
    const at = lastStarted(cues, time);
    const cue = cues[at];
    if (!cue) return false;
    const next = cues[at + 1]?.start ?? Infinity;
    // Соседние реплики сменяются без мигания: короткую паузу между ними не прячем.
    if (this.solo) return time > cue.end + 0.15 && next - cue.end > 0.5;
    return time > cue.end + QUIET_SECONDS && next - time > this.ahead * 2;
  }

  /** Кнопки времени — только у загруженных субтитров: у родных время своё. */
  private showTime(): void {
    const box = this.tools?.querySelector<HTMLElement>('.tsumugi-cap-time');
    if (!box) return;
    box.hidden = !hasExternalCues();
    const offset = currentOffset();
    if (offset !== this.timeOffset) {
      // Сдвинулось время, а не речь: строки встают на новые места без переезда.
      this.timeOffset = offset;
      this.box?.replaceChildren();
      this.shown = '';
    }
    const label = box.querySelector('.tsumugi-cap-size');
    if (label) label.textContent = `${offset > 0 ? '+' : offset < 0 ? '−' : ''}${Math.abs(offset).toFixed(1).replace('.', ',')} с`;
  }

  private fontSize(host: HTMLElement): number {
    return Math.round(Math.min(34, Math.max(14, host.clientHeight * 0.042)) * this.prefs.scale);
  }

  /**
   * Реплика, разложенная на ряды экрана. Где переносить, решает сам браузер (по смысловым
   * группам и поровну): кладём текст в невидимую строку той же ширины и смотрим, где он
   * перенёсся. Время ряда — по его первому слову.
   */
  private rowsOf(cue: TrackCue, next: TrackCue | undefined, host: HTMLElement): TrackCue[] {
    const root = this.root;
    if (!root) return [cue];
    const font = this.fontSize(host);
    // Те же пределы, что у панели в стилях: 92% плеера, 29em, поля по 0.95em.
    const width = Math.floor(Math.min(host.clientWidth * 0.92, font * 29) - font * 1.9 - 6);
    // Последнее слово — на случай, если то же видео исправили заново с другим временем.
    const key = `${width}|${font}|${cueKey(cue)}|${cue.words?.[cue.words.length - 1]?.start ?? cue.end}`;
    const cached = this.rowCache.get(key);
    if (cached) return cached;

    const probe = document.createElement('div');
    probe.className = 'tsumugi-cap tsumugi-cap-probe';
    probe.style.width = `${width}px`;
    probe.style.fontSize = `${font}px`;
    probe.textContent = cue.text;
    root.append(probe);
    const breaks: number[] = [];
    const node = probe.firstChild;
    if (node && probe.offsetHeight > font * 2) {
      const range = document.createRange();
      let bottom = -Infinity;
      for (let at = 0; at < cue.text.length; at += 1) {
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        const rect = range.getBoundingClientRect();
        if (rect.width === 0) continue;
        if (bottom > -Infinity && rect.top > bottom - rect.height * 0.3) breaks.push(at);
        bottom = rect.bottom;
      }
    }
    probe.remove();

    // Реплика может числиться на экране дольше, чем звучит: ряды не должны зайти на следующую.
    let rest: TrackCue = { ...cue, end: next ? Math.max(cue.start + 0.2, Math.min(cue.end, next.start)) : cue.end };
    const rows: TrackCue[] = [];
    for (const at of breaks) {
      // cut убирает пробелы на стыке — считаем от конца, он не сдвигается.
      const [head, tail] = cut(rest, rest.text.length - (cue.text.length - at));
      rows.push(head);
      rest = tail;
    }
    rows.push(rest);
    const result = breaks.length > 0 ? rows : [cue];
    if (this.rowCache.size > 300) this.rowCache.clear();
    this.rowCache.set(key, result);
    return result;
  }

  private line(cue: TrackCue): HTMLElement {
    const line = document.createElement('div');
    line.className = 'tsumugi-cap';
    line.dataset['start'] = String(cue.start);
    line.dataset['key'] = cueKey(cue);
    if (this.prefs.karaoke && cue.words) {
      line.classList.add('is-karaoke');
      for (const word of cue.words) {
        const span = document.createElement('span');
        span.className = 'tsumugi-w';
        span.dataset['t'] = String(word.start);
        span.textContent = word.text;
        line.append(span);
      }
    } else {
      line.textContent = cue.text;
    }
    return line;
  }

  /**
   * Смена строк с анимацией (FLIP). Строки, оставшиеся на экране, переиспользуются —
   * их запоминаем до правки, а после сдвигаем трансформом из прежнего места в новое.
   * Новая въезжает снизу, ушедшая растворяется, уходя вверх; высота панели тоже
   * меняется плавно, а не скачком. При перемотке назад (rewind) лента едет вниз.
   */
  private render(visible: TrackCue[], current: TrackCue | undefined, rewind: boolean): void {
    const box = this.box;
    if (!box) return;
    const animate = !reducedMotion() && box.childElementCount > 0;

    const existing = new Map<string, HTMLElement>();
    for (const element of Array.from(box.children) as HTMLElement[]) {
      if (element.dataset['leaving']) continue;
      existing.set(element.dataset['key'] ?? '', element);
    }
    const before = new Map<HTMLElement, DOMRect>();
    for (const element of existing.values()) {
      if (!element.classList.contains('is-cut')) before.set(element, element.getBoundingClientRect());
    }
    const boxBefore = box.getBoundingClientRect();
    // Стрелку жмут часто: прошлый переезд мог не закончиться, а мерить нужно конечную высоту.
    for (const running of box.getAnimations()) if (running.id === BOX_MOVE) running.cancel();

    const keep = new Set(visible.map(cueKey));
    const leaving = [...existing.entries()].filter(([start]) => !keep.has(start)).map(([, element]) => element);

    // Возраст строки: 0 — текущая, больше — прошлые, -1 — следующая (ещё не прозвучала).
    const at = current ? visible.indexOf(current) : -1;
    const lines = visible.map((cue, position) => {
      const line = existing.get(cueKey(cue)) ?? this.line(cue);
      line.dataset['age'] = String(at < 0 ? -1 : Math.max(-1, at - position));
      return line;
    });
    for (const element of Array.from(box.children)) if (!lines.includes(element as HTMLElement)) element.remove();
    box.append(...lines);
    const host = player();
    if (host) this.place(host);
    this.sing(false);

    if (!animate) return;
    // Строка могла не уместиться в отведённые ряды: на экране это такой же уход вверх.
    const onScreen = lines.filter((line) => !line.classList.contains('is-cut'));
    leaving.push(...lines.filter((line) => line.classList.contains('is-cut') && before.has(line)));
    const boxAfter = box.getBoundingClientRect();
    const options = { duration: MOVE_MS, easing: EASE };

    // Панель меняет высоту плавно; содержимое в ней прижато к низу, как у субтитров.
    if (Math.abs(boxAfter.height - boxBefore.height) > 1) {
      box.animate([{ height: `${boxBefore.height}px` }, { height: `${boxAfter.height}px` }], { ...options, id: BOX_MOVE });
    }

    // Сдвиг, оставшийся от незаконченного переезда: без него видно, где строка встанет в итоге.
    const rest = new Map(onScreen.map((line) => [line, new DOMMatrix(getComputedStyle(line).transform).m42]));
    const moved = (line: HTMLElement, was: DOMRect): number => was.top - (line.getBoundingClientRect().top - (rest.get(line) ?? 0));

    // На сколько уехали оставшиеся строки (вверх — больше нуля). Всё движется одной лентой с
    // этим шагом: ушедшая строка едет ровно так же, как соседние, — расстояние между ними не
    // меняется, и строки не наползают друг на друга.
    let shift = 0;
    for (const line of onScreen) {
      const was = before.get(line);
      if (was && Math.abs(moved(line, was)) > Math.abs(shift)) shift = moved(line, was);
    }
    const step = (element: HTMLElement): number => (Math.abs(shift) > 0.5 ? shift : row(element) * (rewind ? -0.5 : 0.5));
    const row = (element: HTMLElement): number =>
      (before.get(element)?.height ?? element.getBoundingClientRect().height) + parseFloat(getComputedStyle(box).rowGap || '0');

    for (const line of onScreen) {
      const was = before.get(line);
      if (was) {
        const dy = moved(line, was);
        if (Math.abs(dy) > 0.5 || Math.abs(rest.get(line) ?? 0) > 0.5) line.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], options);
      } else {
        // Новая въезжает тем же шагом, проявляясь; край панели её обрезает.
        const from = step(line);
        line.animate(
          [
            { opacity: 0, transform: `translateY(${from}px)`, filter: 'blur(2px)' },
            { opacity: 0.35, transform: `translateY(${from * 0.6}px)`, filter: 'blur(1px)', offset: 0.4 },
            { opacity: 1, transform: 'none', filter: 'blur(0)' },
          ],
          options,
        );
      }
    }
    // Ушедшие строки: копия на прежнем месте уходит вместе с лентой, гаснет и прячется
    // за край панели. Зазор до соседней строки всё время тот же.
    for (const element of leaving) {
      const was = before.get(element);
      if (!was) continue;
      const rise = step(element);
      const ghost = element.cloneNode(true) as HTMLElement;
      ghost.dataset['leaving'] = '1';
      ghost.classList.remove('is-cut');
      Object.assign(ghost.style, {
        position: 'absolute',
        // Своя прежняя ширина: панель могла сузиться, и строка перенеслась бы заново на ходу.
        width: `${Math.ceil(was.width)}px`,
        left: `calc(50% - ${Math.ceil(was.width) / 2}px)`,
        // От низа: панель растёт вверх, и низ — единственное, что стоит на месте.
        bottom: `${boxAfter.bottom - was.bottom}px`,
        pointerEvents: 'none',
      });
      box.append(ghost);
      ghost
        .animate(
          [
            { opacity: 1, transform: 'none', filter: 'blur(0)' },
            { opacity: 0.3, transform: `translateY(${-rise * 0.5}px)`, filter: 'blur(1px)', offset: 0.5 },
            { opacity: 0, transform: `translateY(${-rise}px)`, filter: 'blur(2px)' },
          ],
          options,
        )
        .finished.then(
          () => ghost.remove(),
          () => ghost.remove(),
        );
    }
  }

  /** Караоке: каждый кадр отмечаем прозвучавшие слова текущей строки. */
  private sing = (loop: unknown = true): void => {
    if (loop !== false && this.count > 0) this.frame = requestAnimationFrame(() => this.sing());
    this.holdTools();
    const video = this.video;
    const line = this.box?.querySelector<HTMLElement>('.tsumugi-cap.is-karaoke[data-age="0"]');
    if (!video || !line) return;
    const time = video.currentTime;
    const words = line.querySelectorAll<HTMLElement>('.tsumugi-w');
    let now: HTMLElement | null = null;
    for (const word of words) {
      const sung = Number(word.dataset['t']) <= time + 0.03;
      word.classList.toggle('is-sung', sung);
      if (sung) now = word;
      word.classList.remove('is-now');
    }
    now?.classList.add('is-now');
  };

  /** Своё место, если его задали перетаскиванием; иначе — над панелью управления. */
  private place(host: HTMLElement): void {
    if (!this.root) return;
    const height = host.clientHeight;
    const width = host.clientWidth;
    const lang = hasExternalCues() ? 'ja' : (originalTrack()?.lang ?? '');
    this.root.lang = lang && !/^ja\b/i.test(lang) ? lang : 'ja';
    const place = this.prefs.place;
    this.fit(height, width, this.fontSize(host));
    if (place) {
      // Своё место помним точно, но за край плеера выросшую панель не выпускаем.
      const half = this.root.offsetWidth / 2;
      const top = height - this.linesHeight() - TOP_ROOM;
      this.root.style.left = `${Math.round(Math.min(Math.max(place.x * width, half), Math.max(half, width - half)))}px`;
      this.root.style.bottom = `${Math.round(Math.max(0, Math.min(place.y * height, top)))}px`;
      return;
    }
    const controls = !host.classList.contains('ytp-autohide');
    this.root.style.left = '50%';
    this.root.style.bottom = `${Math.round(controls ? Math.max(56, height * 0.1) : height * 0.04)}px`;
  }

  /** Строки панели без уходящих копий. */
  private liveLines(): HTMLElement[] {
    return (Array.from(this.box?.children ?? []) as HTMLElement[]).filter((line) => !line.dataset['leaving']);
  }

  /** Сколько рядов текста видно с учётом переносов. */
  private rows(): number {
    return this.liveLines()
      .filter((line) => !line.classList.contains('is-cut'))
      .reduce((sum, line) => sum + Math.max(1, Math.round(line.offsetHeight / (parseFloat(getComputedStyle(line).lineHeight) || 1))), 0);
  }

  /** Высота панели по строкам: сама панель во время анимации ещё не доросла. */
  private linesHeight(): number {
    const box = this.box;
    if (!box) return 0;
    const lines = this.liveLines().filter((line) => !line.classList.contains('is-cut'));
    if (lines.length === 0) return 0;
    const style = getComputedStyle(box);
    const gap = parseFloat(style.rowGap || '0') || 0;
    return (
      lines.reduce((sum, line) => sum + line.offsetHeight, 0) +
      gap * (lines.length - 1) +
      parseFloat(style.paddingTop) +
      parseFloat(style.paddingBottom)
    );
  }

  /**
   * Уместить панель в плеер и в заданное число рядов. «3 строки» — это три ряда на экране,
   * а не три фразы: крупным шрифтом три фразы занимали пять-шесть рядов. Сначала
   * уходят самые старые строки, потом следующая; текущая остаётся всегда — если велика
   * и она одна, уменьшается шрифт. Заодно ширина панели садится по самой длинной строке:
   * после равномерного переноса по бокам оставались бы пустые поля.
   */
  private fit(height: number, width: number, wanted: number): void {
    const box = this.box;
    const root = this.root;
    if (!box || !root || height <= 0) return;
    const key = `${this.shown}|${height}|${width}|${wanted.toFixed(1)}|${this.liveLines().length}|${this.count}`;
    if (key === this.fitted) return;
    this.fitted = key;
    root.style.fontSize = `${Math.round(wanted)}px`;

    const lines = this.liveLines();
    box.style.width = '';
    for (const line of lines) line.classList.remove('is-cut');
    // Снизу — полоса управления плеера: она появляется и пропадает, а строки прыгать не должны.
    const room = height - TOP_ROOM - (this.prefs.place ? 0 : Math.max(56, height * 0.1));
    const age = (line: HTMLElement): number => Number(line.dataset['age'] ?? 0);
    const current = lines.find((line) => age(line) === 0) ?? lines[lines.length - 1];
    const spare = [...lines.filter((line) => age(line) > 0), ...lines.filter((line) => age(line) < 0)].filter((line) => line !== current);
    for (const line of spare) {
      if (this.rows() <= this.count && this.linesHeight() <= Math.min(room, height * CONTEXT_SHARE)) break;
      line.classList.add('is-cut');
    }
    let size = wanted;
    while (size > MIN_FONT && this.linesHeight() > room) {
      size = Math.max(MIN_FONT, size * 0.92);
      root.style.fontSize = `${Math.round(size)}px`;
    }

    const hidden = lines.filter((line) => line.classList.contains('is-cut')).length;
    if (hidden > 0 || size !== wanted) logEvent('подгонка под плеер', { hidden, font: Math.round(size), wanted: Math.round(wanted) });

    const range = document.createRange();
    let longest = 0;
    for (const line of lines) {
      if (line.classList.contains('is-cut')) continue;
      range.selectNodeContents(line);
      longest = Math.max(longest, range.getBoundingClientRect().width);
    }
    const style = getComputedStyle(box);
    if (longest > 0) box.style.width = `${Math.ceil(longest + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)) + 3}px`;
  }
}
