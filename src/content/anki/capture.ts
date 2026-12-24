export interface FrameCapture {
  /** data:image/jpeg;base64,… */
  dataUrl: string;
  width: number;
  height: number;
}

export type CaptureResult = { ok: true; frame: FrameCapture } | { ok: false; reason: string };

/** Самое крупное видео с готовым кадром — на странице их бывает несколько (реклама, превью). */
export function findVideo(): HTMLVideoElement | null {
  const videos = Array.from(document.querySelectorAll('video'));
  let best: HTMLVideoElement | null = null;
  let bestArea = 0;

  for (const video of videos) {
    if (video.readyState < 2 || video.videoWidth === 0) continue;
    const rect = video.getBoundingClientRect();
    const area = Math.max(rect.width * rect.height, video.videoWidth * video.videoHeight * 0.0001);
    if (area > bestArea) {
      bestArea = area;
      best = video;
    }
  }
  return best;
}

/**
 * Снимает текущий кадр прямо с элемента <video> через canvas.
 *
 * Важное отличие от chrome.tabs.captureVisibleTab: рисуется сам видеопоток, а не то,
 * что видно на экране. Поэтому в кадр не попадают ни субтитры-оверлеи, ни всплывающие
 * окна Yomitan, asbplayer и этого расширения — только картинка ролика.
 *
 * На DRM-видео (Netflix, Prime) canvas «пачкается» и экспорт запрещён — честно сообщаем.
 */
export function captureVideoFrame(maxWidth = 1440): CaptureResult {
  const video = findVideo();
  if (!video) return { ok: false, reason: 'На странице не нашлось готового видео.' };

  const scale = Math.min(1, maxWidth / video.videoWidth);
  const width = Math.max(1, Math.round(video.videoWidth * scale));
  const height = Math.max(1, Math.round(video.videoHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const context = canvas.getContext('2d');
  if (!context) return { ok: false, reason: 'Не удалось подготовить canvas.' };

  try {
    context.drawImage(video, 0, 0, width, height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
    if (dataUrl.length < 2000) return { ok: false, reason: 'Кадр получился пустым.' };
    return { ok: true, frame: { dataUrl, width, height } };
  } catch {
    return { ok: false, reason: 'Кадр защищён от копирования (DRM) — скриншот недоступен.' };
  }
}
