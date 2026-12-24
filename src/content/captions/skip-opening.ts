import { logEvent } from '../../shared/debug';
import { extensionAlive } from '../../shared/messages';
import { note } from './anime-subs';
import { IS_YOUTUBE, mainVideo } from '../stage';

/**
 * Пропуск опенинга: полторы минуты вперёд одним сочетанием.
 *
 * Сочетание из двух клавиш далеко друг от друга, удержание не повторяется, а сразу после
 * прыжка то же сочетание возвращает назад: случайное нажатие ничего не стоит.
 */

/** Опенинг почти всегда длится 89–90 секунд. */
const SKIP_S = 90;
/** Столько после прыжка то же сочетание возвращает обратно, мс. */
const UNDO_MS = 8000;

export const SKIP_MESSAGE = 'tsumugi:skip-opening';

let jump: { video: HTMLVideoElement; from: number; at: number } | null = null;

const clock = (time: number): string => `${Math.floor(time / 60)}:${String(Math.floor(time % 60)).padStart(2, '0')}`;

/** false — в этом фрейме видео нет. */
export function skipOpening(hotkey: string): boolean {
  const video = mainVideo();
  if (!video || !Number.isFinite(video.duration)) return false;
  if (IS_YOUTUBE && document.querySelector('.html5-video-player.ad-showing')) return true;

  if (jump && jump.video === video && performance.now() - jump.at < UNDO_MS) {
    video.currentTime = jump.from;
    note(`Вернулись на ${clock(jump.from)}.`);
    logEvent('опенинг', `назад на ${jump.from.toFixed(1)}`);
    jump = null;
    return true;
  }
  const from = video.currentTime;
  if (video.duration - from <= SKIP_S) {
    note('До конца меньше полутора минут, пропускать нечего.');
    return true;
  }
  jump = { video, from, at: performance.now() };
  video.currentTime = from + SKIP_S;
  note(`Пропущено полторы минуты. ${hotkey} ещё раз – вернуться.`);
  logEvent('опенинг', `${from.toFixed(1)} → ${(from + SKIP_S).toFixed(1)}`);
  return true;
}

/** Плеер во фрейме, а нажали на самой странице: просим фон передать остальным фреймам вкладки. */
export function askFrames(): void {
  if (!extensionAlive()) return;
  void chrome.runtime.sendMessage({ type: SKIP_MESSAGE }).catch(() => undefined);
}
