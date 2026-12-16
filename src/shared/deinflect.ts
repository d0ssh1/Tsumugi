/**
 * Словарная форма без нейросети — правилами, как это делает Yomitan.
 *
 * В разборе единица стоит ровно как в предложении: やらなくても, 人が, 行きました.
 * Частотный словарь знает только словарные формы: やる, 人, 行く. Поэтому от формы
 * снимаются окончания спряжения и хвостовые частицы, а все получившиеся варианты
 * проверяются по самому словарю — несуществующие (вроде «やらる») там просто не
 * найдутся. Правила намеренно щедрые: лишний кандидат стоит один запрос к базе,
 * а пропущенный — пустой бейдж.
 */

export interface Candidate {
  term: string;
  reading: string;
  /** Сколько шагов от исходной формы: ближе — надёжнее. */
  steps: number;
}

type Rule = [from: string, to: string];

const GODAN: Array<[a: string, i: string, u: string, e: string, o: string]> = [
  ['わ', 'い', 'う', 'え', 'お'],
  ['か', 'き', 'く', 'け', 'こ'],
  ['が', 'ぎ', 'ぐ', 'げ', 'ご'],
  ['さ', 'し', 'す', 'せ', 'そ'],
  ['た', 'ち', 'つ', 'て', 'と'],
  ['な', 'に', 'ぬ', 'ね', 'の'],
  ['ば', 'び', 'ぶ', 'べ', 'ぼ'],
  ['ま', 'み', 'む', 'め', 'も'],
  ['ら', 'り', 'る', 'れ', 'ろ'],
];

function buildRules(): Rule[] {
  const rules: Rule[] = [];
  const add = (from: string, to: string): void => {
    rules.push([from, to]);
  };

  for (const [a, i, u, e, o] of GODAN) {
    add(`${a}ない`, u); // 書かない
    add(`${a}ず`, u);
    add(`${a}ぬ`, u);
    add(`${i}ます`, u); // 書きます
    add(`${i}たい`, u); // 書きたい
    add(`${i}なさい`, u);
    add(`${i}そう`, u);
    add(`${i}に`, u); // 書きに行く
    add(`${i}ながら`, u);
    add(`${e}ば`, u); // 書けば
    add(`${e}る`, u); // 書ける (возможность)
    add(`${e}`, u); // 書け (повелительное)
    add(`${o}う`, u); // 書こう
    add(`${a}れる`, u); // 書かれる
    add(`${a}せる`, u); // 書かせる
    add(`${a}す`, u); // 書かす
  }
  // Формы на て/た у godan.
  for (const u of ['う', 'つ', 'る']) {
    add('って', u);
    add('った', u);
  }
  for (const u of ['む', 'ぶ', 'ぬ']) {
    add('んで', u);
    add('んだ', u);
  }
  add('いて', 'く');
  add('いた', 'く');
  add('いで', 'ぐ');
  add('いだ', 'ぐ');
  add('して', 'す');
  add('した', 'す');
  add('って', 'く'); // 行って
  add('った', 'く');

  // Ichidan: основа + окончание.
  for (const [from, to] of [
    ['ない', 'る'],
    ['ず', 'る'],
    ['ます', 'る'],
    ['たい', 'る'],
    ['て', 'る'],
    ['た', 'る'],
    ['れば', 'る'],
    ['よう', 'る'],
    ['ろ', 'る'],
    ['よ', 'る'],
    ['られる', 'る'],
    ['させる', 'る'],
    ['なさい', 'る'],
    ['そう', 'る'],
    ['ながら', 'る'],
  ] as const) {
    add(from, to);
  }

  // する и くる.
  for (const [from, to] of [
    ['しない', 'する'],
    ['します', 'する'],
    ['したい', 'する'],
    ['して', 'する'],
    ['した', 'する'],
    ['すれば', 'する'],
    ['しよう', 'する'],
    ['しろ', 'する'],
    ['される', 'する'],
    ['させる', 'する'],
    ['できる', 'する'],
    ['せず', 'する'],
    ['こない', 'くる'],
    ['きます', 'くる'],
    ['きて', 'くる'],
    ['きた', 'くる'],
    ['くれば', 'くる'],
    ['こよう', 'くる'],
    ['こい', 'くる'],
    ['来ない', '来る'],
    ['来ます', '来る'],
    ['来て', '来る'],
    ['来た', '来る'],
  ] as const) {
    add(from, to);
  }

  // Глаголы на する словари частот хранят без する: 検索する → 検索, 勉強できる → 勉強.
  add('する', '');

  // Вежливые формы приводим к ます, дальше сработают правила выше.
  for (const from of ['ました', 'ません', 'ませんでした', 'ましょう', 'まして', 'ませ']) add(from, 'ます');

  // い-прилагательные (и всё, что спрягается как они: ない, たい).
  for (const from of ['くて', 'かった', 'くない', 'ければ', 'く', 'さ', 'そう', 'くても', 'かったら', 'すぎる', 'き']) {
    add(from, 'い');
  }

  // Составные окончания: снимаем до て/た и дальше по правилам.
  for (const [from, to] of [
    ['たら', 'た'],
    ['だら', 'だ'],
    ['たり', 'た'],
    ['だり', 'だ'],
    ['ても', 'て'],
    ['でも', 'で'],
    ['ては', 'て'],
    ['では', 'で'],
    ['ている', 'て'],
    ['でいる', 'で'],
    ['てる', 'て'],
    ['でる', 'で'],
    ['ておく', 'て'],
    ['でおく', 'で'],
    ['とく', 'て'],
    ['どく', 'で'],
    ['てしまう', 'て'],
    ['でしまう', 'で'],
    ['ちゃう', 'て'],
    ['じゃう', 'で'],
    ['てある', 'て'],
    ['てみる', 'て'],
    ['てくる', 'て'],
    ['ていく', 'て'],
    ['てくれる', 'て'],
    ['てもらう', 'て'],
    ['てあげる', 'て'],
    ['なきゃ', 'ない'],
    ['なくちゃ', 'ない'],
  ] as const) {
    add(from, to);
  }
  return rules;
}

const RULES = buildRules();

/** Хвостовые частицы и связка: 人が → 人, 学生です → 学生. Длинные — первыми. */
const TAILS = [
  'でした', 'だった', 'です', 'じゃない', 'ではない', 'だ',
  'から', 'まで', 'より', 'だけ', 'しか', 'こそ', 'さえ', 'など', 'って', 'には', 'では', 'とは', 'へは', 'にも', 'でも', 'とも',
  'が', 'を', 'に', 'は', 'も', 'で', 'と', 'へ', 'の', 'や', 'か', 'ね', 'よ', 'な', 'さ',
].sort((a, b) => b.length - a.length);

const KANA = /^[぀-ヿー]+$/;

/**
 * Кандидаты словарной формы, от самых близких к исходной. Чтение снимается
 * параллельно: окончание у формы и у чтения одно и то же — это кана.
 */
export function candidates(surface: string, reading: string): Candidate[] {
  const start = surface.trim();
  if (!start) return [];
  const startReading = reading.trim() || (KANA.test(start) ? start : '');
  const seen = new Set<string>();
  const out: Candidate[] = [];
  let frontier: Candidate[] = [{ term: start, reading: startReading, steps: 0 }];

  const push = (next: Candidate, into: Candidate[]): void => {
    if (!next.term || seen.has(next.term)) return;
    seen.add(next.term);
    out.push(next);
    into.push(next);
  };
  seen.add(start);
  out.push(frontier[0]!);

  for (let depth = 1; depth <= 4 && frontier.length > 0 && out.length < 300; depth += 1) {
    const next: Candidate[] = [];
    for (const item of frontier) {
      for (const [from, to] of RULES) {
        if (!item.term.endsWith(from)) continue;
        const stem = item.term.slice(0, -from.length);
        // Пустая основа допустима только для целых слов вроде して → する.
        if (!stem && to.length < 2) continue;
        const term = stem + to;
        const readingNext = item.reading.endsWith(from) ? item.reading.slice(0, -from.length) + to : '';
        push({ term, reading: readingNext, steps: depth }, next);
      }
      for (const tail of TAILS) {
        if (!item.term.endsWith(tail) || item.term.length <= tail.length) continue;
        const term = item.term.slice(0, -tail.length);
        const readingNext = item.reading.endsWith(tail) ? item.reading.slice(0, -tail.length) : '';
        push({ term, reading: readingNext, steps: depth }, next);
      }
    }
    frontier = next;
  }
  return out;
}

/**
 * Кандидаты с учётом словарной формы, которую назвала модель.
 *
 * Правила снятия окончаний не знают смысла: у います это и いる, и いむ (忌む), у
 * かえった — 帰る и 変える. Модель знает, какое слово во фразе, но может и ошибиться.
 * Поэтому её форма принимается, только если правила её допускают: совпадает с одним
 * из кандидатов написанием или чтением (かいている → かく, а модель уточнила: 掻く).
 * Тогда она идёт первой; иначе — обычные кандидаты, как будто модель ничего не сказала.
 */
export function candidatesWithLemma(
  surface: string,
  reading: string,
  lemma?: { term?: unknown; reading?: unknown } | null,
): Candidate[] {
  const list = candidates(surface, reading);
  const term = typeof lemma?.term === 'string' ? lemma.term.trim() : '';
  const lemmaReading = typeof lemma?.reading === 'string' ? lemma.reading.trim() : '';
  if (!term || !lemmaReading || !KANA.test(lemmaReading)) return list;
  const allowed = list.some(
    (candidate) =>
      candidate.term === term ||
      candidate.term === lemmaReading ||
      (candidate.reading !== '' && candidate.reading === lemmaReading),
  );
  if (!allowed) return list;
  return [{ term, reading: lemmaReading, steps: 0 }, ...list.filter((candidate) => candidate.term !== term)];
}

/**
 * Окончания, у которых в частотном словаре стоит чужое слово. JPDB не считает
 * вежливое ます отдельным словом, а под «ます» у него — 升 (мерная коробка, 18 782),
 * под «たい» — 鯛 (рыба). Показывать такое число значит врать: частоты у них нет.
 */
export const UNCOUNTED_ENDINGS = new Set([
  'ます', 'ました', 'ません', 'ましょう', 'ませんでした', 'まして', 'ませ',
  'たい', 'たかった', 'たくない', 'たくて',
]);
