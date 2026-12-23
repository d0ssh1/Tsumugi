import { buildFurigana } from '../shared/furigana';
import { candidates } from '../shared/deinflect';
import { lookupPhrasePitch, lookupPitch, phrasePitchHtml, pitchHtml } from '../shared/pitch';
import { cardPiece, escapeHtml, sentenceFields } from '../shared/card-piece';
import { collapseWhitespace, sentenceAround } from '../shared/japanese';
import { CARD_SYSTEM_PROMPT, buildCardPrompt, extractJson, isCompleteJson } from '../shared/prompt';
import type { CardFields, CardToken, ExplainRequest, GeneratedCard, Settings } from '../types';
import { fetchWordAudio } from './audio';
import { cardCacheKey, readCache, writeCache } from './cache';
import { ApiError } from './providers';
import { streamWithFallback } from './providers/fallback';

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
  const sentenceOnly =
    found >= 0 ? sentenceAround(whole, found, found + surface.length, MAX_CARD_SENTENCE) : whole;
  // А из длинного предложения — только кусок вокруг слова: его и читать, и слушать.
  const chosen = collapseWhitespace(request.piece ?? '');
  const start = sentenceOnly.indexOf(surface);
  const plain =
    chosen.includes(surface) && whole.includes(chosen)
      ? chosen
      : start >= 0
        ? sentenceOnly.slice(...cardPiece(sentenceOnly, start, start + surface.length))
        : sentenceOnly;

  return { ...sentenceFields(plain, surface), surface, url: request.url };
}

/** Сколько знаков соседнего текста видит модель. */
const NEIGHBOUR_MAX = 100;

function neighbours(request: ExplainRequest, piece: string): Pick<ExplainRequest, 'before' | 'after'> {
  const whole = collapseWhitespace(request.context);
  const at = whole.indexOf(piece);
  if (at < 0) return {};
  const before = `${request.before ?? ''}${whole.slice(0, at)}`.slice(-NEIGHBOUR_MAX);
  const after = `${whole.slice(at + piece.length)}${request.after ?? ''}`.slice(0, NEIGHBOUR_MAX);
  return { before, after };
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
  // Остаток длинного предложения идёт рядом — для понимания, переводить его модель не будет.
  const cardRequest: ExplainRequest = { ...request, ...neighbours(request, mechanical.sentencePlain), context: mechanical.sentencePlain };

  // Кэшируется только ответ модели: механические поля, фуригана и озвучка считаются
  // заново при каждом обращении. Так в сессионном хранилище лежит короткий JSON, а не
  // base64 звука, и попадание в кэш не тащит за собой устаревшие вычисленные поля.
  const key = cardCacheKey(cardRequest, settings);
  const cachedEntry = request.noCache ? null : await readCache(key);
  // Оборванный ответ, попавший в кэш раньше, считаем промахом: иначе обрывок
  // перевода возвращался бы снова и снова.
  const hit = cachedEntry && isCompleteJson(cachedEntry.text) ? cachedEntry : null;
  let raw = hit?.text ?? '';

  // На 429 карточка уходит на запасную модель так же, как разбор: в компактном
  // режиме это единственный запрос, и падать на исчерпанной квоте ему нельзя.
  let usedModel = hit?.model ?? config.model;
  const ask = async (maxTokens: number): Promise<void> => {
    raw = '';
    usedModel = await streamWithFallback({
      provider: settings.provider,
      // Температуру снижаем — нужна предсказуемость, не фантазия.
      settings: { ...settings, temperature: Math.min(settings.temperature, 0.2), maxTokens },
      config,
      systemPrompt: CARD_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: buildCardPrompt(cardRequest) }],
      signal,
      onDelta: (chunk) => {
        raw += chunk;
      },
    });
  };
  if (!hit) {
    // JSON с русскими значениями заметно длиннее разбора: на 800 токенах ответ обрывался
    // на середине и не парсился.
    await ask(Math.max(settings.maxTokens, 1400));
    // Ответ оборвался (кончились токены — у Gemini их съедает и «мышление» — или модель
    // остановилась сама): один раз переспрашиваем с запасом. Иначе обрывок перевода
    // тихо ложился в карточку.
    if (!isCompleteJson(raw) && !signal.aborted) await ask(8192);
  }

  const parsed = extractJson(raw);
  if (!parsed) {
    throw new ApiError(
      'Модель вернула не JSON — поля карточки собрать не удалось.',
      'Попробуйте повторить или выбрать другую модель; поля можно заполнить руками.',
    );
  }

  // Пишем только целый ответ: кэшировать обрывок значило бы закрепить поломку.
  if (!hit && isCompleteJson(raw)) void writeCache({ key, text: raw, model: usedModel, provider: settings.provider });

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
  const [audio, pitch] = await Promise.all([
    settings.anki.wordAudio ? fetchWordAudio(term, reading) : Promise.resolve(null),
    // Интонация — только словарной формы и только при надёжном чтении каной.
    KANA_ONLY.test(reading) ? findPitch(term, reading, card.words).catch(() => '') : Promise.resolve(''),
  ]);

  // Звук и фуригана считаются по сырому слову, в поля уходит экранированное.
  const fields: CardFields = {
    ...mechanical,
    term: escapeHtml(term),
    // Чтение, в котором проскочили кандзи или латиница, в фуригану пускать нельзя.
    reading: KANA_ONLY.test(reading) ? reading : '',
    surfaceReading: KANA_ONLY.test(surfaceReading) ? surfaceReading : '',
    furigana: KANA_ONLY.test(reading) ? escapeHtml(buildFurigana(term, reading)) : '',
    meaning: escapeHtml(text(card.meaning)),
    sentenceTranslation: escapeHtml(text(card.sentenceTranslation)),
    notes: escapeHtml(text(card.notes)),
    conjugation: escapeHtml(text(card.conjugation)),
    picture: '',
    wordAudio: '',
    sentenceAudio: '',
    pitch,
    wordAudioData: audio?.dataUrl ?? '',
    tokens,
  };

  return { fields, cached: hit !== null, model: usedModel };
}

/**
 * Рисунок интонации для поля карточки. Сначала — всё слово целиком; не нашлось (фраза
 * 汗をかく или слово каной с несколькими кандзи-написаниями) — собираем по словам,
 * которые назвала модель.
 */
async function findPitch(term: string, reading: string, words: unknown): Promise<string> {
  const whole = await lookupPitch(candidates(term, reading));
  if (whole) return pitchHtml(whole.reading, whole.accents);
  const list = (Array.isArray(words) ? words : [])
    .map((word) => ({ term: text((word as { term?: unknown })?.term), reading: text((word as { reading?: unknown })?.reading) }))
    .filter((word) => word.term && KANA_ONLY.test(word.reading))
    .slice(0, 6);
  const phrase = await lookupPhrasePitch(reading, list, (word) => lookupPitch(candidates(word.term, word.reading)));
  return phrase ? phrasePitchHtml(phrase) : '';
}
