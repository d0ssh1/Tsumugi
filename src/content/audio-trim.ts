/**
 * Обрезка записи фразы по паузам в речи.
 *
 * У вшитых субтитров на экране часто несколько предложений сразу, а таймингов у них
 * нет. Где внутри блока звучит нужное предложение, оценивается по доле текста —
 * грубо, с ошибкой до секунды. Поэтому пишется кусок с запасом, а граница потом
 * переносится в ближайшую к оценке паузу: резать посреди слова хуже, чем на полсекунды
 * раньше или позже.
 */

const FRAME_S = 0.02;
const OUT_RATE = 24000;

export interface Trimmed {
  dataUrl: string;
  seconds: number;
}

/** Громкость по кадрам 20 мс, сглаженная на ~100 мс. */
function envelope(samples: Float32Array, rate: number): number[] {
  const size = Math.max(1, Math.round(rate * FRAME_S));
  const raw: number[] = [];
  for (let from = 0; from < samples.length; from += size) {
    let sum = 0;
    const to = Math.min(samples.length, from + size);
    for (let index = from; index < to; index += 1) sum += samples[index]! * samples[index]!;
    raw.push(Math.sqrt(sum / Math.max(1, to - from)));
  }
  return raw.map((_, index) => {
    let sum = 0;
    let count = 0;
    for (let near = index - 2; near <= index + 2; near += 1) {
      if (near >= 0 && near < raw.length) {
        sum += raw[near]!;
        count += 1;
      }
    }
    return sum / count;
  });
}

function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
}

/**
 * Самая тихая точка рядом с оценкой: тишина важнее, но далёкая пауза проигрывает
 * близкой — иначе граница уезжала бы в паузу через предложение.
 */
function quietestNear(energy: number[], target: number, from: number, to: number, loud: number): number {
  let best = target;
  let bestScore = Number.POSITIVE_INFINITY;
  const span = Math.max(1, to - from);
  for (let index = Math.max(0, from); index <= Math.min(energy.length - 1, to); index += 1) {
    const score = energy[index]! / loud + (0.6 * Math.abs(index - target)) / span;
    if (score < bestScore) {
      bestScore = score;
      best = index;
    }
  }
  return best;
}

interface Pause {
  from: number;
  to: number;
}

/**
 * Пауза рядом с оценкой. Между словами тоже бывают провалы громкости, но короткие —
 * в десятую долю секунды; между предложениями пауза длиннее. Поэтому выбираем по длине
 * паузы, а близость к оценке — вторым множителем: иначе граница цеплялась за зазор
 * между словами и резала предложение.
 */
function pauseNear(energy: number[], silent: number, target: number, from: number, to: number): Pause | null {
  const lo = Math.max(0, from);
  const hi = Math.min(energy.length - 1, to);
  const reach = Math.max(1, (hi - lo) / 2);
  let best: Pause | null = null;
  let bestScore = 0;
  let start = -1;
  for (let index = lo; index <= hi + 1; index += 1) {
    const quiet = index <= hi && energy[index]! < silent;
    if (quiet && start < 0) start = index;
    if (!quiet && start >= 0) {
      const pause = { from: start, to: index - 1 };
      const length = pause.to - pause.from + 1;
      const center = (pause.from + pause.to) / 2;
      const score = length / (1 + Math.abs(center - target) / reach);
      if (length * FRAME_S >= 0.15 && score > bestScore) {
        best = pause;
        bestScore = score;
      }
      start = -1;
    }
  }
  return best;
}

function toWav(samples: Float32Array): ArrayBuffer {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const text = (offset: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(offset + index, value.charCodeAt(index));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, OUT_RATE, true);
  view.setUint32(28, OUT_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1) {
    const value = Math.max(-1, Math.min(1, samples[index]!));
    view.setInt16(44 + index * 2, value < 0 ? value * 0x8000 : value * 0x7fff, true);
  }
  return buffer;
}

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** Запись в одном канале (среднее каналов); null — не декодировалась. */
export async function decodeMono(blob: Blob): Promise<{ samples: Float32Array; rate: number } | null> {
  let decoded: AudioBuffer;
  try {
    decoded = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(await blob.arrayBuffer());
  } catch {
    return null;
  }
  const samples = new Float32Array(decoded.length);
  for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
    const data = decoded.getChannelData(channel);
    for (let index = 0; index < data.length; index += 1) samples[index]! += data[index]! / decoded.numberOfChannels;
  }
  return { samples, rate: decoded.sampleRate };
}

/** Кусок записи отдельным файлом WAV: 24 кГц для речи хватает, файл вдвое меньше. */
export function cutWav(mono: Float32Array, rate: number, fromSeconds: number, toSeconds: number): Trimmed {
  const from = Math.max(0, Math.floor(fromSeconds * rate));
  const to = Math.min(mono.length, Math.floor(toSeconds * rate));
  const length = Math.max(0, Math.floor(((to - from) * OUT_RATE) / rate));
  const out = new Float32Array(length);
  for (let index = 0; index < length; index += 1) {
    const position = from + (index * rate) / OUT_RATE;
    const left = Math.floor(position);
    const fraction = position - left;
    out[index] = (mono[left] ?? 0) * (1 - fraction) + (mono[left + 1] ?? 0) * fraction;
  }
  // Короткое затухание по краям, чтобы обрез не щёлкал.
  const fade = Math.min(Math.floor(OUT_RATE * 0.02), Math.floor(length / 4));
  for (let index = 0; index < fade; index += 1) {
    out[index]! *= index / fade;
    out[length - 1 - index]! *= index / fade;
  }
  return { dataUrl: `data:audio/wav;base64,${toBase64(toWav(out))}`, seconds: length / OUT_RATE };
}

/**
 * Вырезать из записи речь между оценками начала и конца (секунды от начала записи).
 * spare — сколько оставить сверх оценки, если паузы рядом нет: лишнее срежут ручками на
 * дорожке, а съеденный слог уже не вернуть.
 * Возвращает null, если запись не декодировалась, — тогда остаётся исходная.
 */
export async function trimToSpeech(blob: Blob, headAt: number, tailAt: number, margin: number, spare = 0): Promise<Trimmed | null> {
  const decoded = await decodeMono(blob);
  if (!decoded) return null;
  const { samples: mono, rate } = decoded;

  const energy = envelope(mono, rate);
  if (energy.length < 10) return null;
  const quiet = percentile(energy, 0.15);
  const loud = Math.max(percentile(energy, 0.9), 1e-6);
  const silent = quiet + (loud - quiet) * 0.18;
  const frames = (seconds: number): number => Math.round(seconds / FRAME_S);

  // Начало — конец паузы, где речь вот-вот начнётся; конец — начало паузы, где речь
  // только кончилась. Явной паузы рядом нет — берём самую тихую точку у оценки.
  const headPause = pauseNear(energy, silent, frames(headAt), frames(headAt - margin), frames(headAt + margin));
  let head = headPause
    ? headPause.to
    : quietestNear(energy, frames(headAt), frames(headAt - margin), frames(headAt + margin), loud);
  head = Math.max(0, head - frames(headPause ? 0.12 : 0.12 + spare));

  const tailPause = pauseNear(energy, silent, frames(tailAt), frames(tailAt - margin), frames(tailAt + margin));
  let tail = tailPause
    ? tailPause.from
    : quietestNear(energy, frames(tailAt), frames(tailAt - margin), frames(tailAt + margin), loud);
  tail = Math.min(energy.length, tail + frames(tailPause ? 0.25 : 0.25 + spare));

  if (tail - head < frames(0.6)) return null; // что-то пошло не так — лучше целиком

  return cutWav(mono, rate, head * FRAME_S, tail * FRAME_S);
}
