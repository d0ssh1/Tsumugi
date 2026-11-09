import { buildFurigana } from '../shared/furigana';
import { collapseWhitespace, sentenceAround } from '../shared/japanese';
import { CARD_SYSTEM_PROMPT, buildCardPrompt, extractJson } from '../shared/prompt';
import type { CardFields, CardToken, ExplainRequest, GeneratedCard, Settings } from '../types';
import { fetchWordAudio } from './audio';
import { cardCacheKey, readCache, writeCache } from './cache';
import { ApiError, getProviderStream } from './providers';

/** Поля карточки вместе с пометкой, достались они из кэша или стоили запроса. */
export interface CardResult {
  fields: CardFields;
  cached: boolean;
  model: string;
}

const KANA_ONLY = /^[ぁ-ゟ゠-ヿー・\s]+$/;

function text(value: unknown): string {
  return typeof value === 'string' ? collapseWhitespace(value) : '';
}

/**
 * Длиннее этого предложение на карточке бессмысленно: учить по абзацу невозможно.
 * Контекст для разбора при этом может быть шире — это разные вещи.
 */
const MAX_CARD_SENTENCE = 300;

/** Части карточки, которые считаются локально — модели их спрашивать незачем. */
function mechanicalFields(
  request: ExplainRequest,
): Pick<CardFields, 'sentence' | 'sentencePlain' | 'surface' | 'url' | 'clozePrefix' | 'clozeSuffix'> {
  const surface = collapseWhitespace(request.selection);
  const whole = collapseWhitespace(request.context) || surface;

  // В заметку идёт ровно одно предложение, даже когда контекст взят шире. В режиме
  // «весь блок» сюда приходил абзац из пяти предложений: модели он помогает понять
  // фразу, а карточка с таким предложением для повторения непригодна.
  const found = whole.indexOf(surface);
  const plain =
    found >= 0 ? sentenceAround(whole, found, found + surface.length, MAX_CARD_SENTENCE) : whole;

  const at = plain.indexOf(surface);

  // Целевое слово выделяем прямо в предложении: шаблоны Kaishi и Yomitan красят <b>
  // своим акцентным цветом, поэтому на карточке сразу видно, о чём она.
  const sentence =
    at >= 0 && surface
      ? `${plain.slice(0, at)}<b>${surface}</b>${plain.slice(at + surface.length)}`
      : plain;

  return {
    sentence,
    sentencePlain: plain,
    surface,
    url: request.url,
    clozePrefix: at >= 0 ? plain.slice(0, at) : '',
    clozeSuffix: at >= 0 ? plain.slice(at + surface.length) : '',
  };
}

/**
 * Просит модель вернуть JSON и собирает из него поля карточки.
 * Используется тот же стриминговый канал, что и для разбора: ответ копится целиком,
 * парсится в конце. Это дешевле, чем поддерживать отдельный JSON-режим у четырёх провайдеров.
 */
export async function generateCard(
  request: ExplainRequest,
  settings: Settings,
  signal: AbortSignal,
): Promise<CardResult> {
  const config = settings.providers[settings.provider];
  const mechanical = mechanicalFields(request);

  // Модель получает то же одно предложение, что ляжет в заметку. Иначе на карточке
  // предложение и его перевод относились бы к разному тексту: в поле — одна фраза,
  // а переводила модель абзац. Заодно и кэш попадает чаще: окно блока может
  // отличаться, а предложение вокруг слова — одно и то же.
  const cardRequest: ExplainRequest = { ...request, context: mechanical.sentencePlain };

  // Кэшируется только ответ модели: механические поля, фуригана и озвучка считаются
  // заново при каждом обращении. Так в сессионном хранилище лежит короткий JSON, а не
  // base64 звука, и попадание в кэш не тащит за собой устаревшие вычисленные поля.
  const key = cardCacheKey(cardRequest, settings);
  const hit = request.noCache ? null : await readCache(key);
  let raw = hit?.text ?? '';

  if (!hit) {
    await getProviderStream(settings.provider)({
      // JSON с русскими значениями заметно длиннее разбора: на 800 токенах ответ обрывался
      // на середине и не парсился. Температуру снижаем — нужна предсказуемость, не фантазия.
      settings: {
        ...settings,
        temperature: Math.min(settings.temperature, 0.2),
        maxTokens: Math.max(settings.maxTokens, 1400),
      },
      config,
      systemPrompt: CARD_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildCardPrompt(cardRequest) }],
      signal,
      onDelta: (chunk) => {
        raw += chunk;
      },
    });
  }

  const parsed = extractJson(raw);
  if (!parsed) {
    throw new ApiError(
      'Модель вернула не JSON — поля карточки собрать не удалось.',
      'Попробуйте повторить или выбрать другую модель; поля можно заполнить руками.',
    );
  }

  // Пишем только разобравшийся ответ: кэшировать обрывок значило бы закрепить поломку.
  if (!hit) void writeCache({ key, text: raw, model: config.model, provider: settings.provider });

  const card = parsed as unknown as Partial<GeneratedCard>;
  // Слова ищем в том же предложении, что уходит в заметку: чипы для майнинга должны
  // совпадать с тем, что на карточке, а не с абзацем вокруг неё.
  const sentence = mechanical.sentencePlain;

  // Оставляем только те единицы, которые действительно есть в предложении:
  // модель иногда возвращает словарную форму вместо той, что стоит в тексте.
  const tokens: CardToken[] = (Array.isArray(card.tokens) ? card.tokens : [])
    .map((token) => ({ surface: text(token?.surface), meaning: text(token?.meaning) }))
    .filter((token) => token.surface && sentence.includes(token.surface))
    .slice(0, 24);

  const term = text(card.term) || mechanical.surface;
  const reading = text(card.reading);
  const surfaceReading = text(card.surfaceReading);

  // Озвучка ищется параллельно с разбором и не мешает ему: нет записи — просто нет звука.
  const audio = settings.anki.wordAudio ? await fetchWordAudio(term, reading) : null;

  const fields: CardFields = {
    ...mechanical,
    term,
    // Чтение, в котором проскочили кандзи или латиница, в фуригану пускать нельзя.
    reading: KANA_ONLY.test(reading) ? reading : '',
    surfaceReading: KANA_ONLY.test(surfaceReading) ? surfaceReading : '',
    furigana: KANA_ONLY.test(reading) ? buildFurigana(term, reading) : '',
    meaning: text(card.meaning),
    sentenceTranslation: text(card.sentenceTranslation),
    notes: text(card.notes),
    conjugation: text(card.conjugation),
    picture: '',
    wordAudio: '',
    wordAudioData: audio?.dataUrl ?? '',
    tokens,
  };

  return { fields, cached: hit !== null, model: hit?.model ?? config.model };
}
