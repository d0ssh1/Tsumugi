import { RecordingCancelled, recordSentence, type RecordedAudio } from './anki/audio-capture';
import type { CueTiming } from './captions/caption-history';
import { partTiming } from './captions/caption-track';
import { captureVideoFrame, type CaptureResult } from './anki/capture';

/**
 * Видео страницы для панели Anki: кадр и запись фразы.
 *
 * Окно поверх сайта делает это само. Боковая панель — отдельная страница расширения,
 * видео ей не достать: она просит content script той вкладки и того фрейма, где
 * выделяли текст (см. обработчик PAGE_MESSAGE в content-script.ts).
 */
export type AudioPart = [from: number, to: number];

export interface PageBridge {
  /** Есть ли у фразы границы в видео — без них записывать нечего. */
  readonly hasTiming: boolean;
  /** Можно ли записать не всю фразу, а её часть. */
  readonly canCut: boolean;
  captureFrame(): Promise<CaptureResult>;
  /**
   * Бросает RecordingCancelled, если запись прервали через signal. part — какую часть
   * контекста записать, в знаках без пробелов; без неё — фразу целиком.
   */
  record(signal: AbortSignal, part?: AudioPart): Promise<RecordedAudio>;
}

export const PAGE_MESSAGE = 'tsumugi:page';

export type PageRequest =
  | { type: typeof PAGE_MESSAGE; op: 'frame'; job: number }
  | { type: typeof PAGE_MESSAGE; op: 'record'; job: number; part?: AudioPart }
  | { type: typeof PAGE_MESSAGE; op: 'abort'; job: number };

export type PageResponse =
  | { ok: true; frame?: CaptureResult; audio?: RecordedAudio }
  | { ok: false; message: string; cancelled?: boolean };

const cut = (timing: CueTiming, part?: AudioPart): CueTiming => (part && partTiming(timing, ...part)) || timing;

export function localPage(timing: CueTiming | null): PageBridge {
  return {
    hasTiming: timing !== null,
    canCut: Boolean(timing?.marks),
    captureFrame: () => Promise.resolve(captureVideoFrame()),
    record: (signal, part) => {
      if (!timing) return Promise.reject(new Error('У фразы нет границ в видео.'));
      return recordSentence(cut(timing, part), signal);
    },
  };
}

/** Страница, с которой пришло выделение, — для боковой панели. */
export function remotePage(target: { tabId: number; frameId: number; job: number; hasTiming: boolean; canCut?: boolean } | null): PageBridge {
  const ask = (op: PageRequest['op'], part?: AudioPart): Promise<PageResponse> => {
    if (!target) return Promise.resolve({ ok: false, message: 'Страница с видео не найдена.' });
    return chrome.tabs
      .sendMessage<PageRequest, PageResponse>(target.tabId, { type: PAGE_MESSAGE, op, job: target.job, ...(part ? { part } : {}) } as PageRequest, { frameId: target.frameId })
      .then((response) => response ?? { ok: false, message: 'Страница не ответила — возможно, её перезагрузили.' })
      .catch(() => ({ ok: false, message: 'Страница не ответила — возможно, её закрыли или перезагрузили.' }));
  };
  return {
    hasTiming: Boolean(target?.hasTiming),
    canCut: Boolean(target?.canCut),
    captureFrame: async () => {
      const response = await ask('frame');
      if (response.ok && response.frame) return response.frame;
      return { ok: false, reason: response.ok ? 'На странице не нашлось готового видео.' : response.message };
    },
    record: async (signal, part) => {
      const onAbort = (): void => void ask('abort');
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        const response = await ask('record', part);
        if (response.ok && response.audio) return response.audio;
        if (!response.ok && response.cancelled) throw new RecordingCancelled();
        throw new Error(response.ok ? 'Не удалось записать фразу.' : response.message);
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
    },
  };
}

/**
 * Сторона страницы: запросы боковой панели к видео. Тайминги фраз остаются здесь —
 * в них есть функции, по сообщению их не передать; панель называет фразу номером.
 */
export class PageJobs {
  private readonly timings = new Map<number, CueTiming | null>();
  private readonly running = new Map<number, AbortController>();
  private next = 1;

  add(timing: CueTiming | null): number {
    const job = this.next++;
    this.timings.set(job, timing);
    // Хватит последних нескольких: старые разборы в панели уже сменились новыми.
    for (const old of this.timings.keys()) if (this.timings.size > 8) this.timings.delete(old);
    return job;
  }

  handle(request: PageRequest, respond: (response: PageResponse) => void): boolean {
    if (request.op === 'frame') {
      respond({ ok: true, frame: captureVideoFrame() });
      return false;
    }
    if (request.op === 'abort') {
      this.running.get(request.job)?.abort();
      respond({ ok: true });
      return false;
    }
    const timing = this.timings.get(request.job);
    if (!timing) {
      respond({ ok: false, message: 'У фразы нет границ в видео.' });
      return false;
    }
    this.running.get(request.job)?.abort();
    const abort = new AbortController();
    this.running.set(request.job, abort);
    recordSentence(cut(timing, request.part), abort.signal)
      .then((audio) => respond({ ok: true, audio }))
      .catch((error: unknown) =>
        respond(
          error instanceof RecordingCancelled
            ? { ok: false, message: '', cancelled: true }
            : { ok: false, message: error instanceof Error ? error.message : 'Не удалось записать фразу.' },
        ),
      )
      .finally(() => {
        if (this.running.get(request.job) === abort) this.running.delete(request.job);
      });
    return true;
  }
}
