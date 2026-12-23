/**
 * Главное видео страницы и место поверх него, где рисуется панель субтитров.
 *
 * На YouTube панель живёт внутри плеера. На других сайтах плеер у каждого свой, поэтому
 * поверх видео кладётся прозрачная подложка ровно по его размеру — она не ловит мышь и
 * не вмешивается в вёрстку сайта.
 */

export const IS_YOUTUBE = /(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname);

const STAGE_ATTR = 'data-tsumugi-stage';
/** Мельче — превью, реклама или фон, а не фильм. */
const MIN_WIDTH = 200;
const MIN_HEIGHT = 110;

function videoArea(video: HTMLVideoElement): number {
  const rect = video.getBoundingClientRect();
  return rect.width >= MIN_WIDTH && rect.height >= MIN_HEIGHT ? rect.width * rect.height : 0;
}

/** Видео, которое смотрят: на YouTube — в плеере, на других сайтах — самое крупное. */
export function mainVideo(): HTMLVideoElement | null {
  if (IS_YOUTUBE) return document.querySelector<HTMLVideoElement>('#movie_player video, .html5-video-player video') ?? document.querySelector('video');
  let best: HTMLVideoElement | null = null;
  let bestArea = 0;
  for (const video of Array.from(document.querySelectorAll('video'))) {
    const area = videoArea(video);
    if (area > bestArea) {
      bestArea = area;
      best = video;
    }
  }
  return best;
}

export function mainVideoArea(): number {
  const video = mainVideo();
  return video ? videoArea(video) : 0;
}

let stageOn = false;
let stage: HTMLDivElement | null = null;

/** Держать подложку поверх видео — пока показываются свои субтитры. */
export function setStage(on: boolean): void {
  if (IS_YOUTUBE || on === stageOn) return;
  stageOn = on;
  const action = on ? 'addEventListener' : 'removeEventListener';
  window[action]('scroll', align, { capture: true, passive: true } as AddEventListenerOptions);
  window[action]('resize', align);
  if (!on) {
    stage?.remove();
    stage = null;
  }
}

function px(value: number): string {
  return `${Math.round(value * 10) / 10}px`;
}

/** Подложка — точно по видео. Полный экран: только то, что внутри раскрытого элемента, и видно. */
function align(): void {
  if (!stageOn) return;
  const video = mainVideo();
  const full = document.fullscreenElement;
  // Раскрыли само видео — внутрь него ничего не положить, там работает запасная дорожка.
  if (!video || full === video) {
    stage?.remove();
    return;
  }
  const parent = full && full.contains(video) ? full : (document.body ?? document.documentElement);
  if (!stage) {
    stage = document.createElement('div');
    stage.setAttribute(STAGE_ATTR, '');
    stage.style.cssText = 'all: initial; position: fixed; display: block; pointer-events: none; z-index: 2147483000; overflow: visible;';
  }
  if (stage.parentElement !== parent) parent.append(stage);
  const rect = video.getBoundingClientRect();
  stage.style.width = px(rect.width);
  stage.style.height = px(rect.height);
  // position: fixed отсчитывается не от окна, если у предка есть transform: поправляем по факту.
  const left = parseFloat(stage.style.left) || 0;
  const top = parseFloat(stage.style.top) || 0;
  const own = stage.getBoundingClientRect();
  if (Math.abs(own.left - rect.left) > 0.5) stage.style.left = px(left + rect.left - own.left);
  if (Math.abs(own.top - rect.top) > 0.5) stage.style.top = px(top + rect.top - own.top);
}

/** Элемент, внутри которого рисуется панель. */
export function player(): HTMLElement | null {
  if (IS_YOUTUBE) return document.querySelector<HTMLElement>('#movie_player, .html5-video-player');
  if (!stageOn) return null;
  align();
  return stage?.isConnected ? stage : null;
}
