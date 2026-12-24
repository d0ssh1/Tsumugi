import { readZip } from './zip';

/**
 * Интонация (питч-акцент) из настоящего словаря, без модели.
 *
 * Источник по умолчанию — Kanjium (accents.txt, CC BY-SA 4.0): около 124 тысяч слов
 * с номером моры, после которой тон падает. Подходят и словари интонации Yomitan
 * (NHK 2016 и т. п.) — записи term_meta_bank в режиме pitch. Данные лежат в IndexedDB
 * расширения, как и частоты.
 *
 * Номер падения: 0 — 平板 (тон не падает), 1 — 頭高 (падает после первой моры),
 * n — после n-й моры; если n равно числу мор — 尾高 (падает на частице после слова).
 */

const DB_NAME = 'tsumugi-pitch';
const DICTS = 'dicts';
const TERMS = 'terms';

export interface PitchDict {
  id: number;
  title: string;
  entries: number;
}

interface Reading {
  /** Чтение каной. */
  r: string;
  /** Места падения тона, по порядку словаря (первое — основное). */
  n: number[];
}

interface TermRecord {
  d: number;
  t: string;
  list: Reading[];
  /** Все чтения записи — для поиска слов, написанных каной (きっと → 屹度). */
  rs: string[];
}

export interface PitchHit {
  dict: string;
  term: string;
  reading: string;
  accents: number[];
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  opening ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore(DICTS, { keyPath: 'id', autoIncrement: true });
      const terms = db.createObjectStore(TERMS, { keyPath: ['d', 't'] });
      terms.createIndex('t', 't');
      terms.createIndex('r', 'rs', { multiEntry: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

export async function listPitchDicts(): Promise<PitchDict[]> {
  const db = await open();
  return request(db.transaction(DICTS).objectStore(DICTS).getAll() as IDBRequest<PitchDict[]>);
}

export async function deletePitchDict(id: number): Promise<void> {
  const db = await open();
  const tx = db.transaction([DICTS, TERMS], 'readwrite');
  tx.objectStore(DICTS).delete(id);
  tx.objectStore(TERMS).delete(IDBKeyRange.bound([id, ''], [id, '￿']));
  await done(tx);
}

type Grouped = Map<string, Reading[]>;

function add(grouped: Grouped, term: string, reading: string, accents: number[]): void {
  if (!term || !reading || accents.length === 0) return;
  const list = grouped.get(term) ?? [];
  const same = list.find((item) => item.r === reading);
  if (same) {
    for (const n of accents) if (!same.n.includes(n)) same.n.push(n);
  } else {
    list.push({ r: reading, n: [...accents] });
  }
  grouped.set(term, list);
}

/** Kanjium: «слово<TAB>чтение<TAB>0,2» или «(副)1,(形動)0»; у слов каной чтение пустое. */
function parseKanjium(text: string, grouped: Grouped): void {
  for (const line of text.split('\n')) {
    const [term, rawReading, rawAccents] = line.replace(/\r$/, '').split('\t');
    if (!term || rawAccents === undefined) continue;
    const accents = [...rawAccents.matchAll(/\d+/g)].map((match) => Number(match[0]));
    add(grouped, term, rawReading || term, [...new Set(accents)]);
  }
}

/** Yomitan: [term, 'pitch', {reading, pitches: [{position}]}]. */
function parseYomitanRows(rows: unknown[], grouped: Grouped): void {
  for (const row of rows) {
    if (!Array.isArray(row) || row[1] !== 'pitch' || typeof row[0] !== 'string') continue;
    const data = row[2] as { reading?: unknown; pitches?: Array<{ position?: unknown }> } | undefined;
    if (typeof data?.reading !== 'string' || !Array.isArray(data.pitches)) continue;
    const accents = data.pitches.map((pitch) => pitch?.position).filter((n): n is number => typeof n === 'number');
    add(grouped, row[0], data.reading, accents);
  }
}

/**
 * Импорт словаря интонации: accents.txt из Kanjium или zip Yomitan с записями pitch.
 * Тот же словарь, импортированный повторно, заменяет прежний.
 */
export async function importPitchDict(
  file: Blob,
  name: string,
  onProgress: (text: string) => void = () => undefined,
): Promise<PitchDict> {
  const grouped: Grouped = new Map();
  let title: string;
  onProgress('Читаю словарь…');
  if (/\.txt$/i.test(name)) {
    parseKanjium(await file.text(), grouped);
    title = 'Kanjium';
  } else {
    const entries = readZip(await file.arrayBuffer());
    const index = entries.find((entry) => entry.name === 'index.json');
    if (!index) throw new Error('В архиве нет index.json — это не словарь Yomitan.');
    title = (JSON.parse(await index.read()) as { title?: string }).title?.trim() || 'Без названия';
    const banks = entries.filter((entry) => /(^|\/)term_meta_bank_\d+\.json$/.test(entry.name));
    for (const [number, bank] of banks.entries()) {
      onProgress(`Разбираю ${number + 1} из ${banks.length}…`);
      parseYomitanRows(JSON.parse(await bank.read()) as unknown[], grouped);
    }
  }
  if (grouped.size === 0) throw new Error('В словаре нет интонации. Нужен Kanjium accents.txt или словарь интонации Yomitan.');

  const db = await open();
  for (const old of (await listPitchDicts()).filter((dict) => dict.title === title)) await deletePitchDict(old.id);
  const head = db.transaction(DICTS, 'readwrite');
  const id = (await request(head.objectStore(DICTS).add({ title, entries: grouped.size }))) as number;
  await done(head);

  const all = [...grouped.entries()];
  const BATCH = 20_000;
  for (let from = 0; from < all.length; from += BATCH) {
    onProgress(`Сохраняю ${Math.min(all.length, from + BATCH).toLocaleString('ru')} из ${all.length.toLocaleString('ru')}…`);
    const tx = db.transaction(TERMS, 'readwrite');
    const store = tx.objectStore(TERMS);
    for (const [t, list] of all.slice(from, from + BATCH)) store.put({ d: id, t, list, rs: list.map((item) => item.r) } satisfies TermRecord);
    await done(tx);
  }
  return { id, title, entries: grouped.size };
}

/**
 * Интонация слова по кандидатам словарной формы (см. deinflect.ts). Сначала — кандидат,
 * у которого совпало и чтение: 端 (はし) и 箸 (はし) звучат по-разному, а у 端 чтений семь.
 */
export async function lookupPitch(candidates: Array<{ term: string; reading: string }>): Promise<PitchHit | null> {
  const db = await open();
  const dicts = await listPitchDicts();
  if (dicts.length === 0) return null;
  const titles = new Map(dicts.map((dict) => [dict.id, dict.title]));
  const order = dicts.map((dict) => dict.id);
  const store = db.transaction(TERMS).objectStore(TERMS);
  const index = store.index('t');

  const found: Array<{ candidate: { term: string; reading: string }; record: TermRecord }> = [];
  for (const candidate of candidates) {
    const records = (await request(index.getAll(candidate.term))) as TermRecord[];
    if (records.length === 0) continue;
    records.sort((a, b) => order.indexOf(a.d) - order.indexOf(b.d));
    found.push({ candidate, record: records[0]! });
  }
  const hit = (term: string, record: TermRecord, reading: Reading): PitchHit => ({
    dict: titles.get(record.d) ?? '',
    term,
    reading: reading.r,
    accents: reading.n,
  });

  for (const { candidate, record } of found) {
    const exact = candidate.reading ? record.list.find((item) => item.r === candidate.reading) : undefined;
    if (exact) return hit(candidate.term, record, exact);
  }
  // Чтение не совпало ни у кого: берём ближайшую форму, но только если чтение у неё одно —
  // иначе это гадание (端: はし, はた, たん…), и лучше не показывать ничего.
  const first = found[0];
  if (first) return first.record.list.length === 1 ? hit(first.candidate.term, first.record, first.record.list[0]!) : null;

  // Слово каной, а словарь знает его только в кандзи: きっと — это 屹度 и 急度, ありがとう —
  // 有難う. Ищем по чтению; берём, только если все такие слова звучат одинаково —
  // はし (箸, 橋, 端) так не угадать.
  //
  // И только если по чтению нашлась ровно одна из форм: かいている даёт и かいて, и かく,
  // а かいて — это 買い手. Две разные формы значат, что мы не знаем, какое это слово.
  const matches: Array<{ term: string; record: TermRecord; readings: Reading[] }> = [];
  for (const candidate of candidates) {
    if (!KANA.test(candidate.term)) continue;
    const records = ((await request(store.index('r').getAll(candidate.term))) as TermRecord[]).filter(
      (record) => titles.has(record.d),
    );
    const readings = records.flatMap((record) => record.list.filter((item) => item.r === candidate.term));
    if (readings.length > 0) matches.push({ term: candidate.term, record: records[0]!, readings });
  }
  if (matches.length !== 1) return null;
  const { term, record, readings } = matches[0]!;
  const key = (item: Reading): string => [...item.n].sort().join(',');
  if (readings.some((item) => key(item) !== key(readings[0]!))) return null;
  return hit(term, record, readings[0]!);
}

/**
 * Интонация выражения из нескольких слов: 汗をかく — это 汗 (あせ) + を + 掻く (かく).
 * Словари знают слова, а не фразы, поэтому рисунок собирается по словам. Частица
 * между ними звучит высоко после слова 平板 и низко после любого другого.
 *
 * @param words знаменательные слова фразы по порядку, в словарной записи (掻く, а не かく).
 * @returns рисунок или null, если хоть одно слово не нашлось или чтение не сложилось.
 */
export async function lookupPhrasePitch(
  reading: string,
  words: Array<{ term: string; reading: string }>,
  find: (word: { term: string; reading: string }) => Promise<PitchHit | null>,
): Promise<PitchPhrase | null> {
  if (words.length === 0 || !KANA.test(reading)) return null;
  const hits = await Promise.all(words.map(find));
  if (hits.some((item) => !item)) return null;
  const pieces: PitchPhrase = [];
  let rest = reading;
  for (const [index, hit] of hits.entries()) {
    const at = rest.indexOf(hit!.reading);
    // Слово должно стоять в чтении фразы, первое — с самого начала; между словами — частицы.
    if (at < 0 || at > 3 || (index === 0 && at > 0)) return null;
    if (at > 0) pieces.push({ text: rest.slice(0, at), accent: null });
    pieces.push({ text: hit!.reading, accent: hit!.accents[0]! });
    rest = rest.slice(at + hit!.reading.length);
  }
  // Хвост после последнего слова допустим только короткий: частица или связка.
  if (rest.length > 3) return null;
  if (rest) pieces.push({ text: rest, accent: null });
  return pieces;
}

/** Фраза по кускам: слово с местом падения или частица (accent: null). */
export type PitchPhrase = Array<{ text: string; accent: number | null }>;

/** Тон пишут катаканой, как в словарях произношения: так он не путается с чтением рядом. */
export const katakana = (text: string): string => text.replace(/[ぁ-ゖ]/g, (char) => String.fromCharCode(char.charCodeAt(0) + 0x60));

/**
 * Отступ сверху и своя высота строки: черта тона вылезает выше строки и без них ложилась
 * прямо на слово, которое в шаблоне стоит строкой выше.
 */
const frame = (html: string): string => `<span style="display:inline-block;margin-top:0.45em;line-height:1.35;">${html}</span>`;

/** Рисунок фразы для Anki: слова — как обычно, частица — высоко после 平板, иначе низко. */
export function phrasePitchHtml(phrase: PitchPhrase): string {
  const line = 'border-top:2px solid currentColor;padding-top:3px;';
  let previous: number | null = null;
  const html = phrase
    .map((piece) => {
      if (piece.accent === null) {
        const high = previous === 0;
        const text = escape(katakana(piece.text));
        return high ? `<span style="${line}">${text}</span>` : text;
      }
      previous = piece.accent;
      return pitchRunsHtml(piece.text, [piece.accent]);
    })
    .join('');
  return frame(html);
}

const KANA = /^[ぁ-ゖァ-ヺー]+$/;

/* ------------------------------- рисунок ------------------------------- */

const SMALL = /[ゃゅょぁぃぅぇぉゎャュョァィゥェォヮ]/;

/** Моры: きゃ — одна мора, っ, ん и ー — отдельные. */
export function morae(reading: string): string[] {
  const out: string[] = [];
  for (const char of reading) {
    if (SMALL.test(char) && out.length > 0) out[out.length - 1] += char;
    else out.push(char);
  }
  return out;
}

/** Высокие ли моры: первая низкая (кроме 頭高), высокие — до места падения включительно. */
export function highs(count: number, accent: number): boolean[] {
  return Array.from({ length: count }, (_, index) => {
    if (accent === 1) return index === 0;
    if (index === 0) return false;
    return accent === 0 || index < accent;
  });
}

export function patternName(count: number, accent: number): string {
  if (accent === 0) return '平板 — тон не падает';
  if (accent === 1) return '頭高 — тон падает после первой моры';
  if (accent >= count) return '尾高 — тон падает на частице после слова';
  return `中高 — тон падает после ${accent}-й моры`;
}

export interface PitchRun {
  text: string;
  high: boolean;
  /** После этого куска тон падает. */
  drop: boolean;
}

/** Чтение, разбитое на куски одной высоты, с местом падения. */
export function pitchRuns(reading: string, accent: number): PitchRun[] {
  const parts = morae(reading);
  const level = highs(parts.length, accent);
  const runs: PitchRun[] = [];
  parts.forEach((mora, index) => {
    const last = runs[runs.length - 1];
    if (last && last.high === level[index] && !last.drop) last.text += mora;
    else runs.push({ text: mora, high: level[index]!, drop: false });
    if (accent > 0 && index === accent - 1) runs[runs.length - 1]!.drop = true;
  });
  return runs;
}

const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * Рисунок для Anki — как в Kaishi: черта над высокими морами, у места падения черта
 * загибается вниз. Только встроенные стили: шаблон заметки может быть любым, CSS из
 * расширения туда не попадёт.
 */
export function pitchHtml(reading: string, accents: number[]): string {
  return frame(pitchRunsHtml(reading, accents));
}

function pitchRunsHtml(reading: string, accents: number[]): string {
  const line = 'border-top:2px solid currentColor;padding-top:3px;';
  return accents
    .slice(0, 3)
    .map((accent) =>
      pitchRuns(reading, accent)
        .map((run) => {
          const text = escape(katakana(run.text));
          if (!run.high) return text;
          const drop = run.drop ? 'border-right:2px solid currentColor;padding-right:1px;margin-right:1px;' : '';
          return `<span style="${line}${drop}">${text}</span>`;
        })
        .join(''),
    )
    .join('<span style="opacity:.5">・</span>');
}
