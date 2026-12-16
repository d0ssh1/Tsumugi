import { readZip } from './zip';

/**
 * Частотные словари в формате Yomitan (JPDB, BCCWJ, Innocent Corpus и любые другие).
 *
 * Пользователь импортирует тот же zip, что ставил в Yomitan, — частота берётся из
 * настоящего корпуса, а не угадывается моделью. Данные лежат в IndexedDB расширения:
 * у JPDB около полумиллиона записей, для storage.local это слишком много. Пишет
 * страница настроек, читает фон — у них общее происхождение chrome-extension://.
 */

const DB_NAME = 'tsumugi-freq';
const DICTS = 'dicts';
const TERMS = 'terms';

export interface FreqDict {
  id: number;
  title: string;
  revision: string;
  entries: number;
}

/** Одна запись словаря: частота слова в одном из чтений. */
interface Reading {
  /** Чтение; пусто — словарь не различает чтения. */
  r: string;
  v: number;
  /** Как показать: у JPDB это бывает «1234㋕» — частота написания каной. */
  s: string;
}

interface TermRecord {
  d: number;
  t: string;
  list: Reading[];
}

export interface FreqHit {
  dict: string;
  term: string;
  reading: string;
  value: number;
  display: string;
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
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

export async function listDicts(): Promise<FreqDict[]> {
  const db = await open();
  return request(db.transaction(DICTS).objectStore(DICTS).getAll() as IDBRequest<FreqDict[]>);
}

export async function deleteDict(id: number): Promise<void> {
  const db = await open();
  const tx = db.transaction([DICTS, TERMS], 'readwrite');
  tx.objectStore(DICTS).delete(id);
  tx.objectStore(TERMS).delete(IDBKeyRange.bound([id, ''], [id, '￿']));
  await done(tx);
}

/** Частота из записи term_meta_bank: число, {value, displayValue} или с чтением. */
function parseFreq(data: unknown): Reading | null {
  const value = (raw: unknown): { v: number; s: string } | null => {
    if (typeof raw === 'number') return { v: raw, s: String(raw) };
    if (typeof raw === 'string' && /^\d+/.test(raw)) return { v: parseInt(raw, 10), s: raw };
    if (raw && typeof raw === 'object') {
      const item = raw as { value?: unknown; displayValue?: unknown };
      if (typeof item.value !== 'number') return null;
      return { v: item.value, s: typeof item.displayValue === 'string' ? item.displayValue : String(item.value) };
    }
    return null;
  };
  if (data && typeof data === 'object' && 'frequency' in data) {
    const item = data as { reading?: unknown; frequency?: unknown };
    const parsed = value(item.frequency);
    return parsed ? { r: typeof item.reading === 'string' ? item.reading : '', ...parsed } : null;
  }
  const parsed = value(data);
  return parsed ? { r: '', ...parsed } : null;
}

/**
 * Импорт zip-словаря Yomitan. Берутся только частоты (term_meta_bank, режим freq);
 * словари без них отклоняются, чтобы не завести пустышку.
 */
export async function importDict(
  file: Blob,
  onProgress: (text: string) => void = () => undefined,
): Promise<FreqDict> {
  onProgress('Читаю архив…');
  const entries = readZip(await file.arrayBuffer());
  const index = entries.find((entry) => entry.name === 'index.json');
  if (!index) throw new Error('В архиве нет index.json — это не словарь Yomitan.');
  const meta = JSON.parse(await index.read()) as { title?: string; revision?: string };
  const title = meta.title?.trim() || 'Без названия';

  const banks = entries.filter((entry) => /(^|\/)term_meta_bank_\d+\.json$/.test(entry.name));
  const grouped = new Map<string, Reading[]>();
  for (const [number, bank] of banks.entries()) {
    onProgress(`Разбираю ${number + 1} из ${banks.length}…`);
    const rows = JSON.parse(await bank.read()) as unknown[];
    for (const row of rows) {
      if (!Array.isArray(row) || row[1] !== 'freq' || typeof row[0] !== 'string') continue;
      const reading = parseFreq(row[2]);
      if (!reading) continue;
      const list = grouped.get(row[0]);
      if (list) list.push(reading);
      else grouped.set(row[0], [reading]);
    }
  }
  if (grouped.size === 0) throw new Error('В словаре нет частот. Нужен частотный словарь Yomitan, например JPDB.');

  const db = await open();
  // Тот же словарь, импортированный повторно, заменяет прежний.
  for (const old of (await listDicts()).filter((dict) => dict.title === title)) await deleteDict(old.id);

  const head = db.transaction(DICTS, 'readwrite');
  const id = (await request(
    head.objectStore(DICTS).add({ title, revision: meta.revision ?? '', entries: grouped.size }),
  )) as number;
  await done(head);

  // Пишем пачками: одна огромная транзакция держит всю базу и не показывает прогресс.
  const all = [...grouped.entries()];
  const BATCH = 20_000;
  for (let from = 0; from < all.length; from += BATCH) {
    onProgress(`Сохраняю ${Math.min(all.length, from + BATCH).toLocaleString('ru')} из ${all.length.toLocaleString('ru')}…`);
    const tx = db.transaction(TERMS, 'readwrite');
    const store = tx.objectStore(TERMS);
    for (const [t, list] of all.slice(from, from + BATCH)) store.put({ d: id, t, list } satisfies TermRecord);
    await done(tx);
  }
  return { id, title, revision: meta.revision ?? '', entries: grouped.size };
}

/**
 * Частота слова по списку кандидатов (словарная форма и варианты — см. deinflect.ts).
 * Берётся первый кандидат, который есть в словаре; из чтений — совпавшее с нашим,
 * иначе самое частое. Словари перебираются в порядке импорта.
 */
export async function lookup(candidates: Array<{ term: string; reading: string; steps?: number }>): Promise<FreqHit | null> {
  const hit = await lookupExact(candidates);
  // みたいな, 好きな: JPDB делит такое на основу и な, а «みたいな» целиком у него — редкая
  // отдельная запись (13 788 против 451 у みたい). Частоту слова показывает основа.
  const first = candidates[0]?.term ?? '';
  if (!first.endsWith('な') || first.length < 2) return hit;
  const base = await lookupExact(candidates.filter((candidate) => candidate.term !== first));
  if (base && base.term === first.slice(0, -1) && (!hit || base.value < hit.value)) return base;
  return hit;
}

async function lookupExact(candidates: Array<{ term: string; reading: string; steps?: number }>): Promise<FreqHit | null> {
  const db = await open();
  const dicts = await listDicts();
  if (dicts.length === 0) return null;
  const titles = new Map(dicts.map((dict) => [dict.id, dict.title]));
  const order = dicts.map((dict) => dict.id);
  const index = db.transaction(TERMS).objectStore(TERMS).index('t');

  const found: Array<{ candidate: { term: string; reading: string; steps?: number }; record: TermRecord }> = [];
  for (const candidate of candidates) {
    const records = (await request(index.getAll(candidate.term))) as TermRecord[];
    if (records.length === 0) continue;
    records.sort((a, b) => order.indexOf(a.d) - order.indexOf(b.d));
    found.push({ candidate, record: records[0]! });
  }

  const hit = (
    candidate: { term: string; reading: string },
    record: TermRecord,
    pool: Reading[],
  ): FreqHit => {
    const best = pool.reduce((a, b) => (b.v < a.v ? b : a));
    return { dict: titles.get(record.d) ?? '', term: candidate.term, reading: best.r, value: best.v, display: best.s };
  };

  // Сначала — кандидат, у которого совпало и чтение: 行った с чтением いった — это
  // 行く (いく), а не 行う (おこなう), хотя по написанию подходят оба.
  for (const { candidate, record } of found) {
    if (!candidate.reading) continue;
    const exact = record.list.filter((item) => item.r === candidate.reading);
    if (exact.length > 0) return hit(candidate, record, exact);
  }
  // Иначе — ближайший к исходной форме; из чтений — без чтения или самое частое.
  // Если на том же расстоянии нашлось несколько форм, берём самую частую: у います это
  // и いる, и いむ (忌む) — правила снятия окончаний не знают, какое слово настоящее,
  // а первым в списке стояло редкое いむ.
  const first = found[0];
  if (!first) return null;
  const pick = ({ candidate, record }: (typeof found)[number]): FreqHit => {
    const plain = record.list.filter((item) => !item.r || item.r === candidate.term);
    return hit(candidate, record, plain.length > 0 ? plain : record.list);
  };
  const steps = (candidate: { steps?: number }): number => candidate.steps ?? 0;
  return found
    .filter((item) => steps(item.candidate) === steps(first.candidate))
    .map(pick)
    .reduce((a, b) => (b.value < a.value ? b : a));
}
