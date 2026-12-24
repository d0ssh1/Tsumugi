import { cutWav, decodeMono } from './audio-trim';
import type { RecordedAudio } from './audio-capture';

/**
 * Прослушивание и обрезка записи фразы — дорожка с волной и двумя ручками, как у
 * голосовых в Telegram.
 *
 * - ручки по краям тянутся мышью, касанием или стрелками; всё за ними гаснет;
 * - «таблетка» посередине куска играет только его и показывает его длину;
 * - щелчок по волне ставит воспроизведение в это место.
 *
 * Звук играет через Web Audio, а не <audio>: у записи MediaRecorder в файле нет длины,
 * стандартный плеер показывал её неверно и не умел точно перематывать.
 */

const MIN_SECONDS = 0.4;
/** Столбик с промежутком, px. */
const BAR_STEP = 4;
const KEY_STEP = 0.05;

const PLAY = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M3 1.6v8.8L10.2 6z"/></svg>';
const PAUSE = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 1.8h2.4v8.4H2.6zM7 1.8h2.4v8.4H7z"/></svg>';

type Side = 'start' | 'end';

export class AudioTrimmer {
  readonly element: HTMLDivElement;
  private readonly track: HTMLDivElement;
  private readonly bars: HTMLDivElement;
  private readonly pill: HTMLButtonElement;
  private readonly time: HTMLSpanElement;
  private readonly handles: Record<Side, HTMLDivElement>;
  private readonly resize: ResizeObserver;

  private samples: Float32Array | null = null;
  private rate = 1;
  private total: number;
  private from = 0;
  private to: number;

  private context: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private startedAt = 0;
  private playFrom = 0;
  /** Где стоит воспроизведение на паузе; null — с начала куска. */
  private cursor: number | null = null;
  private frame = 0;
  private disposed = false;

  constructor(
    private readonly audio: RecordedAudio,
    private readonly onChange: (seconds: number, trimmed: boolean) => void,
  ) {
    this.total = audio.seconds;
    this.to = audio.seconds;
    const root = document.createElement('div');
    root.className = 'jpm-trim is-loading';
    root.innerHTML = `
      <div class="jpm-trim-track">
        <div class="jpm-trim-bars"></div>
        <div class="jpm-trim-window"></div>
        <div class="jpm-trim-head"></div>
        <button type="button" class="jpm-trim-pill" aria-label="Прослушать"><span class="jpm-trim-icon">${PLAY}</span><span class="jpm-trim-time"></span></button>
        <div class="jpm-trim-handle" data-side="start" role="slider" tabindex="0" aria-label="Начало записи"><i></i><output></output></div>
        <div class="jpm-trim-handle" data-side="end" role="slider" tabindex="0" aria-label="Конец записи"><i></i><output></output></div>
      </div>`;
    this.element = root;
    this.track = root.querySelector('.jpm-trim-track')!;
    this.bars = root.querySelector('.jpm-trim-bars')!;
    this.pill = root.querySelector('.jpm-trim-pill')!;
    this.time = root.querySelector('.jpm-trim-time')!;
    this.handles = {
      start: root.querySelector('[data-side="start"]')!,
      end: root.querySelector('[data-side="end"]')!,
    };

    this.pill.addEventListener('click', () => this.toggle());
    // Пробел на кнопке — это её нажатие, а не пауза видео на странице.
    this.pill.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
    });
    this.track.addEventListener('pointerdown', this.onTrack);
    for (const side of ['start', 'end'] as const) {
      this.handles[side].addEventListener('pointerdown', (event) => this.grab(side, event));
      this.handles[side].addEventListener('keydown', (event) => this.onKey(side, event));
    }
    this.resize = new ResizeObserver(() => this.drawBars());
    this.resize.observe(this.track);
    this.sync();
    void this.load();
  }

  get trimmed(): boolean {
    return this.from > 0.01 || this.to < this.total - 0.01;
  }

  /** То, что уйдёт в карточку: выбранный кусок, а без обрезки — запись как есть. */
  result(): RecordedAudio {
    if (!this.samples || !this.trimmed) return this.audio;
    return cutWav(this.samples, this.rate, this.from, this.to);
  }

  /** Замолчать, не теряя места: блок скрыли или начали новую запись. */
  pause(): void {
    if (this.source) this.toggle();
  }

  /** Вернуть всю запись: ручки плавно разъезжаются по краям. */
  reset(): void {
    this.stop();
    this.cursor = null;
    this.glide(() => {
      this.from = 0;
      this.to = this.total;
    });
  }

  dispose(): void {
    this.disposed = true;
    this.stop();
    this.resize.disconnect();
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }

  /* ------------------------------- волна ------------------------------- */

  private async load(): Promise<void> {
    const blob = dataUrlToBlob(this.audio.dataUrl);
    const decoded = blob ? await decodeMono(blob) : null;
    if (this.disposed) return;
    if (!decoded || decoded.samples.length === 0) {
      this.element.classList.remove('is-loading');
      this.element.classList.add('is-broken');
      return;
    }
    this.samples = decoded.samples;
    this.rate = decoded.rate;
    this.total = decoded.samples.length / decoded.rate;
    this.from = 0;
    this.to = this.total;
    this.element.classList.remove('is-loading');
    this.drawBars();
    this.sync();
  }

  private drawBars(): void {
    if (!this.samples) return;
    const count = Math.max(12, Math.floor(this.bars.clientWidth / BAR_STEP));
    if (count === this.bars.childElementCount) return;
    const first = this.bars.childElementCount === 0;
    const heights = peaks(this.samples, count);
    this.bars.replaceChildren(
      ...heights.map((height, index) => {
        const bar = document.createElement('i');
        bar.style.setProperty('--h', height.toFixed(3));
        // Волна вырастает от краёв к середине — один раз, при появлении.
        if (first) bar.style.animationDelay = `${Math.round((1 - Math.abs((index / count) * 2 - 1)) * 220)}ms`;
        return bar;
      }),
    );
    // Класс снимаем: при перестановке узла в другое место анимация началась бы заново.
    this.bars.classList.toggle('is-new', first);
    if (first) window.setTimeout(() => this.bars.classList.remove('is-new'), 700);
    this.paint();
  }

  /** Столбики: за ручками — тусклые, уже прозвучавшие — яркие. */
  private paint(): void {
    const bars = this.bars.children;
    const at = this.position();
    for (let index = 0; index < bars.length; index += 1) {
      const time = ((index + 0.5) / bars.length) * this.total;
      const inside = time >= this.from && time <= this.to;
      bars[index]!.classList.toggle('is-out', !inside);
      bars[index]!.classList.toggle('is-played', inside && at !== null && time <= at);
    }
  }

  private sync(): void {
    const total = this.total || 1;
    this.track.style.setProperty('--from', String(this.from / total));
    this.track.style.setProperty('--to', String(this.to / total));
    for (const [side, value] of [['start', this.from], ['end', this.to]] as const) {
      const handle = this.handles[side];
      handle.setAttribute('aria-valuemin', '0');
      handle.setAttribute('aria-valuemax', total.toFixed(2));
      handle.setAttribute('aria-valuenow', value.toFixed(2));
      handle.querySelector('output')!.textContent = clock(value, true);
    }
    // В узком куске «таблетке» не место — она прижимается к его краю снаружи.
    this.track.classList.toggle('is-tight', (this.to - this.from) / total < 0.24);
    this.track.classList.toggle('is-left', (this.from + this.to) / 2 / total > 0.5);
    this.showTime();
    this.paint();
    this.onChange(this.to - this.from, this.trimmed);
  }

  /* ------------------------------- ручки ------------------------------- */

  private move(side: Side, value: number): void {
    if (side === 'start') this.from = Math.min(Math.max(0, value), Math.max(0, this.to - MIN_SECONDS));
    else this.to = Math.max(Math.min(this.total, value), Math.min(this.total, this.from + MIN_SECONDS));
    this.sync();
  }

  private grab(side: Side, event: PointerEvent): void {
    if (event.button !== 0 || !this.samples) return;
    event.preventDefault();
    event.stopPropagation();
    this.stop();
    this.cursor = null;
    this.sync();
    const handle = this.handles[side];
    handle.focus({ preventScroll: true });
    handle.setPointerCapture(event.pointerId);
    handle.classList.add('is-held');
    this.element.classList.add('is-dragging');
    // Ручку берут не ровно за середину — без поправки она прыгнула бы под курсор.
    const offset = this.timeAt(event.clientX) - (side === 'start' ? this.from : this.to);
    const drag = (next: PointerEvent): void => this.move(side, this.timeAt(next.clientX) - offset);
    const drop = (): void => {
      handle.removeEventListener('pointermove', drag);
      handle.removeEventListener('pointerup', drop);
      handle.removeEventListener('pointercancel', drop);
      handle.classList.remove('is-held');
      this.element.classList.remove('is-dragging');
    };
    handle.addEventListener('pointermove', drag);
    handle.addEventListener('pointerup', drop);
    handle.addEventListener('pointercancel', drop);
  }

  private onKey(side: Side, event: KeyboardEvent): void {
    const direction = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!direction && event.key !== ' ' && event.key !== 'Enter') return;
    event.preventDefault();
    event.stopPropagation();
    if (!direction) {
      this.toggle();
      return;
    }
    this.stop();
    this.cursor = null;
    this.move(side, (side === 'start' ? this.from : this.to) + direction * KEY_STEP * (event.shiftKey ? 10 : 1));
  }

  private timeAt(clientX: number): number {
    const rect = this.bars.getBoundingClientRect();
    return ((clientX - rect.left) / Math.max(1, rect.width)) * this.total;
  }

  private glide(change: () => void): void {
    this.element.classList.add('is-gliding');
    change();
    this.sync();
    window.setTimeout(() => this.element.classList.remove('is-gliding'), 340);
  }

  /* --------------------------- воспроизведение --------------------------- */

  private onTrack = (event: PointerEvent): void => {
    const target = event.target as Element | null;
    if (event.button !== 0 || !this.samples || target?.closest('.jpm-trim-pill, .jpm-trim-handle')) return;
    const time = this.timeAt(event.clientX);
    if (time < this.from || time > this.to) return;
    event.preventDefault();
    this.stop();
    this.play(time);
  };

  private toggle(): void {
    if (this.source) {
      this.cursor = this.position();
      this.stop();
      this.paint();
      return;
    }
    this.play(this.cursor ?? this.from);
  }

  private play(at: number): void {
    if (!this.samples) return;
    this.context ??= new AudioContext();
    const context = this.context;
    void context.resume();
    const buffer = context.createBuffer(1, this.samples.length, this.rate);
    buffer.copyToChannel(this.samples as Float32Array<ArrayBuffer>, 0);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.onended = () => {
      if (this.source !== source) return;
      this.source = null;
      this.cursor = null;
      this.settle();
    };
    source.start(0, at, Math.max(0.01, this.to - at));
    this.source = source;
    this.playFrom = at;
    this.startedAt = context.currentTime;
    this.cursor = at;
    this.pill.querySelector('.jpm-trim-icon')!.innerHTML = PAUSE;
    this.pill.setAttribute('aria-label', 'Пауза');
    this.element.classList.add('is-playing');
    this.follow();
  }

  private stop(): void {
    const source = this.source;
    this.source = null;
    try {
      source?.stop();
    } catch {
      /* уже остановлен */
    }
    this.settle();
  }

  private settle(): void {
    cancelAnimationFrame(this.frame);
    this.pill.querySelector('.jpm-trim-icon')!.innerHTML = PLAY;
    this.pill.setAttribute('aria-label', 'Прослушать');
    this.element.classList.remove('is-playing');
    this.showTime();
    this.paint();
  }

  /** Текущее место воспроизведения, секунды от начала записи. */
  private position(): number | null {
    if (!this.source || !this.context) return this.cursor;
    return Math.min(this.to, this.playFrom + this.context.currentTime - this.startedAt);
  }

  private follow = (): void => {
    if (!this.source) return;
    const at = this.position() ?? this.from;
    this.track.style.setProperty('--at', String(at / (this.total || 1)));
    this.showTime();
    this.paint();
    this.frame = requestAnimationFrame(this.follow);
  };

  /** На паузе — длина куска, при воспроизведении — сколько осталось. */
  private showTime(): void {
    const at = this.source ? this.position() : null;
    this.time.textContent = clock(at === null ? this.to - this.from : this.to - at);
  }
}

/** Высота столбиков 0..1: самый громкий участок фразы — полная высота. */
function peaks(samples: Float32Array, count: number): number[] {
  const size = samples.length / count;
  const loud: number[] = [];
  for (let index = 0; index < count; index += 1) {
    const from = Math.floor(index * size);
    const to = Math.min(samples.length, Math.floor((index + 1) * size));
    let sum = 0;
    for (let at = from; at < to; at += 1) sum += samples[at]! * samples[at]!;
    loud.push(Math.sqrt(sum / Math.max(1, to - from)));
  }
  const top = Math.max(...loud, 1e-4);
  // Корень поднимает тихие места: иначе вся волна, кроме пиков, лежала бы на дне.
  return loud.map((value) => Math.max(0.1, Math.sqrt(value / top)));
}

function clock(seconds: number, precise = false): string {
  const value = Math.max(0, seconds);
  const minutes = Math.floor(value / 60);
  const rest = value - minutes * 60;
  const text = precise || value < 60 ? rest.toFixed(1) : String(Math.floor(rest));
  return minutes > 0 ? `${minutes}:${text.padStart(precise ? 4 : 2, '0')}` : `${text} с`;
}

/** Без fetch: на страницах со строгой политикой запрос к data: запрещён. */
function dataUrlToBlob(dataUrl: string): Blob | null {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return null;
  try {
    const binary = atob(dataUrl.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new Blob([bytes], { type: /^data:([^;,]+)/.exec(dataUrl)?.[1] ?? 'audio/webm' });
  } catch {
    return null;
  }
}
