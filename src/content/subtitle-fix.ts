import { extensionAlive } from '../shared/messages';
import {
  SUBS_MESSAGE,
  SUBS_PORT,
  type SubsChunk,
  type SubsCommand,
  type SubsMeta,
  type SubsPhrase,
  type SubsServerMessage,
  type SubsStatus,
} from '../shared/subtitle-fix';
import { currentVideoId, onTrack, originalTrack, setFixedCues, type TrackCue } from './caption-track';

/**
 * Исправленные субтитры YouTube: заказ у фона, сборка, хранение и переключение.
 *
 * Дорожка режется на куски по 10 минут — один запрос к модели на кусок. Начинаем с
 * куска, который сейчас смотрят, — исправленный текст появляется там, где он нужен,
 * через полминуты-минуту, а не после всего видео. Готовые куски сразу сохраняются:
 * повторно на то же видео квота не тратится, а прерванная работа продолжается с места.
 *
 * Исходная дорожка не меняется — исправление лежит рядом, и вернуть старые субтитры
 * можно в любой момент одной кнопкой.
 */

const STORE_KEY = 'subsFix';
/** Сколько видео помнить: каждое — десятки килобайт текста. */
const KEEP_VIDEOS = 40;
const CHUNK_SECONDS = 600;

interface Saved {
  at: number;
  /** Подпись исходной дорожки: исправление годится только для той же дорожки. */
  sig: string;
  active: boolean;
  total: number;
  chunks: Record<string, TrackCue[]>;
}

type Store = Record<string, Saved>;

let job: {
  videoId: string;
  port: chrome.runtime.Port;
  done: number;
  total: number;
} | null = null;
let lastError: { videoId: string; message: string } | null = null;
let failed = 0;
let current: { videoId: string; saved: Saved } | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Включены ли сейчас исправленные субтитры — панели строк нужно знать, чтобы показаться. */
export function fixActive(): boolean {
  return current !== null && current.saved.active && current.videoId === currentVideoId() && originalTrack() !== null;
}

export function onFixChange(listener: () => void): void {
  listeners.add(listener);
}

function signature(cues: TrackCue[]): string {
  const last = cues[cues.length - 1];
  return `${cues.length}|${last ? last.start.toFixed(2) : 0}`;
}

async function readStore(): Promise<Store> {
  try {
    return ((await chrome.storage.local.get(STORE_KEY))[STORE_KEY] as Store | undefined) ?? {};
  } catch {
    return {};
  }
}

async function writeSaved(videoId: string, saved: Saved): Promise<void> {
  const store = await readStore();
  store[videoId] = saved;
  const ids = Object.keys(store).sort((a, b) => (store[b]?.at ?? 0) - (store[a]?.at ?? 0));
  for (const id of ids.slice(KEEP_VIDEOS)) delete store[id];
  await chrome.storage.local.set({ [STORE_KEY]: store }).catch(() => undefined);
}

/** Куски дорожки по 10 минут: границы всегда одинаковые, чтобы сохранённое совпадало. */
function chunksOf(cues: TrackCue[]): Array<{ index: number; first: number; last: number }> {
  const result: Array<{ index: number; first: number; last: number }> = [];
  for (const [position, cue] of cues.entries()) {
    const index = Math.floor(cue.start / CHUNK_SECONDS);
    const tail = result[result.length - 1];
    if (tail && tail.index === index) tail.last = position;
    else result.push({ index, first: position, last: position });
  }
  return result;
}

const flat = (text: string): string => text.replace(/\s+/g, '');
const segmenter = new Intl.Segmenter('ja', { granularity: 'word' });

/**
 * Время слов исправленной фразы — для караоке.
 *
 * Модель отдаёт только текст, но у исходных строк автосубтитров есть время каждого
 * слова. Исправленный текст говорит то же самое за то же время, поэтому позиция в нём
 * переносится на исходную шкалу пропорционально длине: слово, стоящее на 40% фразы,
 * звучит там же, где 40% исходного текста. У обычных субтитров без слов шкала — просто
 * от начала строки до конца.
 */
export function synthWords(text: string, lines: TrackCue[]): TrackCue['words'] {
  const points: Array<{ at: number; time: number }> = [];
  let length = 0;
  for (const line of lines) {
    const units = line.words ?? [{ text: line.text, start: line.start }];
    for (const unit of units) {
      points.push({ at: length, time: unit.start });
      length += flat(unit.text).length;
    }
    if (!line.words) points.push({ at: length, time: line.end });
  }
  const last = lines[lines.length - 1];
  if (!last || length === 0) return undefined;
  points.push({ at: length, time: last.end });

  const timeAt = (position: number): number => {
    let index = 0;
    while (index + 1 < points.length && (points[index + 1]?.at ?? Infinity) <= position) index += 1;
    const a = points[index]!;
    const b = points.slice(index + 1).find((point) => point.at > a.at);
    if (!b) return a.time;
    return a.time + ((position - a.at) / (b.at - a.at)) * (b.time - a.time);
  };

  // Знаки препинания и пробелы прилипают к предыдущему слову: отдельно им звучать нечему.
  const words: Array<{ text: string; start: number }> = [];
  const total = flat(text).length;
  let seen = 0;
  for (const part of segmenter.segment(text)) {
    const tail = words[words.length - 1];
    if (!part.isWordLike && tail) {
      tail.text += part.segment;
    } else {
      const start = timeAt((seen / Math.max(1, total)) * length);
      words.push({ text: part.segment, start: Math.max(start, tail?.start ?? start) });
    }
    seen += flat(part.segment).length;
  }
  return words.length >= 2 ? words : undefined;
}

/** Исправленные реплики куска: фразы модели получают время своих строк. */
function cuesFromPhrases(lines: TrackCue[], phrases: SubsPhrase[]): TrackCue[] {
  const result: TrackCue[] = [];
  let next = 0;
  for (const phrase of phrases) {
    // Строки, которые модель пропустила, остаются как были: лучше старый текст, чем пустота.
    for (; next < phrase.from; next += 1) {
      const line = lines[next];
      if (line) result.push({ ...line });
    }
    const first = lines[phrase.from];
    const last = lines[phrase.to];
    if (first && last) {
      const cue: TrackCue = { start: first.start, end: Math.max(last.end, first.start + 0.4), text: phrase.text };
      const words = synthWords(phrase.text, lines.slice(phrase.from, phrase.to + 1));
      if (words) cue.words = words;
      result.push(cue);
    }
    next = phrase.to + 1;
  }
  for (; next < lines.length; next += 1) {
    const line = lines[next];
    if (line) result.push({ ...line });
  }
  // Реплика не тянется дальше начала следующей: иначе на экране висели бы две сразу.
  for (const [index, cue] of result.entries()) {
    const following = result[index + 1];
    if (following && cue.end > following.start) cue.end = Math.max(cue.start + 0.2, following.start);
  }
  return result;
}

/** Полная дорожка: исправленные куски вместо исходных, остальное — как было. */
function assemble(cues: TrackCue[], saved: Saved): TrackCue[] {
  const result: TrackCue[] = [];
  for (const chunk of chunksOf(cues)) {
    const lines = cues.slice(chunk.first, chunk.last + 1);
    const fixed = saved.chunks[String(chunk.index)];
    if (!fixed) {
      result.push(...lines);
      continue;
    }
    // Исправления, сохранённые до караоке, получают время слов по исходным строкам.
    for (const cue of fixed) {
      if (!cue.words) {
        const words = synthWords(cue.text, lines.filter((line) => line.start >= cue.start - 0.01 && line.start < cue.end - 0.01));
        if (words) cue.words = words;
      }
      result.push(cue);
    }
  }
  return result;
}

function apply(): void {
  const track = originalTrack();
  if (track && current && current.videoId === track.videoId && current.saved.active) {
    setFixedCues(track.videoId, assemble(track.cues, current.saved));
  } else if (track) {
    setFixedCues(track.videoId, null);
  }
  notify();
}

/** Плеер загрузил дорожку — если это видео уже исправляли, подставляем сохранённое. */
async function restore(): Promise<void> {
  const track = originalTrack();
  if (!track) return;
  if (current?.videoId === track.videoId) {
    apply();
    return;
  }
  const saved = (await readStore())[track.videoId];
  current = saved && saved.sig === signature(track.cues) ? { videoId: track.videoId, saved } : null;
  apply();
}

function meta(videoId: string): SubsMeta {
  const title =
    document.querySelector('ytd-watch-metadata h1, h1.ytd-watch-metadata, #title h1')?.textContent?.trim() ||
    document.title.replace(/\s*-\s*YouTube\s*$/, '');
  const channel = document.querySelector('ytd-watch-metadata ytd-channel-name a, #owner #channel-name a')?.textContent?.trim() ?? '';
  const description = (
    document.querySelector('ytd-watch-metadata #description-inline-expander, #description')?.textContent ??
    document.querySelector<HTMLMetaElement>('meta[name="description"]')?.content ??
    ''
  )
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 600);
  return { videoId, title, channel, description };
}

function isJapanese(lang: string): boolean {
  return /^ja\b/i.test(lang) || lang === '';
}

function start(): void {
  const track = originalTrack();
  if (!track || job || !isJapanese(track.lang)) return;
  const videoId = track.videoId;
  const sig = signature(track.cues);
  const saved: Saved =
    current?.videoId === videoId && current.saved.sig === sig
      ? current.saved
      : { at: Date.now(), sig, active: true, total: 0, chunks: {} };
  const all = chunksOf(track.cues);
  saved.total = all.length;
  saved.active = true;
  current = { videoId, saved };

  // С того места, которое смотрят, дальше — потом начало видео.
  const time = document.querySelector('video')?.currentTime ?? 0;
  const here = Math.floor(time / CHUNK_SECONDS);
  const todo = all
    .filter((chunk) => !saved.chunks[String(chunk.index)])
    .sort((a, b) => {
      const rank = (index: number): number => (index >= here ? index - here : 1000 + index);
      return rank(a.index) - rank(b.index);
    });
  lastError = null;
  failed = 0;
  if (todo.length === 0) {
    apply();
    return;
  }

  const duration = document.querySelector('video')?.duration ?? Infinity;
  const chunks: SubsChunk[] = todo.map((chunk) => {
    const lines = track.cues.slice(chunk.first, chunk.last + 1);
    const first = lines[0];
    const last = lines[lines.length - 1];
    return {
      index: chunk.index,
      start: Math.max(0, (first?.start ?? 0) - 1),
      end: Math.min(Number.isFinite(duration) ? duration : Infinity, (last?.end ?? 0) + 1),
      lines: lines.map((line) => ({ start: line.start, end: line.end, text: line.text })),
    };
  });

  let port: chrome.runtime.Port;
  try {
    port = chrome.runtime.connect({ name: SUBS_PORT });
  } catch {
    lastError = { videoId, message: 'Расширение перезагружено — обновите страницу.' };
    notify();
    return;
  }
  job = { videoId, port, done: all.length - todo.length, total: all.length };
  toast('Исправляю субтитры…');

  port.onMessage.addListener((raw) => {
    const message = raw as SubsServerMessage;
    if (!job || job.port !== port) return;
    if (message.type === 'chunk') {
      const range = todo.find((item) => item.index === message.index);
      if (!range) return;
      saved.chunks[String(message.index)] = cuesFromPhrases(track.cues.slice(range.first, range.last + 1), message.phrases);
      saved.at = Date.now();
      job.done += 1;
      console.debug(
        `[Tsumugi] субтитры: кусок ${message.index + 1} исправлен (${message.model}, фраз ${message.phrases.length}${message.tokens ? `, токенов ${message.tokens}` : ''})`,
      );
      void writeSaved(videoId, saved);
      if (current?.videoId === videoId) apply();
      toast(job.done < job.total ? `Субтитры исправлены: ${job.done} из ${job.total}` : 'Субтитры исправлены');
    } else if (message.type === 'chunk-error') {
      failed += 1;
      console.debug(`[Tsumugi] субтитры: кусок ${message.index + 1} не исправлен — ${message.message}`);
    } else {
      if (message.type === 'error') {
        lastError = { videoId, message: message.hint ? `${message.message} ${message.hint}` : message.message };
        toast(message.message);
      } else if (failed > 0) {
        toast(`Исправлено не всё: ${failed} ${failed === 1 ? 'кусок' : 'куска'} не удалось`);
      }
      finish();
    }
    notify();
  });
  port.onDisconnect.addListener(() => {
    if (job?.port !== port) return;
    if (job.done < job.total && !lastError) lastError = { videoId, message: 'Связь с расширением прервалась.' };
    finish();
    notify();
  });
  port.postMessage({ type: 'fix', meta: meta(videoId), chunks });
  notify();
}

function finish(): void {
  const port = job?.port;
  job = null;
  try {
    port?.disconnect();
  } catch {
    /* порт уже закрыт */
  }
}

function stop(): void {
  if (!job) return;
  try {
    job.port.postMessage({ type: 'abort' });
  } catch {
    /* порт уже закрыт */
  }
  finish();
  notify();
}

function use(fixedOn: boolean): void {
  if (!current || current.videoId !== currentVideoId()) return;
  current.saved.active = fixedOn;
  void writeSaved(current.videoId, current.saved);
  apply();
  toast(fixedOn ? 'Исправленные субтитры' : 'Исходные субтитры');
}

function status(): SubsStatus {
  const base = { active: false, done: 0, total: 0, seconds: 0, failed };
  if (!currentVideoId()) return { state: 'no-video', ...base };
  const track = originalTrack();
  if (!track) return { state: 'no-track', ...base };
  const last = track.cues[track.cues.length - 1];
  const seconds = last?.end ?? 0;
  if (!isJapanese(track.lang)) return { state: 'not-japanese', ...base, seconds };
  const total = chunksOf(track.cues).length;
  const error = lastError?.videoId === track.videoId ? { error: lastError.message } : {};
  if (job && job.videoId === track.videoId) {
    return { state: 'working', ...base, active: fixActive(), done: job.done, total: job.total, seconds, ...error };
  }
  const saved = current?.videoId === track.videoId ? current.saved : null;
  const done = saved ? Object.keys(saved.chunks).length : 0;
  if (done > 0) return { state: 'fixed', ...base, active: fixActive(), done, total, seconds, ...error };
  return { state: 'idle', ...base, total, seconds, ...error };
}

/** Команда из окошка значка. Отвечает состоянием после неё. */
export function handleSubsCommand(command: SubsCommand, respond: (status: SubsStatus) => void): boolean {
  if (command.op === 'fix') start();
  else if (command.op === 'stop') stop();
  else if (command.op === 'use') use(command.fixed);
  respond(status());
  return false;
}

export function isSubsCommand(message: unknown): message is SubsCommand {
  return (message as { type?: unknown } | null)?.type === SUBS_MESSAGE;
}

/* ------------------------------- подсказка на плеере ------------------------------- */

const TOAST_ID = 'tsumugi-subs-toast';
let toastTimer = 0;

function toast(text: string): void {
  const host = document.querySelector<HTMLElement>('#movie_player, .html5-video-player');
  if (!host) return;
  let node = document.getElementById(TOAST_ID);
  if (!node) {
    node = document.createElement('div');
    node.id = TOAST_ID;
    node.style.cssText = [
      'position:absolute',
      'top:14px',
      'left:50%',
      'transform:translateX(-50%)',
      'z-index:60',
      'padding:6px 12px',
      'border-radius:8px',
      'background:rgba(12,14,20,.86)',
      'color:#f1f3f8',
      'font:500 13px/1.3 Roboto,"Noto Sans JP",sans-serif',
      'box-shadow:0 6px 20px rgba(0,0,0,.35)',
      'pointer-events:none',
      'transition:opacity .3s ease',
    ].join(';');
  }
  if (node.parentElement !== host) host.append(node);
  node.textContent = `紡 ${text}`;
  node.style.opacity = '1';
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    if (node) node.style.opacity = '0';
  }, job ? 6000 : 3500);
}

/* ------------------------------------ запуск ------------------------------------ */

export function initSubtitleFix(): void {
  if (!extensionAlive()) return;
  onTrack(() => void restore());
  void restore();
}
