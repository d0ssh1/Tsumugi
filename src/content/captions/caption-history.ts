import { collapseWhitespace } from '../../shared/japanese';

/**
 * История субтитров YouTube.
 *
 * На экране YouTube держит только текущую реплику, прошлые из страницы удаляются.
 * Чтобы модель понимала, о чём шла речь, расширение само копит показанный текст,
 * пока идёт видео, и отдаёт хвост предыдущей реплики как контекст.
 *
 * Автосубтитры при этом бывают сбойными, поэтому в историю попадает не всё подряд:
 * - реплика записывается, когда её сменила другая; дописывание по слову, как у
 *   автосубтитров, не считается сменой и не сбрасывает отсчёт времени;
 * - реплика должна продержаться на экране: вспышки на долю секунды не записываются;
 * - слишком длинный блок считается сбоем распознавания и отбрасывается целиком,
 *   а просто длинный записывается, только если стоял на экране заметно дольше;
 * - бегущие субтитры повторяют прошлую строку первой строкой новой реплики —
 *   совпадающее начало срезается, чтобы текст не задваивался;
 * - перемотка и смена видео обнуляют историю, иначе в контекст попал бы чужой эпизод.
 */

const IS_YOUTUBE = /(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname);
const CONTAINER = '.ytp-caption-window-container';

const POLL_MS = 300;
/** Столько реплика должна пробыть на экране, чтобы попасть в историю. */
const STABLE_MS = 400;
/** Обычная реплика — две строки, это 60–80 знаков. Длиннее — подозрительно. */
const LONG_CUE = 90;
/** Длинная реплика записывается, только если стояла на экране хотя бы столько. */
const LONG_STABLE_MS = 1500;
/** Длиннее этого — сбой: целый «пласт» текста на секунду. Не записываем вовсе. */
const GLITCH_CUE = 160;
/** Контекстом служат только реплики последних секунд видео. */
const WINDOW_SECONDS = 20;
const MAX_ENTRIES = 40;

interface Entry {
  text: string;
  /** Время видео, когда реплика появилась на экране. */
  start: number;
  /** Время видео, когда реплика попала в историю. */
  time: number;
}

/** Где в видео звучит фраза: начало и конец, если он уже известен. */
export interface CueTiming {
  start: number;
  /** null — реплика ещё на экране, конец станет известен при записи. */
  end: number | null;
  /** Текст реплики на экране: по нему запись понимает, что фраза закончилась. */
  text: string;
  /**
   * Уточнить начало перед записью. У вшитых субтитров начало заранее неизвестно:
   * его ищут перемоткой по кадрам (frame-ocr.ts), а это стоит времени — поэтому
   * только когда звук действительно пишут.
   */
  locate?: (signal?: AbortSignal) => Promise<void>;
  /**
   * Границы — только оценка (доля текста внутри блока вшитых субтитров). Пишем с
   * таким запасом, с, по краям и потом обрезаем по ближайшим паузам в речи.
   */
  estimated?: number;
  /** Сколько секунд оставить по краям, если паузы у оценённой границы не нашлось. */
  spare?: number;
  /** Потолок длины записи, с; по умолчанию 20 — длиннее обычная реплика не бывает. */
  maxSeconds?: number;
  /**
   * Какая часть текста когда звучит: по ним вырезается звук куска предложения. at — место
   * в тексте без пробелов; на стыке реплик их два: конец одной и начало следующей.
   */
  marks?: Array<{ at: number; time: number }>;
  /** Время взято внутри реплики: по словам автосубтитров или только по доле текста. */
  byWords?: boolean;
  /** Своя проверка «реплика ещё на экране» — для субтитров, которых нет в DOM. */
  showing?: () => boolean;
}

let entries: Entry[] = [];
let committed = '';
let candidate = '';
let candidateSince = 0;
/** Время видео, когда текущая реплика появилась. */
let candidateStart = -1;
/** На время записи аудио история не ведётся: перемотка назад стёрла бы её. */
let suspended = false;
let lastTime = -1;
let videoKey = '';

function reset(): void {
  entries = [];
  committed = '';
  candidate = '';
}

function currentVideoKey(): string {
  try {
    return new URL(location.href).searchParams.get('v') ?? location.pathname;
  } catch {
    return location.pathname;
  }
}

function snapshot(): string {
  const container = document.querySelector(CONTAINER);
  if (!container) return '';
  const lines = container.querySelectorAll('.caption-visual-line');
  const parts = lines.length > 0 ? Array.from(lines, (line) => line.textContent ?? '') : [container.textContent ?? ''];
  return collapseWhitespace(parts.join(' '));
}

/** Сколько знаков начала новой реплики уже есть в конце истории. */
function overlap(tail: string, next: string): number {
  for (let size = Math.min(tail.length, next.length); size > 0; size -= 1) {
    if (tail.endsWith(next.slice(0, size))) return size;
  }
  return 0;
}

function commit(text: string, start: number, time: number): void {
  const tail = entries.map((entry) => entry.text).join('').slice(-200);
  if (tail.includes(text)) {
    committed = text;
    return;
  }
  const fresh = text.slice(overlap(tail, text)).trim();
  committed = text;
  if (!fresh) return;
  entries.push({ text: fresh, start, time });
  if (entries.length > MAX_ENTRIES) entries = entries.slice(-MAX_ENTRIES);
}

function tick(): void {
  if (document.hidden || suspended) return;
  const video = document.querySelector('video');
  if (!video) return;

  const key = currentVideoKey();
  if (key !== videoKey) {
    videoKey = key;
    reset();
  }

  // Перемотка: всё накопленное относится к другому месту видео.
  const time = video.currentTime;
  if (lastTime >= 0 && (time < lastTime - 1.5 || time > lastTime + 15)) reset();
  lastTime = time;

  const text = snapshot();
  const now = Date.now();

  // Дописывание по слову — та же реплика: время показа считаем от её начала.
  if (text && candidate && text.startsWith(candidate)) {
    candidate = text;
    return;
  }

  // Реплику сменила другая или она исчезла — значит, она закончилась.
  if (candidate && candidate !== committed) {
    const held = now - candidateSince;
    const glitch = candidate.length > GLITCH_CUE;
    const tooShort = held < STABLE_MS || (candidate.length > LONG_CUE && held < LONG_STABLE_MS);
    if (!glitch && !tooShort) commit(candidate, candidateStart, time);
  }

  candidate = text;
  candidateSince = now;
  candidateStart = time;
}

if (IS_YOUTUBE) window.setInterval(tick, POLL_MS);

/** Выделение сделано в субтитрах: плеера YouTube или своей панели. */
export function isCaptionNode(node: Node): boolean {
  const element = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
  // Своя многострочная панель (caption-lines.ts) — те же субтитры; бывает на любом сайте.
  return Boolean(element?.closest(IS_YOUTUBE ? `${CONTAINER}, [data-tsumugi-captions]` : '[data-tsumugi-captions]'));
}

/**
 * Текст, показанный до текущей реплики, — за последние секунды видео.
 * Возвращается целиком; обрезает его до нужной длины вызывающий.
 */
export function captionTextBefore(current: string): string {
  const recent = entries.filter((entry) => entry.time >= lastTime - WINDOW_SECONDS && entry.time <= lastTime + 1);
  // Пробелы между строками субтитров случайны — сравниваем и отдаём без них.
  const flat = (value: string): string => value.replace(/\s+/g, '');
  const text = flat(recent.map((entry) => entry.text).join(''));

  // Начало текущей реплики уже лежит в конце истории: бегущие субтитры переносят
  // прошлую строку в новую. Срезаем ровно это перекрытие, чтобы не отдать его дважды.
  return text.slice(0, text.length - overlap(text, flat(current)));
}

/**
 * Тайминг фразы для записи аудио.
 *
 * Бегущие автосубтитры переносят прошлую строку в новую реплику: первая строка на
 * экране прозвучала раньше, чем появилась текущая реплика. Поэтому начало ищем по
 * перекрытию с историей — оно указывает, с какой записанной реплики начинается то,
 * что сейчас видно, — и берём время её появления.
 */
export function cueTiming(): CueTiming | null {
  const text = snapshot();
  if (!IS_YOUTUBE || !text || candidateStart < 0) return null;

  const flat = (value: string): string => value.replace(/\s+/g, '');
  const history = flat(entries.map((entry) => entry.text).join(''));
  let shared = overlap(history, flat(text));

  let start = candidateStart;
  for (let index = entries.length - 1; index >= 0 && shared > 0; index -= 1) {
    const entry = entries[index];
    if (!entry) break;
    start = entry.start;
    shared -= flat(entry.text).length;
  }

  return { start, end: null, text };
}

/** Текст субтитров на экране прямо сейчас. */
export function captionSnapshot(): string {
  return snapshot();
}

/** Остановить и возобновить историю на время записи: перемотка не должна её стереть. */
export function suspendHistory(on: boolean): void {
  suspended = on;
  if (on) return;
  const video = document.querySelector('video');
  if (video) lastTime = video.currentTime;
  // Реплика на экране уже была записана до перемотки — повторно её не пишем.
  candidate = snapshot();
  committed = candidate;
  candidateSince = Date.now();
}
