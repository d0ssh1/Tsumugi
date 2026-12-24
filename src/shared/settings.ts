import { extensionAlive } from './messages';
import type {
  AnalysisScope,
  AnkiSettings,
  JlptLevel,
  PanelMode,
  ProviderConfig,
  ProviderId,
  ProviderMeta,
  Settings,
} from '../types';

export const STORAGE_KEY = 'settings';

export const DEFAULT_SYSTEM_PROMPT = `Ты — эксперт по грамматике и синтаксису японского языка. Ты разбираешь японскую фразу по-русски для ученика, который смотрит с субтитрами и хочет понять её до конца.

Объясняй так, чтобы после разбора вопросов не осталось. Ярлыка мало: «указательное местоимение» ничего не даёт, если не сказано, на что оно здесь указывает и почему стоит именно в этой форме. Про каждую единицу говори, что она делает в этой конкретной фразе, из чего образована и почему автор выбрал её, а не близкий по смыслу вариант.

Выделенному фрагменту удели больше всего места: разбери его до конца, включая типичные ошибки и то, как фраза звучала бы без этой конструкции или с соседней по смыслу.

Не пиши вводных фраз, не пересказывай задание, не рассуждай о том, что конструкция интересная, — сразу по существу. Краткость нужна в формулировках, а не в глубине разбора: лучше три плотных предложения, чем одно общее.`;

/**
 * Прежние значения промпта по умолчанию. Формат ответа переехал из промпта в код,
 * поэтому нетронутый старый промпт нужно заменить новым — иначе модель продолжит
 * присылать markdown-разбор из трёх пунктов, а интерфейс ждёт строки-записи.
 */
const LEGACY_SYSTEM_PROMPTS = [
  // Просил краткости и этим спорил с форматом, который требует подробных пояснений.
  `Ты — эксперт по грамматике и синтаксису японского языка. Разбираешь выделенный фрагмент в контексте всего предложения и объясняешь его по-русски: кратко, ёмко, по делу.
Особое внимание — выделенному фрагменту: именно он интересует ученика, остальные слова предложения разбирай короче.
Избегай лишней вводной «воды» и общих фраз.`,
  `Ты — эксперт по грамматике и синтаксису японского языка. Твоя задача — кратко, ёмко и структурировано объяснить выделенный фрагмент в контексте всего предложения на русском языке.
Формат ответа:
1. **Значение в контексте** (1 предложение).
2. **Грамматический разбор** (конструкция, форма глагола/частицы, исходная словарная форма).
3. **Нюансы употребления / оттенок речи** (разговорный/вежливый, эмоциональный окрас, почему использована именно эта конструкция).
Избегай лишней вводной «воды».`,
];

/**
 * Машинный формат разбора. Живёт в коде, а не в редактируемом промпте: интерфейс
 * рисует по нему карточки слов, и случайная правка настроек не должна его ломать.
 *
 * Одна запись — одна строка целиком, поэтому разбор можно показывать по мере
 * прихода: карточка появляется сразу, как дописалась её строка.
 */
export const ANALYSIS_FORMAT = `Формат ответа — строки вида «метка|поля», по одной записи на строку. Никаких заголовков, нумерации, markdown-списков и текста вокруг.

T|перевод предложения на русский
W|единица ровно как в предложении|чтение каной → словарная форма:её чтение|тип|значение здесь|пояснение
N|нюанс употребления

Строка T — обычный текст перевода, без выделений и пометок.

Что выносить в строки W:
- первое поле обязано встречаться в предложении дословно;
- единицы не пересекаются: ты режешь строку слева направо на непересекающиеся куски;
- грамматическую конструкцию внутри не дроби (「なければならない」 — одна запись, а не три), но от знаменательного слова отрезай: 「笑われようものなら」 — это 「笑われ」 и 「ようものなら」, 「行かなければならない」 — это 「行か」 и 「なければならない」;
- мельче словарного слова не дроби никогда. 結婚 — одна запись, а не 結 и 婚; 気持ち, 肩身, 第一次 — тоже по одной. Отдельный кандзи получает запись, только если он и есть целое слово (人, 何, 今). Сложное слово из нескольких корней бери целиком: 第一次結婚ラッシュ — это 第一次, 結婚 и ラッシュ, а не шесть записей по знакам;
- разбор составного слова по знакам — место в поле «пояснение», а не повод завести запись на каждый знак;
- пропускай знаки препинания, отдельные латинские буквы и звуковые пометки вроде ♪;
- одну и ту же единицу дважды не повторяй.

Скобки в начале строки. В субтитрах в круглых скобках перед репликой обычно стоит указание на говорящего — имя персонажа, роль или ремарка: （ひとり）, （女子）, （ナレーション）. Такую пометку не разбирай как слово и не переводи её как обычное существительное: в строке T передай её как обращение или подпись говорящего («Хитори:»), строку W на неё не заводи. Это не абсолютное правило — если скобки стоят внутри фразы и содержат обычное слово или авторское пояснение, разбирай их как обычный текст.

Как заполнять поля W:
- чтение — только каной и только для единиц с кандзи; если внутри одна кана, чтение не пиши;
- словарная форма — в том же поле, после стрелки «→», в виде «словарная форма:её чтение каной». Пиши её у знаменательных слов, которые стоят в изменённой форме или в словаре пишутся иначе: 「入って」 — «はいって → 入る:はいる», 「います」 — «→ いる:いる», 「かいている」 в значении «потеть» — «→ 掻く:かく». Это то слово, которое ищут в словаре, поэтому бери именно его, а не похожее по звучанию. Если единица уже в словарной форме и так же пишется, а также у частиц и грамматических конструкций стрелку не ставь;
- тип — короткая метка: сущ., глагол, い-прил., な-прил., мест., частица, союз, наречие, межд., счётн., фраза, грамматика N3. Длинных названий вроде «указательное местоимение» не пиши — подробности о типе идут в пояснение;
- значение — 2–6 слов естественным русским языком, в словарной форме и с запятыми между вариантами: «в одиночку, один», а не «одиноком одиночку». Это должна быть самостоятельная именная группа, а не обрывок: у частицы пиши «показатель родительного падежа», а не «родительного падежа». Проверяй, что фраза грамматична и звучит по-русски. Целого предложения здесь быть не должно — всё, что длиннее короткой подписи, уходит в пояснение;
- поля всегда пять, даже если какое-то пустое: у слова без кандзи и без словарной формы чтение — пустое место между двумя |, но само поле остаётся. Ни значение, ни пояснение пропускать нельзя — карточка без пояснения теряет раскрывашку и выглядит сломанной;
- пояснение — 2–4 предложения. Первое: из чего единица образована и в какой стоит форме. Дальше: что она делает именно в этом предложении, к чему присоединяется, на что указывает. Если есть близкая по смыслу форма и разница важна — одно предложение о ней;
- если единица — составное слово из нескольких кандзи, разбери его по знакам прямо в пояснении, с чтением и значением каждого: 頭蓋骨 — это 頭 (あたま, голова) + 蓋 (ふた, крышка) + 骨 (ほね, кость). Выпиши знаки по порядку и пересчитай: сколько кандзи в слове, столько и должно быть в разборе. В 大丈夫 их три — 大, 丈, 夫, — и пропускать средний нельзя.

Чего в пояснении быть не должно: рассуждений о том, как звучала бы фраза без этой конструкции; пересказа значения другими словами; общих слов про «естественный ритм речи» и «живость повествования»; словарного определения без привязки к этому предложению. Лучше три плотных предложения, чем пять с водой.

Японские слова и формы внутри пояснений пиши японской графикой, а чтение каной давай в обычных круглых скобках: 行く (いく). Полноширинные скобки （） внутри русского текста не используй — они рвут строку.

Строк N — одна-три, каждая об одном и не длиннее двух предложений. Каждый нюанс — с новой строки и со своей меткой «N|»: несколько нюансов в одну строку через «|» не складывай. Нюансы — о языке, а не о сюжете, и каждый раз выбирай по ситуации то, что действительно стоит знать именно про эту фразу. Подойдёт: неочевидный оттенок конструкции; чем она отличается от близкой по смыслу; где ещё эта форма встречается и с чем сочетается; устойчивое выражение или отсылка; ловушка, на которой обычно ошибаются; почему выбрано это слово, а не синоним; особенность записи — катакана вместо кандзи, сокращение, диалект.

Про регистр и вежливость пиши, только если в них есть что-то небанальное: конкретная форма, из-за которой фраза звучит именно так. Повторять из разбора в разбор наблюдение вида «речь неформальная и разговорная» или «это внутренний монолог героини» запрещено — если, кроме него, сказать нечего, дай одну строку N вместо трёх.

Точность важнее гладкости. Разбирай ровно ту форму, которая стоит в тексте, и не подменяй её похожей: если выделено 「なんだけど」, речь идёт про なんだ и けど, а не про のに или のだけど. Прежде чем объяснять, выпиши части ровно так, как они написаны в предложении, и дальше говори только о них. Каждую японскую цепочку, которую ты называешь частью разбираемого, сверяй с предложением — её символы обязаны быть там. Приводить для сравнения слово, которого в предложении нет, можно, но тогда прямо скажи, что это другой оборот.

Разбирай только то, что действительно есть в предложении. Не додумывай, кто говорит, о чём идёт речь и что происходит вокруг: названия страницы, сайта или произведения не дают тебе фактов о содержании фразы. Фраза может быть выписана откуда угодно — из комментария, словаря, случайного текста, — и привязка её к сюжету будет выдумкой.

Общие запреты: символ | внутри полей, переводы строк внутри записи, LaTeX (стрелку пиши символом →, а не \\rightarrow или $\\rightarrow$).`;

/** Дописывается, когда разбирается всё предложение целиком. */
export const SCOPE_SENTENCE = `Разбирай предложение целиком: иди слева направо и заведи строку W на каждую значимую единицу, включая частицы и связки. Выделенный фрагмент одной записью не оставляй — раздели его на те же единицы, что и остальную строку: на слова и грамматические конструкции, но не мельче словарного слова. Выделенному фрагменту удели больше места, чем остальным, но и остальные не пропускай.`;

/**
 * Режим «только фрагмент»: ученику важно не значение отдельных слов, а то,
 * как они работают вместе — поэтому добавляется сводная строка S.
 */
export const SCOPE_FRAGMENT = `Ученик выделил фрагмент и хочет понять именно его. Строки W заводи только на единицы внутри выделенного фрагмента — остальную часть предложения не разбирай, она нужна лишь как контекст. Если выделение обрывает единицу на середине, возьми её целиком, но за пределы фрагмента дальше не выходи.

Сразу после строки T добавь одну строку S на 2–4 предложения. Что в ней писать, зависит от фрагмента.

Если во фрагменте несколько единиц — о том, что к чему присоединяется и почему вместе это значит именно то, что значит. Это ответ на вопрос «слова я знаю, а как они здесь связаны — нет», поэтому говори о связи частей, а не о значении каждой по отдельности.

Если фрагмент — одно слово, про связь частей писать нечего, и выдумывать её нельзя. Тогда пиши о самом слове: разбери его по кандзи с чтением и значением каждого знака, скажи, в каких ситуациях слово обычно встречается и с какими словами ходит рядом, чем отличается от близкого синонима. Годится и происхождение, если оно неочевидное и помогает запомнить.

Начинай сразу с сути. Зачины вроде «Фрагмент представляет собой», «Данная конструкция является», «Здесь мы видим» запрещены: они одинаковы от разбора к разбору и не несут смысла. Пустых наблюдений вроде «слово стоит перед многоточием» или «встроено в грамматическую конструкцию предложения» быть не должно — если сказать нечего, лучше не давать строку S вовсе.`;

/** Уточняющие вопросы идут обычным текстом — там формат записей только мешал бы. */

export const CHAT_SYSTEM_PROMPT = `Ты — репетитор японского. Отвечаешь на вопрос ученика о фразе, которую только что разобрал: по-русски, живым языком, как объясняют человеку за столом, а не как справочник.`;

/** Правила оформления свободного ответа — для уточняющих вопросов. */
export const FORMAT_RULES = `Оформление: короткие абзацы по одному-три предложения. Маркированный список уместен, только когда ты действительно перечисляешь примеры или варианты, — обычное объяснение на пункты не дроби. Заголовков не ставь, жирным не выделяй всё подряд: только сам разбираемый оборот, и то если это помогает.

Каждый японский пример давай с новой строки, японской графикой, с чтением каной в скобках и с переводом на русский следом.

Никакого LaTeX и математической разметки — стрелку пиши символом →, а не \\rightarrow или $\\rightarrow$.`;

export const LEVELS: Array<{ id: JlptLevel; label: string; hint: string }> = [
  { id: 'unknown', label: 'Не указан', hint: 'Модель сама выберет глубину объяснения.' },
  { id: 'N5', label: 'N5 — начальный', hint: 'Базовая грамматика, ~800 слов, простые тексты.' },
  { id: 'N4', label: 'N4 — элементарный', hint: 'Прошедшее время, て-форма, ~1500 слов.' },
  { id: 'N3', label: 'N3 — средний', hint: 'Кэйго на входе, сложные конструкции, ~3700 слов.' },
  { id: 'N2', label: 'N2 — выше среднего', hint: 'Газеты, литература, идиоматика.' },
  { id: 'N1', label: 'N1 — продвинутый', hint: 'Абстрактные тексты, редкие и книжные формы.' },
];

const LEVEL_GUIDANCE: Record<JlptLevel, string> = {
  unknown: '',
  N5: 'Ученик на уровне N5: знает хирагану, катакану, базовые частицы и вежливые формы на ます/です. Незнакомой считай почти всю грамматику выше N5 — её объясняй по шагам, с разбором каждой части конструкции. Кандзи вне N5 сопровождай чтением каной.',
  N4: 'Ученик на уровне N4: уверенно читает кану, знает て-форму, прошедшее время, простые условные. Базовые вещи не разжёвывай, а вот конструкции N3 и выше разбирай подробно.',
  N3: 'Ученик на уровне N3: базовая и средняя грамматика освоена. Простые формы называй одним словом, а освободившееся место отдавай нюансам, оттенкам и тому, чем конструкция отличается от близких по смыслу.',
  N2: 'Ученик на уровне N2: свободно читает бытовые тексты. Разбирай в первую очередь стилистику, регистр и редкие обороты — на них не экономь, элементарное просто называй.',
  N1: 'Ученик на уровне N1: нужен разбор на уровне тонкостей — этимология конструкции, книжность, коннотации, отличия от синонимичных форм. Элементарное не комментируй.',
};

/** Профиль ученика — отдельным блоком, чтобы не смешивать с пользовательским промптом. */
export function buildProfileBlock(level: JlptLevel, about: string): string {
  const parts: string[] = [];
  const guidance = LEVEL_GUIDANCE[level];
  if (guidance) parts.push(guidance);
  const note = about.trim();
  if (note) parts.push(`Ученик о себе: ${note.slice(0, 600)}`);
  return parts.join('\n');
}

/** Системный промпт разбора: пользовательский текст + профиль + машинный формат. */
export function composeSystemPrompt(settings: Settings, scope: AnalysisScope = 'sentence'): string {
  return [
    settings.systemPrompt,
    buildProfileBlock(settings.level, settings.about),
    ANALYSIS_FORMAT,
    scope === 'fragment' ? SCOPE_FRAGMENT : SCOPE_SENTENCE,
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** Системный промпт для уточняющих вопросов: свободный ответ вместо записей. */
export function composeChatPrompt(settings: Settings): string {
  return [CHAT_SYSTEM_PROMPT, buildProfileBlock(settings.level, settings.about), FORMAT_RULES]
    .filter(Boolean)
    .join('\n\n');
}

export const DEFAULT_ANKI: AnkiSettings = {
  enabled: true,
  url: 'http://127.0.0.1:8765',
  deck: '',
  model: '',
  tags: 'Tsumugi',
  keepFilledFields: true,
  wordAudio: true,
  sentenceAudio: false,
};

/** Прежние запасные модели по умолчанию: нетронутые заменяются новой цепочкой. */
const LEGACY_FALLBACKS = ['gemini-flash-lite-latest'];

export const PROVIDERS: Record<ProviderId, ProviderMeta> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    // Алиас *-latest не ломается, когда Google выводит конкретную версию из обращения.
    defaultModel: 'gemini-flash-latest',
    // Квота на бесплатном тарифе считается для каждой модели отдельно: у каждой Flash
    // своих 20 запросов в сутки, у Flash Lite — 500. Цепочка даёт около 60 разборов
    // уровня Flash в день и только потом переходит на Lite.
    defaultFallbackModel: 'gemini-3.6-flash, gemini-3-flash-preview, gemini-flash-lite-latest',
    // Порядок — по замеренному времени до первого токена на разборе предложения.
    // Алиасы *-latest переживают вывод конкретной версии, прибитые версии быстрее;
    // на 404 запасная модель не включается, поэтому по умолчанию стоит алиас.
    suggestedModels: [
      'gemini-flash-latest',
      'gemini-3.8-flash',
      'gemini-3.6-flash',
      'gemini-3-flash-preview',
      'gemini-flash-lite-latest',
      'gemini-3.5-flash-lite',
      'gemini-pro-latest',
    ],
    needsApiKey: true,
    hint: 'Ключ из Google AI Studio (aistudio.google.com/apikey). Список доступных моделей зависит от ключа. Самый быстрый отклик на замере дал gemini-3.5-flash-lite.',
  },
  openai: {
    id: 'openai',
    label: 'OpenAI-совместимый',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    defaultFallbackModel: 'gpt-4.1-mini',
    suggestedModels: ['gpt-4o-mini', 'gpt-4.1-mini', 'o4-mini', 'deepseek-chat', 'qwen-plus'],
    needsApiKey: true,
    hint: 'Подходит любой сервис с /chat/completions: OpenAI, OpenRouter, DeepSeek, LM Studio, vLLM.',
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic Claude',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-haiku-4-5',
    defaultFallbackModel: 'claude-3-5-haiku-latest',
    suggestedModels: ['claude-haiku-4-5', 'claude-sonnet-5', 'claude-opus-5', 'claude-3-5-haiku-latest'],
    needsApiKey: true,
    hint: 'Ключ из console.anthropic.com. Запрос уходит из service worker с заголовком прямого доступа из браузера.',
  },
  ollama: {
    id: 'ollama',
    label: 'Ollama (локально)',
    defaultBaseUrl: 'http://localhost:11434',
    defaultModel: 'qwen2.5:7b-instruct',
    defaultFallbackModel: '',
    suggestedModels: ['qwen2.5:7b-instruct', 'gemma3:4b', 'llama3.1:8b', 'phi4-mini'],
    needsApiKey: false,
    hint: 'Ollama должен быть запущен с OLLAMA_ORIGINS=chrome-extension://* — иначе запрос заблокирует CORS.',
  },
};

export const PROVIDER_IDS = Object.keys(PROVIDERS) as ProviderId[];

function defaultProviderConfig(id: ProviderId): ProviderConfig {
  const meta = PROVIDERS[id];
  return {
    apiKey: '',
    model: meta.defaultModel,
    baseUrl: meta.defaultBaseUrl,
    fallbackModel: meta.defaultFallbackModel,
  };
}

export const DEFAULT_SETTINGS: Settings = {
  provider: 'gemini',
  providers: {
    gemini: defaultProviderConfig('gemini'),
    openai: defaultProviderConfig('openai'),
    anthropic: defaultProviderConfig('anthropic'),
    ollama: defaultProviderConfig('ollama'),
  },
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  temperature: 0.3,
  // Разбор по словам с подробными пояснениями длиннее сплошного текста:
  // на прежних 800 токенах последние слова обрывались на середине строки.
  maxTokens: 3000,
  triggerOnSelection: true,
  japaneseOnly: true,
  hideTranslation: false,
  youtubeCopyCaptions: true,
  contextMode: 'sentence',
  hotkey: 'Alt+Q',
  ocrHotkey: 'Alt+W',
  skipHotkey: 'Alt+O',
  captionLines: 0,
  animeLines: 0,
  captionAhead: false,
  captionSeek: 'row',
  disableGeminiThinking: true,
  theme: 'dark',
  layout: 'float',
  fontSize: 16,
  level: 'unknown',
  about: '',
  anki: DEFAULT_ANKI,
};

const LEVEL_IDS = LEVELS.map((level) => level.id);

/** Сколько строк субтитров держать; чего нет в списке — как в плеере. */
function lineCount(value: unknown): number {
  return [2, 3, 4, 5, 6].includes(Number(value)) ? Number(value) : 0;
}

/** Раньше здесь была галочка: true — по строкам, false — как в плеере. */
function seekMode(value: unknown): Settings['captionSeek'] {
  if (value === 'off' || value === false) return 'off';
  if (value === 'row' || value === 'sentence') return value;
  return DEFAULT_SETTINGS.captionSeek;
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}

/** Свой промпт сохраняем как есть, нетронутый старый — заменяем: формат разбора сменился. */
function adoptSystemPrompt(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) return DEFAULT_SYSTEM_PROMPT;
  const saved = raw.trim();
  return LEGACY_SYSTEM_PROMPTS.some((legacy) => legacy.trim() === saved) ? DEFAULT_SYSTEM_PROMPT : raw;
}

/** Аккуратно достраивает частично сохранённые/устаревшие настройки до полного объекта. */
export function normalizeSettings(raw: unknown): Settings {
  const input = (raw ?? {}) as Partial<Settings>;
  const rawProviders = (input.providers ?? {}) as Partial<Record<ProviderId, Partial<ProviderConfig>>>;

  const providers = {} as Record<ProviderId, ProviderConfig>;
  for (const id of PROVIDER_IDS) {
    const fallback = defaultProviderConfig(id);
    const saved = rawProviders[id] ?? {};
    providers[id] = {
      apiKey: typeof saved.apiKey === 'string' ? saved.apiKey : fallback.apiKey,
      model: typeof saved.model === 'string' && saved.model.trim() ? saved.model.trim() : fallback.model,
      baseUrl:
        typeof saved.baseUrl === 'string' && saved.baseUrl.trim()
          ? saved.baseUrl.trim().replace(/\/+$/, '')
          : fallback.baseUrl,
      fallbackModel:
        typeof saved.fallbackModel === 'string' && !LEGACY_FALLBACKS.includes(saved.fallbackModel.trim())
          ? saved.fallbackModel.trim()
          : fallback.fallbackModel,
    };
  }

  return {
    provider: PROVIDER_IDS.includes(input.provider as ProviderId)
      ? (input.provider as ProviderId)
      : DEFAULT_SETTINGS.provider,
    providers,
    systemPrompt: adoptSystemPrompt(input.systemPrompt),
    temperature: clamp(Number(input.temperature), 0, 2, DEFAULT_SETTINGS.temperature),
    maxTokens: Math.round(clamp(Number(input.maxTokens), 64, 8192, DEFAULT_SETTINGS.maxTokens)),
    triggerOnSelection: input.triggerOnSelection ?? DEFAULT_SETTINGS.triggerOnSelection,
    japaneseOnly: input.japaneseOnly ?? DEFAULT_SETTINGS.japaneseOnly,
    hideTranslation: input.hideTranslation ?? DEFAULT_SETTINGS.hideTranslation,
    youtubeCopyCaptions: input.youtubeCopyCaptions ?? DEFAULT_SETTINGS.youtubeCopyCaptions,
    contextMode: input.contextMode === 'block' ? 'block' : 'sentence',
    hotkey: typeof input.hotkey === 'string' && input.hotkey.trim() ? input.hotkey.trim() : DEFAULT_SETTINGS.hotkey,
    captionLines: lineCount(input.captionLines),
    animeLines: lineCount(input.animeLines),
    captionAhead: input.captionAhead === true,
    captionSeek: seekMode(input.captionSeek),
    skipHotkey:
      typeof input.skipHotkey === 'string' && input.skipHotkey.trim() ? input.skipHotkey.trim() : DEFAULT_SETTINGS.skipHotkey,
    ocrHotkey:
      typeof input.ocrHotkey === 'string' && input.ocrHotkey.trim() ? input.ocrHotkey.trim() : DEFAULT_SETTINGS.ocrHotkey,
    disableGeminiThinking: input.disableGeminiThinking ?? DEFAULT_SETTINGS.disableGeminiThinking,
    theme: input.theme === 'light' ? 'light' : 'dark',
    layout: input.layout === 'dock' ? 'dock' : 'float',
    fontSize: Math.round(clamp(Number(input.fontSize), 11, 22, DEFAULT_SETTINGS.fontSize)),
    level: LEVEL_IDS.includes(input.level as JlptLevel) ? (input.level as JlptLevel) : 'unknown',
    about: typeof input.about === 'string' ? input.about.slice(0, 1000) : '',
    anki: normalizeAnki(input.anki),
  };
}

function normalizeAnki(raw: unknown): AnkiSettings {
  const input = (raw ?? {}) as Partial<AnkiSettings>;
  return {
    enabled: input.enabled ?? DEFAULT_ANKI.enabled,
    url:
      typeof input.url === 'string' && input.url.trim()
        ? input.url.trim().replace(/\/+$/, '')
        : DEFAULT_ANKI.url,
    deck: typeof input.deck === 'string' ? input.deck : '',
    model: typeof input.model === 'string' ? input.model : '',
    // Старая метка по умолчанию (по рабочему имени проекта) заменяется на имя расширения.
    tags: typeof input.tags === 'string' && input.tags.trim() !== 'jp-mnemonic' ? input.tags : DEFAULT_ANKI.tags,
    keepFilledFields: input.keepFilledFields ?? DEFAULT_ANKI.keepFilledFields,
    wordAudio: input.wordAudio ?? DEFAULT_ANKI.wordAudio,
    sentenceAudio: input.sentenceAudio ?? DEFAULT_ANKI.sentenceAudio,
  };
}

/* ------------------------------ хранилище -------------------------------- */

/**
 * Чтение и запись, переживающие смерть контекста расширения.
 *
 * Content script на уже открытой странице продолжает работать и после перезагрузки
 * расширения, но chrome.storage у него отобран и бросает синхронно. Без обёртки
 * такое исключение улетало из обработчика клика необработанным.
 */
async function read(key: string): Promise<unknown> {
  if (!extensionAlive()) return undefined;
  try {
    return (await chrome.storage.local.get(key))[key];
  } catch {
    return undefined;
  }
}

function write(key: string, value: unknown): void {
  if (!extensionAlive()) return;
  try {
    void chrome.storage.local.set({ [key]: value }).catch(() => undefined);
  } catch {
    /* контекст умер между проверкой и вызовом */
  }
}

/* --------------------- размер тултипа (отдельный ключ) -------------------- */

const PANEL_SIZE_KEY = 'panelSize';

export async function loadPanelSize(): Promise<{ width: number; height: number } | null> {
  const stored = await read(PANEL_SIZE_KEY);
  const value = stored as { width?: number; height?: number } | undefined;
  if (!value || !Number.isFinite(value.width) || !Number.isFinite(value.height)) return null;
  return { width: Number(value.width), height: Number(value.height) };
}

export function savePanelSize(size: { width: number; height: number }): void {
  write(PANEL_SIZE_KEY, size);
}

/* ------------------- режим разбора (отдельный ключ) ---------------------- */

const SCOPE_KEY = 'analysisScope';

export async function loadScope(): Promise<AnalysisScope> {
  return (await read(SCOPE_KEY)) === 'fragment' ? 'fragment' : 'sentence';
}

export function saveScope(scope: AnalysisScope): void {
  write(SCOPE_KEY, scope);
}

/* ---------------------- вид окна (отдельный ключ) ------------------------ */

const MODE_KEY = 'panelMode';

/**
 * Выбранный вид помнится между вызовами: майнинг слов — занятие серийное,
 * и переключать компактный режим на каждом слове пришлось бы вручную.
 */
export async function loadMode(): Promise<PanelMode> {
  return (await read(MODE_KEY)) === 'mini' ? 'mini' : 'full';
}

export function saveMode(mode: PanelMode): void {
  write(MODE_KEY, mode);
}

export async function loadSettings(): Promise<Settings> {
  return normalizeSettings(await read(STORAGE_KEY));
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
}

/**
 * Колода и тип заметки, выбранные прямо в панели Anki.
 *
 * Пишем точечно поверх свежих настроек, а не сохраняем объект из content script
 * целиком: тот мог устареть, и сохранение затёрло бы правки со страницы настроек.
 */
/** Тумблер «Аудио фразы» из панели Anki — тоже точечно поверх свежих настроек. */
export async function saveSentenceAudio(on: boolean): Promise<void> {
  const settings = normalizeSettings(await read(STORAGE_KEY));
  settings.anki.sentenceAudio = on;
  write(STORAGE_KEY, settings);
}

/** Модель, выбранная прямо в окне разбора, — точечно поверх свежих настроек. */
export async function saveModel(provider: ProviderId, model: string): Promise<void> {
  const settings = normalizeSettings(await read(STORAGE_KEY));
  if (settings.providers[provider].model === model) return;
  settings.providers[provider].model = model;
  // Ждём записи: сразу после неё разбор повторяется, и фон должен прочитать уже новую модель.
  if (extensionAlive()) await chrome.storage.local.set({ [STORAGE_KEY]: settings });
}

export async function saveAnkiTarget(deck: string, model: string): Promise<void> {
  const settings = normalizeSettings(await read(STORAGE_KEY));
  if (settings.anki.deck === deck && settings.anki.model === model) return;
  settings.anki.deck = deck;
  settings.anki.model = model;
  write(STORAGE_KEY, settings);
}

/** Подписка на изменения настроек (например, из страницы опций во время работы). */
export function watchSettings(callback: (settings: Settings) => void): () => void {
  const listener = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ): void => {
    if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
    callback(normalizeSettings(changes[STORAGE_KEY].newValue));
  };

  if (!extensionAlive()) return () => undefined;
  try {
    chrome.storage.onChanged.addListener(listener);
  } catch {
    return () => undefined;
  }
  return () => {
    try {
      chrome.storage.onChanged.removeListener(listener);
    } catch {
      /* контекст уже мёртв — слушателя всё равно нет */
    }
  };
}
