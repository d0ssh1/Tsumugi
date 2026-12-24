import { logEvent, round } from '../../shared/debug';
import { extensionAlive } from '../../shared/messages';
import {
  SUBS_MESSAGE,
  SUBS_PORT,
  type SubsChunk,
  type SubsCommand,
  type SubsMeta,
  type SubsServerMessage,
  type SubsStatus,
} from '../../shared/subtitle-fix';
import { currentVideoId, onTrack, originalTrack, setFixedCues, type TrackCue } from './caption-track';
import { reflowCues } from './cue-layout';
import { reportPart } from '../debug-report';
import { alignPhrases, type RawPhrase } from './subs-align';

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
  /** Фразы модели по кускам — как пришли, с её временем. Точное время считается при сборке. */
  chunks: Record<string, RawPhrase[]>;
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

/** Длина видео: у плеера, а если он не знает — по концу дорожки. */
function duration(cues: TrackCue[]): number {
  const video = document.querySelector('video')?.duration;
  if (video && Number.isFinite(video)) return video;
  return cues[cues.length - 1]?.end ?? 0;
}

/**
 * Куски по 10 минут — по времени видео, а не по строкам дорожки: если автосубтитры
 * где-то пропали или сбились, речь там всё равно попадёт в свой кусок. Границы всегда
 * одинаковые, чтобы сохранённое совпадало.
 */
function windowsOf(seconds: number): Array<{ index: number; start: number; end: number }> {
  const result: Array<{ index: number; start: number; end: number }> = [];
  for (let index = 0; index * CHUNK_SECONDS < seconds; index += 1) {
    result.push({ index, start: index * CHUNK_SECONDS, end: Math.min(seconds, (index + 1) * CHUNK_SECONDS) });
  }
  return result;
}

/** Готовые реплики кусков: сопоставление не бесплатное, а собирается дорожка часто. */
const aligned = new Map<string, TrackCue[]>();

function alignedChunk(videoId: string, index: number, phrases: RawPhrase[], cues: TrackCue[]): TrackCue[] {
  const key = `${videoId}|${index}|${phrases.length}|${phrases[0]?.start ?? ''}`;
  const cached = aligned.get(key);
  if (cached) return cached;
  const start = index * CHUNK_SECONDS;
  const end = start + CHUNK_SECONDS;
  // Автосубтитры с запасом: фраза на границе куска может опираться на соседние строки.
  const near = cues.filter((cue) => cue.start >= start - 20 && cue.start < end + 20);
  const timed = alignPhrases(phrases, near, start).filter((cue) => cue.start >= start - 2 && cue.start < end + 2);
  const result = reflowCues(timed);
  aligned.set(key, result);
  return result;
}

/** Полная дорожка: исправленные куски вместо исходных, остальное — как было. */
function assemble(videoId: string, cues: TrackCue[], saved: Saved): TrackCue[] {
  const result: TrackCue[] = [];
  for (const window of windowsOf(Math.max(duration(cues), cues[cues.length - 1]?.end ?? 0))) {
    const phrases = saved.chunks[String(window.index)];
    const fixed = phrases && phrases.length > 0 ? alignedChunk(videoId, window.index, phrases, cues) : null;
    if (fixed) result.push(...fixed);
    else result.push(...cues.filter((cue) => cue.start >= window.start && cue.start < window.start + CHUNK_SECONDS));
  }
  // На стыке кусков фразы могли зайти друг на друга.
  result.sort((a, b) => a.start - b.start);
  for (const [index, cue] of result.entries()) {
    const next = result[index + 1];
    if (next && cue.end > next.start) cue.end = Math.max(cue.start + 0.2, next.start);
  }
  return result;
}

function apply(): void {
  const track = originalTrack();
  if (track && current && current.videoId === track.videoId && current.saved.active) {
    setFixedCues(track.videoId, assemble(track.videoId, track.cues, current.saved));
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
  const all = windowsOf(duration(track.cues));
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

  const chunks: SubsChunk[] = todo.map((window) => ({
    index: window.index,
    start: window.start,
    end: window.end,
    lines: track.cues
      .filter((cue) => cue.start >= window.start && cue.start < window.end)
      .map((cue) => ({ start: cue.start, end: cue.end, text: cue.text })),
  }));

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
  logEvent('исправление: начато', { chunks: todo.map((item) => item.index), total: all.length });

  port.onMessage.addListener((raw) => {
    const message = raw as SubsServerMessage;
    if (!job || job.port !== port) return;
    if (message.type === 'chunk') {
      if (!todo.some((item) => item.index === message.index)) return;
      saved.chunks[String(message.index)] = message.phrases;
      saved.at = Date.now();
      job.done += 1;
      console.debug(
        `[Tsumugi] субтитры: кусок ${message.index + 1} исправлен (${message.model}, фраз ${message.phrases.length}${message.tokens ? `, токенов ${message.tokens}` : ''})`,
      );
      logEvent('исправление: кусок готов', { chunk: message.index, model: message.model, phrases: message.phrases.length });
      void writeSaved(videoId, saved);
      if (current?.videoId === videoId) apply();
      toast(job.done < job.total ? `Субтитры исправлены: ${job.done} из ${job.total}` : 'Субтитры исправлены');
    } else if (message.type === 'chunk-error') {
      failed += 1;
      logEvent('исправление: кусок не удался', { chunk: message.index, message: message.message });
      console.debug(`[Tsumugi] субтитры: кусок ${message.index + 1} не исправлен — ${message.message}`);
    } else {
      if (message.type === 'error') {
        logEvent('исправление: ошибка', { message: message.message, hint: message.hint });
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
  logEvent(fixedOn ? 'включены исправленные' : 'включены исходные');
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
  const total = windowsOf(duration(track.cues)).length;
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
  else if (command.op === 'refix') {
    if (!job && current && current.videoId === currentVideoId()) current.saved.chunks = {};
    aligned.clear();
    start();
  }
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

/** Сырой ответ модели рядом с текущим местом: видно, ошиблась она или наша раскладка по времени. */
function rawAround(): unknown {
  if (!current || current.videoId !== currentVideoId()) return null;
  const time = document.querySelector('video')?.currentTime ?? 0;
  const index = Math.floor(time / CHUNK_SECONDS);
  // Время у модели бывает и от начала куска, и от начала видео — подойдёт любое из двух.
  const close = (value: number): boolean => Math.abs(value - time) < 70 || Math.abs(value + index * CHUNK_SECONDS - time) < 70;
  const phrases = current.saved.chunks[String(index)] ?? [];
  return {
    chunk: index,
    phrases: phrases.length,
    around: phrases.filter((phrase) => close(phrase.start)).map((phrase) => ({ ...phrase, start: round(phrase.start), end: round(phrase.end) })),
  };
}

export function initSubtitleFix(): void {
  if (!extensionAlive()) return;
  reportPart('fix', () => ({ status: status(), raw: rawAround() }));
  onTrack(() => void restore());
  void restore();
}
