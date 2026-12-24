import {
  ANIME_MESSAGE,
  loadJimaku,
  type AnimeHere,
  type AnimeOp,
  type AnimeStatus,
  type ArchiveResult,
  type Entry,
  type Failure,
  type FilesResult,
  type JimakuRequest,
  type SearchResult,
} from '../shared/jimaku';
import { SOURCE_NAMES, type RankedFile } from '../shared/subtitle-files';

/**
 * Экран «Субтитры к аниме» в окошке значка: подбор одной кнопкой, ручной поиск, время.
 *
 * Всё состояние живёт на странице и в фоне: окошко закрывается от любого щелчка мимо, и
 * ни поиск, ни выбранный файл от этого пропадать не должны.
 */

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Элемент #${id} не найден`);
  return node as T;
}

const ui = {
  open: el<HTMLButtonElement>('anime-open'),
  openText: el<HTMLSpanElement>('anime-open-text'),
  openNote: el<HTMLElement>('anime-open-note'),
  row: el<HTMLElement>('anime-row'),
  found: el<HTMLElement>('anime-found'),
  foundOpen: el<HTMLButtonElement>('anime-found-open'),
  foundNote: el<HTMLElement>('anime-found-note'),
  foundTitle: el<HTMLSpanElement>('anime-found-title'),
  foundPick: el<HTMLButtonElement>('anime-found-pick'),
  view: el<HTMLDivElement>('anime-view'),
  back: el<HTMLButtonElement>('anime-back'),
  message: el<HTMLDivElement>('anime-message'),
  messageText: el<HTMLParagraphElement>('anime-message-text'),
  settings: el<HTMLButtonElement>('anime-settings'),
  now: el<HTMLElement>('anime-now'),
  title: el<HTMLParagraphElement>('anime-title'),
  meta: el<HTMLParagraphElement>('anime-meta'),
  warning: el<HTMLParagraphElement>('anime-warning'),
  use: [...document.querySelectorAll<HTMLButtonElement>('[data-anime-use]')],
  time: el<HTMLDivElement>('anime-time'),
  offset: el<HTMLOutputElement>('anime-offset'),
  lines: el<HTMLDivElement>('anime-lines'),
  other: el<HTMLButtonElement>('anime-other'),
  form: el<HTMLFormElement>('anime-form'),
  name: el<HTMLInputElement>('anime-name'),
  season: el<HTMLInputElement>('anime-season'),
  episode: el<HTMLInputElement>('anime-episode'),
  kind: [...document.querySelectorAll<HTMLButtonElement>('[data-anime-kind]')],
  submit: el<HTMLButtonElement>('anime-submit'),
  search: el<HTMLButtonElement>('anime-search'),
  progress: el<HTMLDivElement>('anime-progress'),
  error: el<HTMLParagraphElement>('anime-error'),
  results: el<HTMLElement>('anime-results'),
  resultsNote: el<HTMLParagraphElement>('anime-results-note'),
  resultsBack: el<HTMLButtonElement>('anime-results-back'),
  list: el<HTMLDivElement>('anime-list'),
};

const POLL_MS = 700;
const ANSWER_MS = 250;

let tabId: number | undefined;
let frameId: number | undefined;
let status: AnimeStatus | null = null;
let hasKey = false;
let anime = true;
/** Название или номер поправили руками — страница их больше не перезаписывает. */
let edited = false;
let choosing = false;
let working = false;
let localError: Failure | null = null;
let entries: Entry[] = [];
let entry: Entry | null = null;
let files: RankedFile[] | null = null;
let showAll = false;
let note = '';
let timer = 0;
/** Показываются ли сейчас субтитры к аниме: у них своё число строк. */
let onState: (on: boolean) => void = () => undefined;
/** Что уже нарисовано: одинаковое не перерисовываем, иначе сбивались бы наведение и прокрутка. */
const drawn: Record<string, string> = {};

const isFailure = (value: unknown): value is Failure => (value as { ok?: unknown } | null)?.ok === false;
const LOST: Failure = { ok: false, code: 'network', message: 'Страница не ответила. Обновите её и попробуйте ещё раз.' };

async function background<T>(request: JimakuRequest): Promise<T | Failure> {
  try {
    return ((await chrome.runtime.sendMessage(request)) as T | undefined) ?? LOST;
  } catch {
    return LOST;
  }
}

async function page(op: AnimeOp): Promise<AnimeStatus | null> {
  if (tabId === undefined || frameId === undefined) return null;
  try {
    return (await chrome.tabs.sendMessage(tabId, { type: ANIME_MESSAGE, ...op }, { frameId })) as AnimeStatus;
  } catch {
    return null;
  }
}

/** Плеер бывает во фрейме с другого сайта: берём фрейм с самым крупным видео. */
async function findFrame(tab: number): Promise<number | undefined> {
  const nonce = crypto.randomUUID();
  let best: { frame: number; area: number } | null = null;
  const listen = (message: unknown, sender: chrome.runtime.MessageSender): void => {
    const here = message as AnimeHere;
    if (here?.type !== 'tsumugi:anime-here' || here.nonce !== nonce || sender.tab?.id !== tab) return;
    if (!best || here.area > best.area) best = { frame: sender.frameId ?? 0, area: here.area };
  };
  chrome.runtime.onMessage.addListener(listen);
  await chrome.tabs.sendMessage(tab, { type: ANIME_MESSAGE, op: 'who', nonce }).catch(() => undefined);
  await new Promise((resolve) => window.setTimeout(resolve, ANSWER_MS));
  chrome.runtime.onMessage.removeListener(listen);
  return (best as { frame: number } | null)?.frame;
}

/* ------------------------------- отрисовка ------------------------------- */

const number = (input: HTMLInputElement): number | null => {
  const value = Number(input.value.replace(',', '.'));
  return input.value.trim() && Number.isFinite(value) && value >= 0 ? value : null;
};
const seconds = (value: number): string => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value).toFixed(1).replace('.', ',')} с`;
const clock = (value: number): string => `${Math.floor(Math.max(0, value) / 60)}:${String(Math.floor(Math.max(0, value) % 60)).padStart(2, '0')}`;

function once(name: string, value: unknown, draw: () => void): void {
  const key = JSON.stringify(value);
  if (drawn[name] === key) return;
  drawn[name] = key;
  draw();
}

function item(title: string, details: string[], act: () => void, lang?: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'anime-item';
  const head = document.createElement('span');
  head.className = 'anime-item-title';
  head.textContent = title;
  if (lang) head.lang = lang;
  button.append(head);
  if (details.length > 0) {
    const small = document.createElement('small');
    small.textContent = details.join(' · ');
    button.append(small);
  }
  button.addEventListener('click', act);
  return button;
}

function fileItem(file: RankedFile): HTMLButtonElement {
  const details = [
    file.kind === 'archive' && !file.inner ? 'архив' : '',
    file.episode !== null ? `серия ${file.episode}` : '',
    file.source ? SOURCE_NAMES[file.source] : '',
    file.inner ? '' : `${Math.max(1, Math.round(file.size / 1024))} КБ`,
  ].filter(Boolean);
  const button = item(file.inner ? (file.inner.split('/').pop() ?? file.inner) : file.name, details, () => void chooseFile(file), 'ja');
  button.disabled = file.kind === 'other';
  if (file.kind === 'other') button.title = 'Такие файлы расширение не открывает: нужны srt, ass, vtt или zip';
  return button;
}

function drawResults(): void {
  const wanted = number(ui.episode);
  const right = files?.filter((file) => file.kind !== 'other' && wanted !== null && file.episode === wanted) ?? [];
  const shown = files && (showAll || right.length === 0) ? files : right;
  ui.results.hidden = !choosing || (!files && entries.length === 0 && !note);
  ui.resultsBack.hidden = !files || entries.length < 2;
  ui.resultsNote.textContent = files && entry ? `${entry.japanese || entry.name}. ${note || (right.length > 0 ? `Файлы к серии ${wanted}:` : 'Выберите файл:')}` : note;

  once('list', [entries, files, showAll, wanted], () => {
    ui.list.replaceChildren();
    if (files) {
      ui.list.append(...shown.map(fileItem));
      if (shown.length < files.length) {
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'subs-link anime-more';
        more.textContent = `Показать все файлы (${files.length})`;
        more.addEventListener('click', () => {
          showAll = true;
          draw();
        });
        ui.list.append(more);
      }
      return;
    }
    ui.list.append(...entries.map((found) => item(found.japanese || found.name, [...new Set([found.japanese ? found.name : '', found.english])].filter(Boolean), () => void openEntry(found), 'ja')));
  });
}

function draw(): void {
  const record = status?.record ?? null;
  const busy = working || Boolean(status?.busy);
  const error = localError ?? status?.error ?? null;

  ui.openText.textContent = record ? record.entry.japanese || record.entry.name : 'Субтитры к аниме';
  ui.openText.lang = record ? 'ja' : 'ru';
  ui.openNote.textContent = record ? [record.episode !== null ? `Серия ${record.episode}` : '', record.on ? 'субтитры включены' : 'субтитры скрыты'].filter(Boolean).join(', ') : 'Найти на Jimaku по названию';
  onState(Boolean(record?.on));
  ui.open.classList.toggle('is-on', Boolean(record?.on));
  // Серию узнали, а субтитров ещё нет – предлагаем сразу. Сами не ищем: название уйдёт на Jimaku.
  const seen = !record && status?.anime ? status.watched : null;
  ui.found.hidden = !seen;
  ui.row.hidden = Boolean(seen);
  ui.row.classList.toggle('is-chosen', Boolean(record));
  if (seen) {
    // Сезон пишем, только если он назван: так ошибку видно до поиска.
    const where = `${seen.season !== null ? `сезон ${seen.season}, ` : ''}серия ${seen.episode}`;
    ui.foundNote.textContent = document.body.classList.contains('is-youtube') ? `Аниме, ${where}` : `${where[0]?.toUpperCase()}${where.slice(1)}`;
    ui.foundTitle.textContent = seen.titles[0] ?? '';
    ui.foundTitle.lang = /[぀-ヿ一-鿿]/.test(seen.titles[0] ?? '') ? 'ja' : 'ru';
  }

  // Уже выбранное показываем и без ключа: оно лежит на компьютере.
  const blocked = !status ? 'video' : !hasKey && !record ? 'key' : error?.code === 'bad-key' || error?.code === 'no-key' ? 'bad-key' : null;
  ui.message.hidden = blocked === null;
  ui.settings.hidden = blocked === 'video' || blocked === null;
  if (blocked === 'video') ui.messageText.textContent = 'На этой странице нет видео. Откройте серию, дождитесь плеера и нажмите на значок ещё раз.';
  else if (blocked === 'key') ui.messageText.textContent = 'Субтитры берутся с сайта Jimaku. Нужен бесплатный ключ – вписать его достаточно один раз.';
  else if (blocked === 'bad-key') ui.messageText.textContent = error?.message ?? '';

  ui.now.hidden = !record;
  if (record) {
    ui.title.textContent = record.entry.japanese || record.entry.name;
    ui.meta.textContent = [
      record.fileEpisode !== null ? `серия ${record.fileEpisode}` : '',
      record.source ? SOURCE_NAMES[record.source] : '',
      record.auto ? 'подобраны автоматически' : '',
      record.file.inner?.split('/').pop() ?? record.file.name,
    ]
      .filter(Boolean)
      .join(' · ');
    ui.meta.title = record.file.inner ?? record.file.name;
    ui.warning.hidden = record.fits;
    // Пока выбирают другие, подгонка времени не нужна — место отдаём списку.
    ui.time.hidden = !record.on || choosing;
    ui.offset.textContent = seconds(record.offset);
    for (const button of ui.use) button.setAttribute('aria-checked', String((button.dataset['animeUse'] === 'on') === record.on));
    once('lines', status?.around, () => {
      const top = ui.lines.scrollTop;
      ui.lines.replaceChildren(
        ...(status?.around ?? []).map((line) => {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = `anime-line${line.now ? ' is-now' : ''}`;
          const at = document.createElement('small');
          at.textContent = clock(line.start);
          const text = document.createElement('span');
          text.lang = 'ja';
          text.textContent = line.text;
          button.append(at, text);
          button.addEventListener('click', () => void run({ op: 'align', index: line.index }));
          return button;
        }),
      );
      ui.lines.scrollTop = top;
    });
  }
  ui.other.hidden = !record;
  ui.other.textContent = choosing ? 'Оставить эти' : 'Выбрать другие субтитры';

  const searching = Boolean(status) && blocked !== 'key' && (choosing || !record);
  ui.form.hidden = !searching;
  if (status && !edited) {
    ui.name.value = status.watched.titles[0] ?? '';
    ui.season.value = status.watched.season?.toString() ?? '';
    ui.episode.value = status.watched.episode?.toString() ?? '';
  }
  for (const button of ui.kind) button.setAttribute('aria-checked', String((button.dataset['animeKind'] === 'anime') === anime));
  ui.submit.disabled = busy;
  ui.search.disabled = busy;
  ui.submit.querySelector('span')!.textContent = busy ? 'Ищу…' : 'Подобрать';
  ui.progress.hidden = !busy;
  ui.error.hidden = !error || blocked === 'bad-key';
  ui.error.textContent = error?.message ?? '';
  drawResults();
  if (!searching) ui.results.hidden = true;
}

/* -------------------------------- действия -------------------------------- */

/** Страница закончила подбор и просит выбрать — показываем её список. */
function adopt(next: AnimeStatus | null): void {
  const before = JSON.stringify(status?.choice ?? null);
  status = next ?? status;
  const choice = status?.choice ?? null;
  if (choice && JSON.stringify(choice) !== before) {
    choosing = true;
    showAll = false;
    entries = choice.entries;
    entry = choice.entry ?? null;
    files = choice.files ?? null;
    note = choice.note;
  }
}

async function run(op: AnimeOp): Promise<void> {
  localError = null;
  const next = await page(op);
  if (!next) localError = LOST;
  adopt(next);
  draw();
}

async function work(task: () => Promise<void>): Promise<void> {
  if (working) return;
  working = true;
  localError = null;
  draw();
  try {
    await task();
  } finally {
    working = false;
    draw();
  }
}

function clearResults(): void {
  entries = [];
  entry = null;
  files = null;
  showAll = false;
  note = '';
}

const typed = (): boolean => ui.name.value.trim() !== (status?.watched.titles[0] ?? '');

function pickAll(): void {
  void work(async () => {
    clearResults();
    const before = status?.record?.at;
    const next = await page({ op: 'pick', title: ui.name.value, season: number(ui.season), episode: number(ui.episode), anime });
    if (!next) localError = LOST;
    adopt(next);
    if (status?.record && status.record.at !== before) choosing = false;
  });
}

function searchOnly(): void {
  const query = ui.name.value.trim();
  if (!query) return ui.name.focus();
  void work(async () => {
    clearResults();
    choosing = true;
    const found = await background<SearchResult>({ type: 'jimaku:search', query, season: number(ui.season), anime });
    if (isFailure(found)) localError = found;
    else {
      entries = found.entries;
      note = entries.length > 0 ? 'Выберите сериал:' : 'Ничего не нашлось. Попробуйте название латиницей или по-японски.';
    }
  });
}

async function openEntry(chosen: Entry): Promise<void> {
  await work(async () => {
    const found = await background<FilesResult>({
      type: 'jimaku:files',
      entryId: chosen.id,
      site: status?.site ?? '',
      season: chosen.anime ? null : number(ui.season),
      episode: number(ui.episode),
    });
    if (isFailure(found)) {
      localError = found;
      return;
    }
    entry = chosen;
    files = found.files;
    showAll = false;
    note = files.length > 0 ? '' : 'Здесь пока нет ни одного файла.';
  });
}

async function chooseFile(file: RankedFile): Promise<void> {
  const from = entry;
  if (!from) return;
  await work(async () => {
    if (file.kind === 'archive' && file.inner === undefined) {
      const inside = await background<ArchiveResult>({ type: 'jimaku:load', file: { name: file.name, url: file.url, size: file.size }, duration: 0 });
      if (isFailure(inside)) localError = inside;
      else {
        files = inside.files;
        note = files.length > 0 ? '' : 'В архиве нет файлов srt, ass или vtt.';
      }
      return;
    }
    const before = status?.record?.at;
    const next = await page({
      op: 'apply',
      entry: from,
      file: { name: file.name, url: file.url, size: file.size, ...(file.inner !== undefined ? { inner: file.inner } : {}) },
      typed: typed(),
    });
    if (!next) localError = LOST;
    adopt(next);
    if (status?.record && status.record.at !== before) {
      choosing = false;
      clearResults();
    }
  });
}

async function poll(): Promise<void> {
  window.clearTimeout(timer);
  if (ui.view.hidden) return;
  if (!working) {
    adopt(await page({ op: 'status' }));
    draw();
  }
  timer = window.setTimeout(() => void poll(), POLL_MS);
}

function show(on: boolean): void {
  ui.view.hidden = !on;
  document.body.classList.toggle('is-anime', on);
  draw();
  if (on) {
    void poll();
    ui.back.focus();
  } else (ui.row.hidden ? ui.foundOpen : ui.open).focus();
}

export function initAnime(changed: (on: boolean) => void): void {
  onState = changed;
  ui.open.addEventListener('click', () => show(true));
  ui.foundOpen.addEventListener('click', () => show(true));
  ui.foundPick.addEventListener('click', () => {
    show(true);
    if (hasKey) pickAll();
  });
  ui.back.addEventListener('click', () => show(false));
  ui.settings.addEventListener('click', () => {
    void chrome.tabs.create({ url: chrome.runtime.getURL('options.html#jimaku') });
    window.close();
  });
  ui.other.addEventListener('click', () => {
    choosing = !choosing;
    if (!choosing) clearResults();
    draw();
    if (choosing) ui.name.focus();
  });
  ui.form.addEventListener('submit', (event) => {
    event.preventDefault();
    pickAll();
  });
  ui.search.addEventListener('click', searchOnly);
  ui.resultsBack.addEventListener('click', () => {
    files = null;
    entry = null;
    note = 'Выберите сериал:';
    draw();
  });
  for (const input of [ui.name, ui.season, ui.episode]) input.addEventListener('input', () => (edited = true));
  for (const button of ui.kind) {
    button.addEventListener('click', () => {
      anime = button.dataset['animeKind'] === 'anime';
      draw();
    });
  }
  for (const button of ui.use) button.addEventListener('click', () => void run({ op: 'use', on: button.dataset['animeUse'] === 'on' }));
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-anime-shift]')) {
    button.addEventListener('click', () => void run({ op: 'offset', value: (status?.record?.offset ?? 0) + Number(button.dataset['animeShift']) }));
  }

  void (async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    hasKey = Boolean((await loadJimaku()).key);
    if (tab?.id !== undefined) {
      tabId = tab.id;
      frameId = await findFrame(tab.id);
      adopt(await page({ op: 'status' }));
    }
    draw();
    // Окошко закрыли посреди выбора или поиска — продолжаем с того же места.
    if (status?.busy || status?.choice || status?.error) show(true);
  })();
}
