import { trimToSpeech } from './audio-trim';
import { captionSnapshot, suspendHistory, type CueTiming } from '../captions/caption-history';
import { mainVideo } from '../stage';

/**
 * Запись аудио фразы прямо с видео — как в asbplayer.
 *
 * Видео перематывается к началу фразы, проигрывается, звук пишется с элемента
 * <video> через captureStream(), а затем видео возвращается туда, где стояло, и в
 * то же состояние: на паузе или в воспроизведении.
 *
 * Конец фразы узнаём по самим субтитрам: запись идёт, пока на экране та же реплика,
 * и останавливается, как только её сменила следующая. Так не нужен файл субтитров с
 * таймингами — хватает того, что расширение и так видит на странице.
 */

export interface RecordedAudio {
  dataUrl: string;
  seconds: number;
}

/** Небольшой запас до и после фразы: распознавание показывает реплику чуть позже звука. */
const LEAD_SECONDS = 0.35;
const TAIL_MS = 350;
/** Дольше фраза не бывает — страховка от зависшей записи. */
const MAX_MS = 20000;
/** Если реплика при проигрывании так и не появилась, ждать её дальше незачем. */
const APPEAR_TIMEOUT_MS = 8000;
const POLL_MS = 100;

const wait = (ms: number): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, ms));

export function seek(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      video.removeEventListener('seeked', done);
      resolve();
    };
    video.addEventListener('seeked', done);
    video.currentTime = Math.max(0, time);
    window.setTimeout(done, 1500);
  });
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Начало текущей реплики — по нему узнаём, что она на экране. */
function headOf(text: string): string {
  return text.replace(/\s+/g, '').slice(0, 8);
}

/** Запись отменили — окно закрыли раньше, чем она кончилась. */
export class RecordingCancelled extends Error {
  constructor() {
    super('Запись отменена.');
    this.name = 'RecordingCancelled';
  }
}

/**
 * @param signal отмена: панель закрыли — видео тут же возвращается туда, где стояло,
 *   и в то же состояние. Без неё запись доигрывала уже после закрытия окна, и видео
 *   само перематывалось и вставало на паузу.
 */
export async function recordSentence(timing: CueTiming, signal?: AbortSignal): Promise<RecordedAudio> {
  if (signal?.aborted) throw new RecordingCancelled();
  const video = mainVideo() ?? document.querySelector('video');
  if (!video) throw new Error('На странице нет видео.');

  let stream: MediaStream;
  try {
    stream = (video as HTMLVideoElement & { captureStream(): MediaStream }).captureStream();
  } catch {
    throw new Error('Видео защищено от записи — звук снять нельзя.');
  }
  const tracks = stream.getAudioTracks();
  if (tracks.length === 0) throw new Error('У видео нет звуковой дорожки, доступной для записи.');

  const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';
  const recorder = new MediaRecorder(new MediaStream(tracks), { mimeType: mime });
  const chunks: Blob[] = [];
  recorder.ondataavailable = (event) => {
    if (event.data.size > 0) chunks.push(event.data);
  };

  const returnTo = video.currentTime;
  const wasPaused = video.paused;
  const head = headOf(timing.text);
  suspendHistory(true);

  try {
    if (timing.locate) {
      video.pause();
      await timing.locate(signal);
    }
    if (signal?.aborted) throw new RecordingCancelled();
    const margin = timing.estimated ?? 0;
    const lead = Math.max(LEAD_SECONDS, margin);
    await seek(video, timing.start - lead);
    const fromTime = video.currentTime;
    recorder.start();
    const startedAt = Date.now();
    await video.play();
    // Сколько записалось тишины, пока видео трогалось с места.
    const silence = (Date.now() - startedAt) / 1000;

    let appeared = false;
    for (;;) {
      await wait(POLL_MS);
      if (signal?.aborted) throw new RecordingCancelled();
      const elapsed = Date.now() - startedAt;
      if (elapsed > (timing.maxSeconds ? timing.maxSeconds * 1000 : MAX_MS) || video.ended) break;
      // Конец известен точно (дорожка плеера) — экран не нужен: бегущие автосубтитры
      // меняют строку раньше, чем фраза договорена. Хвост тот же, что и у экранного пути.
      if (timing.end !== null) {
        if (video.currentTime >= timing.end + Math.max(TAIL_MS / 1000, margin)) break;
        continue;
      }

      const showing = timing.showing ? timing.showing() : headOf(captionSnapshot()).startsWith(head);
      if (showing) appeared = true;
      else if (appeared) {
        await wait(TAIL_MS);
        break;
      }
      if (!appeared && elapsed > APPEAR_TIMEOUT_MS) break;
    }

    const stopped = new Promise<void>((resolve) => {
      recorder.onstop = () => resolve();
    });
    recorder.stop();
    await stopped;
    const seconds = (Date.now() - startedAt) / 1000;

    const blob = new Blob(chunks, { type: 'audio/webm' });
    if (blob.size < 2000) throw new Error('Запись получилась пустой — возможно, звук видео выключен.');
    if (margin > 0 && timing.end !== null) {
      // Секунды записи, где по оценке начинается и кончается предложение.
      const headAt = silence + (timing.start - fromTime);
      const tailAt = silence + (timing.end - fromTime);
      const trimmed = await trimToSpeech(blob, headAt, tailAt, margin, timing.spare);
      if (trimmed) return trimmed;
    }
    return { dataUrl: await toDataUrl(blob), seconds };
  } finally {
    if (recorder.state !== 'inactive') recorder.stop();
    for (const track of tracks) track.stop();
    // Видео возвращается в то же место и состояние, в каком его застала запись:
    // стояло — на паузу, играло — снова играет (поиск начала ставит его на паузу).
    if (wasPaused) video.pause();
    await seek(video, returnTo);
    if (!wasPaused && video.paused) await video.play().catch(() => undefined);
    suspendHistory(false);
  }
}
