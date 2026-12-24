import { DEBUG_MESSAGE, eventLog, round, safeSettings, safeUrl, saveReport, sidePanelLog, type DebugReport, type DebugRequest } from '../shared/debug';
import { loadHistory } from '../shared/history';
import { loadSettings } from '../shared/settings';
import { mainVideo } from './stage';
import { currentCues, currentVideoId, originalTrack, type TrackCue } from './captions/caption-track';

/**
 * Снимок страницы для отчёта об ошибке (см. shared/debug.ts).
 *
 * Состояние снимаем в момент нажатия, а не сохранения: пока пишут пояснение, видео
 * играет дальше, и строки на экране были бы уже другими.
 */

/** Сколько секунд дорожки вокруг текущего места попадает в отчёт. */
const AROUND = 60;

type Part = () => unknown;
const parts = new Map<string, Part>();

/** Модуль добавляет в отчёт свою часть: сам он знает о своём состоянии больше. */
export function reportPart(name: string, part: Part): void {
  parts.set(name, part);
}

function near(cues: readonly TrackCue[], time: number): unknown[] {
  return cues
    .filter((cue) => cue.end >= time - AROUND && cue.start <= time + AROUND)
    .map((cue) => ({
      start: round(cue.start),
      end: round(cue.end),
      text: cue.text,
      ...(cue.words ? { words: cue.words.map((word) => `${round(word.start)} ${word.text}`) } : {}),
    }));
}

/** Состояние прямо сейчас — синхронно, чтобы ничего не успело поменяться. */
function snapshot(): DebugReport {
  const video = mainVideo() ?? document.querySelector('video');
  const time = video?.currentTime ?? 0;
  const track = originalTrack();
  const active = currentCues();
  const report: DebugReport = {
    comment: '',
    at: new Date().toISOString(),
    version: chrome.runtime.getManifest().version,
    browser: navigator.userAgent,
    page: {
      url: safeUrl(location.href),
      title: document.title,
      window: `${window.innerWidth}×${window.innerHeight}`,
      pixelRatio: window.devicePixelRatio,
      fullscreen: Boolean(document.fullscreenElement),
    },
    video: video
      ? {
          id: currentVideoId(),
          time: round(time),
          duration: Number.isFinite(video.duration) ? round(video.duration) : null,
          paused: video.paused,
          rate: video.playbackRate,
          size: `${video.clientWidth}×${video.clientHeight}`,
        }
      : null,
    track: track ? { lang: track.lang, kind: track.kind, cues: track.cues.length, around: near(track.cues, time) } : null,
    // Одинаковые дорожки второй раз не пишем: значит, исправление не включено.
    shownTrack: active && active !== track?.cues ? { cues: active.length, around: near(active, time) } : 'исходная',
  };
  for (const [name, part] of parts) {
    try {
      report[name] = part();
    } catch (error) {
      report[name] = `не удалось снять: ${String(error)}`;
    }
  }
  report['log'] = eventLog();
  return report;
}

/** Дособрать то, что лежит в хранилище: настройки и последние разборы этой страницы. */
async function complete(report: DebugReport): Promise<DebugReport> {
  const here = safeUrl(location.href);
  const [settings, history] = await Promise.all([loadSettings(), loadHistory()]);
  report['settings'] = safeSettings(settings);
  report['analyses'] = history
    .filter((entry) => safeUrl(entry.url) === here)
    .slice(0, 5)
    .map(({ at, model, selection, context, answer }) => ({ at: new Date(at).toISOString(), model, selection, context, answer }));
  return report;
}

export interface PendingReport {
  /** Сохранить с пояснением; возвращает имя файла. */
  save(comment: string): Promise<string>;
}

export function takeReport(): PendingReport {
  const report = snapshot();
  return {
    save: async (comment) => {
      await complete(report);
      report['sidePanelLog'] = await sidePanelLog();
      report['comment'] = comment.trim();
      return saveReport(report);
    },
  };
}

/** Запрос отчёта из окошка значка. */
export function handleDebugRequest(message: unknown, respond: (report: DebugReport | null) => void): boolean | null {
  const request = message as DebugRequest | null;
  if (request?.type !== DEBUG_MESSAGE) return null;
  if (request.op !== 'snapshot' || window !== window.top) return false;
  void complete(snapshot()).then(respond, () => respond(null));
  return true;
}
