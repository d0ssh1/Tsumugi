/**
 * Общие типы расширения. Файл импортируется всеми тремя мирами
 * (service worker, content script, options page).
 */

export type ProviderId = 'openai' | 'anthropic' | 'gemini' | 'ollama';

export interface ProviderConfig {
  /** Ключ хранится в chrome.storage.local. Для Ollama не используется. */
  apiKey: string;
  model: string;
  /** Базовый URL API без завершающего слэша. */
  baseUrl: string;
  /** Куда переключиться, если основная модель упёрлась в лимит (429). Пусто — не переключаться. */
  fallbackModel: string;
}

export type ContextMode = 'sentence' | 'block';
/** Что разбирать: всё предложение по словам или только выделенный фрагмент целиком. */
export type AnalysisScope = 'sentence' | 'fragment';
/**
 * Вид окна: полный разбор или компактная карточка под быстрый майнинг.
 * В мини-режиме разбор не запрашивается вовсе — хватает одного запроса полей карточки.
 */
export type PanelMode = 'full' | 'mini';
export type ThemeMode = 'dark' | 'light';
export type JlptLevel = 'unknown' | 'N5' | 'N4' | 'N3' | 'N2' | 'N1';

export interface AnkiSettings {
  enabled: boolean;
  url: string;
  deck: string;
  model: string;
  tags: string;
  /** Не заполнять поля, в которых уже есть текст (актуально для «дополнить»). */
  keepFilledFields: boolean;
  /** Подставлять готовую озвучку слова из публичного словаря произношений. */
  wordAudio: boolean;
  /** Показывать в панели Anki запись аудио фразы с видео. По умолчанию выключено. */
  sentenceAudio: boolean;
}

/** Размер тултипа, если пользователь растянул его вручную. */
export interface PanelSize {
  width: number;
  height: number;
}

/** Сохранённый разбор для панели истории. */
export interface HistoryEntry {
  id: string;
  selection: string;
  context: string;
  answer: string;
  model: string;
  provider: ProviderId;
  pageTitle: string;
  url: string;
  at: number;
}

/** float — окно у выделения, dock — панель во всю высоту справа. */
export type PanelLayout = 'float' | 'dock';

/** Перемотка стрелками: как в плеере (5 секунд), по строкам с экрана или по предложениям. */
export type CaptionSeek = 'off' | 'row' | 'sentence';

export interface Settings {
  provider: ProviderId;
  providers: Record<ProviderId, ProviderConfig>;
  systemPrompt: string;
  temperature: number;
  maxTokens: number;
  /** Показывать тултип сразу после выделения мышью. */
  triggerOnSelection: boolean;
  /** Реагировать только на фрагменты, содержащие японские символы. */
  japaneseOnly: boolean;
  /** Прятать перевод предложения под спойлер до клика. */
  hideTranslation: boolean;
  /** Разрешить выделять и копировать субтитры YouTube. */
  youtubeCopyCaptions: boolean;
  /** Что отправлять как контекст: предложение вокруг выделения или весь блок. */
  contextMode: ContextMode;
  /** Резервный внутристраничный хоткей (работает и при нелатинской раскладке). */
  hotkey: string;
  /** Хоткей распознавания вшитых субтитров с кадра видео. */
  ocrHotkey: string;
  /** Пропустить опенинг: полторы минуты вперёд. */
  skipHotkey: string;
  /** Сколько строк субтитров YouTube держать на экране; 0 — как в самом плеере. */
  captionLines: number;
  /** То же для субтитров к аниме (Jimaku); 0 — одна текущая реплика, договорили — пропала. */
  animeLines: number;
  /** При трёх строках и больше текущая реплика стоит над следующей, а не в самом низу. */
  captionAhead: boolean;
  /** По чему ходят стрелки ← → на YouTube. */
  captionSeek: CaptionSeek;
  /** Отключить "мышление" у Gemini 2.5 Flash ради минимального TTFT. */
  disableGeminiThinking: boolean;
  theme: ThemeMode;
  /** Где открывается разбор: окном рядом с текстом или панелью у правого края. */
  layout: PanelLayout;
  fontSize: number;
  /** Уровень пользователя — подмешивается в системный промпт. */
  level: JlptLevel;
  /** Свободная заметка о себе: что уже знаешь, что даётся тяжело. */
  about: string;
  anki: AnkiSettings;
}

/** Поля будущей карточки: часть считается локально, часть приходит от модели. */
export interface CardFields {
  /** Словарная форма целевого слова. */
  term: string;
  /** Чтение словарной формы каной. */
  reading: string;
  /** Целевое слово с фуриганой в формате Anki: 終[お]わらせる. */
  furigana: string;
  /** Форма, как она стоит в предложении. */
  surface: string;
  /** Чтение той формы, что стоит в предложении, каной. */
  surfaceReading: string;
  meaning: string;
  /** Предложение с <b> вокруг целевого слова — то, что уходит в заметку. */
  sentence: string;
  /** То же предложение без разметки: по нему считаются позиции слов. */
  sentencePlain: string;
  sentenceTranslation: string;
  notes: string;
  conjugation: string;
  url: string;
  clozePrefix: string;
  clozeSuffix: string;
  /** HTML-ссылка на кадр видео, уже сохранённый в медиатеку Anki. */
  picture: string;
  /** Поле озвучки слова: тег [sound:…] проставляется при сохранении. */
  wordAudio: string;
  /** Поле аудио фразы: заполняется, только если фразу записали в панели Anki. */
  sentenceAudio: string;
  /** Интонация словарной формы рисунком (HTML со встроенными стилями), если нашлась в словаре. */
  pitch: string;
  /** Сама озвучка как data:URL — для предпрослушивания и загрузки в Anki. */
  wordAudioData: string;
  /** Разбор предложения на слова и конструкции — чтобы выбрать, что майнить. */
  tokens: CardToken[];
}

/** Кандидат на карточку из текущего предложения. */
export interface CardToken {
  surface: string;
  meaning: string;
}

/** Что модель обязана вернуть JSON-ом для карточки. */
export interface GeneratedCard {
  term: string;
  reading: string;
  surfaceReading: string;
  meaning: string;
  sentenceTranslation: string;
  notes: string;
  conjugation: string;
  tokens: CardToken[];
  /** Знаменательные слова term в словарной записи — для интонации фраз (汗をかく → 汗, 掻く). */
  words?: Array<{ term: string; reading: string }>;
}

export interface AnkiNoteDraft {
  deck: string;
  model: string;
  fields: Record<string, string>;
  tags: string[];
}

/** Реплика диалога с моделью. */
export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/** Запрос на разбор, который content script передаёт в service worker. */
export interface ExplainRequest {
  /** Выделенный пользователем фрагмент. */
  selection: string;
  /** Предложение/блок вокруг выделения. */
  context: string;
  /** Конец предыдущего предложения — модели для понимания, не для разбора. */
  before?: string;
  /** Начало следующего предложения — модели для понимания, не для разбора. */
  after?: string;
  pageTitle: string;
  url: string;
  /** Разбирать всё предложение или сосредоточиться на выделенном фрагменте. */
  scope?: AnalysisScope;
  /**
   * Продолжение диалога после первого разбора: уточняющие вопросы и ответы.
   * Первая реплика (сам разбор) собирается в service worker из selection/context.
   */
  turns?: ChatMessage[];
  /** Кусок предложения для карточки; без него фон выбирает кусок сам (shared/card-piece.ts). */
  piece?: string;
  /** Кнопка «Повторить» всегда идёт к модели мимо кэша. */
  noCache?: boolean;
}

/** Сообщения content script -> service worker по chrome.runtime.Port. */
export type ClientMessage =
  | { type: 'explain'; request: ExplainRequest }
  | { type: 'card'; request: ExplainRequest }
  | { type: 'abort' };

/** Сообщения service worker -> content script по chrome.runtime.Port. */
export type ServerMessage =
  | { type: 'meta'; provider: ProviderId; model: string; cached?: boolean; fallback?: boolean; reason?: string; usage?: string }
  | { type: 'delta'; text: string }
  | { type: 'done' }
  | { type: 'card'; fields: CardFields }
  | { type: 'error'; message: string; hint?: string };

/** Разовые запросы к Anki через chrome.runtime.sendMessage. */
export type AnkiRequest =
  | { type: 'anki:status' }
  | { type: 'anki:meta' }
  | { type: 'anki:fields'; model: string }
  | { type: 'anki:add'; note: AnkiNoteDraft }
  | { type: 'anki:update'; note: AnkiNoteDraft }
  | { type: 'anki:browse'; noteId: number }
  | { type: 'anki:lookup'; surface: string }
  | { type: 'anki:media'; filename: string; dataUrl: string };

/** Заметка, в которой это слово уже есть: показывается вместо запроса к модели. */
export interface ExistingNote {
  noteId: number;
  deck: string;
  term: string;
  reading: string;
  meaning: string;
}

export type AnkiResponse<T = unknown> = { ok: true; data: T } | { ok: false; message: string; hint?: string };

/** Одноразовые сообщения service worker -> content script (chrome.tabs.sendMessage). */
export interface TriggerMessage {
  type: 'jpm-trigger';
  /** Текст выделения из контекстного меню (может отличаться от window.getSelection). */
  selectionText?: string;
}

export interface ProviderMeta {
  id: ProviderId;
  label: string;
  defaultBaseUrl: string;
  defaultModel: string;
  defaultFallbackModel: string;
  /** Популярные модели для datalist в настройках. */
  suggestedModels: string[];
  needsApiKey: boolean;
  /** Подсказка под полем baseUrl на странице настроек. */
  hint: string;
}
