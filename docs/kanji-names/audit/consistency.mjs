// Сверка историй с тем, что показывает панель: состав берётся кодом самой панели. node audit/consistency.mjs
import fs from 'node:fs';
process.chdir(import.meta.dirname + '/..'); // пути ниже — от docs/kanji-names, откуда бы ни запускали
const A = new URL('../work/kanji-app3/', import.meta.url), J = (f) => JSON.parse(fs.readFileSync(new URL(f + '.json', A), 'utf8'));
const h = fs.readFileSync(new URL('index.html', A), 'utf8'), sc = h.slice(h.indexOf('<script>') + 8, h.lastIndexOf('</script>'));
const cut = sc.slice(sc.indexOf('{') + 1, sc.indexOf('навигация внутри панели')).replace(/\/\*[ -]*$/, '');
globalThis.window = globalThis; globalThis.document = { getElementById: () => ({}), querySelector: () => null, addEventListener() {} };
const { partsOf, nodeOf, info, wholeSign, USED, N, S, K, JOYO, signMeaning, viewKanji, viewComp, COLORS } = new Function('K0', 'N0', 'S0', 'O', cut + ';K=K0;N=N0;S=S0;N.overrides=O;buildIndex();return {partsOf,nodeOf,info,wholeSign,USED,N,S,K,JOYO,signMeaning,viewKanji,viewComp,COLORS}')(J('kanji'), J('names'), J('stories'), J('overrides'));
const tags = (t) => [...(t || '').matchAll(/\[\[([^\]|]+)/g)].map((m) => m[1]);
const R = { K_miss: [], K_extra: [], K_whole: [], K_color: [], C_miss: [], C_extra: [], C_nomean: [], noStory: [] };
const low = (s) => s.toLowerCase();
for (const c of JOYO) {
  const st = S.kanji[c]?.meaning; if (!st) { R.noStory.push(c); continue; }
  const ps = partsOf(K[c].v), w = ps.length < 2 || wholeSign(ps), shown = ps.filter((p) => !p.loose && p.id !== c).map((p) => info(p.id).name), t = tags(st).map(low);
  const line = `${c} ${info(c).kanjiKw} = ${ps.map((p) => p.loose ? 'черты' + p.paths.length : info(p.id).name + p.id).join('+')}`;
  const miss = shown.filter((n) => !t.includes(low(n))), extra = t.filter((x) => !shown.map(low).includes(x));
  if (w) { if (t.length) R.K_whole.push(`${line} | теги ${t} | ${st}`); continue; }
  if (miss.length) R.K_miss.push(`${line} | нет ${miss} | ${st}`);
  if (extra.length) R.K_extra.push(`${line} | лишнее ${extra} | ${st}`);
  if (ps.some((p) => p.loose)) R.K_color.push(line);
}
for (const id of Object.keys(S.components)) {
  const st = S.components[id].story, node = nodeOf(id), name = info(id).name; if (!USED[id]?.length) continue;
  const ps = node && !N.wholeParts?.includes(id) ? partsOf(node) : [], split = ps.length > 1 && !wholeSign(ps) && !N.wholeShape?.includes(id);
  const shown = N.shapeParts?.[id] ? N.shapeParts[id].map((p) => p.name) : split ? ps.filter((p) => !p.loose).map((p) => info(p.id).name) : [], t = tags(st).map(low);
  const line = `${id} ${name} = ${shown.join('+') || 'целиком'}`;
  const miss = [name, ...shown].filter((n) => !t.includes(low(n))), extra = t.filter((x) => ![name, ...shown].map(low).includes(x));
  if (miss.length) R.C_miss.push(`${line} | нет ${miss} | ${st}`);
  if (extra.length) R.C_extra.push(`${line} | лишнее ${extra} | ${st}`);
  if (K[id] && !signMeaning(id)) R.C_nomean.push(`${id} ${name}: ${(K[id].m || []).slice(0, 4).join('; ')} кун ${(K[id].kun || []).slice(0, 2)} (${USED[id].length})`);
}
console.log(Object.entries(R).map(([k, v]) => k + ' ' + v.length).join(', '), 'из', JOYO.length, 'кандзи');
for (const [k, v] of Object.entries(R)) console.log(`\n## ${k} ${v.length}\n` + v.join('\n'));
if (process.argv[2]) {
  const L = [];
  for (const id of Object.keys(S.components)) { if (!USED[id]?.length) continue;
    const node = nodeOf(id), ps = node && !N.wholeParts?.includes(id) ? partsOf(node) : [], split = ps.length > 1 && !wholeSign(ps) && !N.wholeShape?.includes(id);
    L.push(`${id} ${info(id).name}${signMeaning(id) ? ' (=' + signMeaning(id) + ')' : N.parts[id]?.formNote ? ' [' + N.parts[id].formNote + ']' : ' ??'} ${split ? ps.map((p) => p.loose ? 'черты' : info(p.id).name).join('+') : '—'} | ${S.components[id].story.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, f) => '[' + (f || a) + ']')}`); }
  fs.writeFileSync('audit/read/comps.txt', L.join('\n'));
  fs.writeFileSync('audit/read/keys.txt', JOYO.map((c) => `${c} ${N.kanji[c].keyword}${N.kanji[c].alt?.length ? ',' + N.kanji[c].alt.join(',') : ''}: ${(K[c].m || []).slice(0, 4).join('; ')}`).join('\n'));
}

// Состав частей с номерами черт: нужен тренировке (recall-cards.py), чтобы её цвета совпадали с панелью.
const M = {};
for (const id of Object.keys(S.components)) {
  const node = nodeOf(id), ps = node && !N.wholeParts?.includes(id) ? partsOf(node) : [];
  const all = node ? (function f(n) { return n.c.flatMap((c) => typeof c === 'string' ? [c] : f(c)); })(node) : [];
  M[id] = { strokes: all, parts: N.shapeParts?.[id] ? N.shapeParts[id].map((p) => ({ id: null, name: p.name, s: p.s.map((i) => i - 1) })) : ps.length > 1 && !wholeSign(ps) && !N.wholeShape?.includes(id) ? ps.filter((p) => !p.loose).map((p) => ({ id: p.id, name: info(p.id).name, s: p.paths.map((d) => all.indexOf(d)) })) : [] };
}
fs.mkdirSync('audit/read', { recursive: true }); fs.writeFileSync('audit/read/partmap.json', JSON.stringify(M));

// Готовая разметка карточек: цвет каждой плитки состава должен быть и в большом знаке, и в истории.
const H = { частей: 0, составных: 0, кандзи: 0, составныхКандзи: 0 }, bad = [];
const look = (id, html, main) => {
  const i = html.indexOf('class="formula'), f = i < 0 ? '' : html.slice(i, html.indexOf('class="tile res"', i));
  const tiles = [...f.matchAll(/<button class="tile[^"]*"[^>]*style="--c:([^"]+)"/g)].map((m) => m[1]);
  const g = html.indexOf('id="big"'), big = html.slice(g, html.indexOf('</svg>', g));
  const st = [...big.matchAll(/stroke="([^"]+)"/g)].map((m) => m[1]);
  const mk = [...html.matchAll(/<mark class="p"[^>]*style="--c:([^"]+)"/g)].map((m) => m[1]);
  // Подпись под итоговым знаком состава должна совпадать с заголовком карточки.
  const head = html.match(/class="kw"[^>]*>([^<]+)</)?.[1]?.trim(), res = i < 0 ? null : html.slice(html.indexOf('class="tile res"', i)).match(/<small>([^<]+)</)?.[1]?.trim();
  if (res && res !== head) bad.push(`${id} заголовок «${head}», под знаком «${res}»`);
  if (g < 0 || !st.length) bad.push(id + ' нет большого знака');
  for (const c of tiles) { if (!st.includes(c)) bad.push(`${id} знак без цвета ${c}`); if (main && !mk.includes(c)) bad.push(`${id} история без цвета ${c}`); }
  if (tiles.length && new Set(tiles).size !== tiles.length) bad.push(id + ' цвета частей повторяются');
  if (tiles.length && mk.some((c) => c.includes('blue'))) bad.push(id + ' в истории имя вне состава');
  return tiles.length;
};
for (const id of Object.keys(S.components)) { H.частей++; if (look('часть ' + id, viewComp(id), true)) H.составных++; }
for (const c of JOYO) { H.кандзи++; if (look(c, viewKanji(c), true)) H.составныхКандзи++; }
const RARE = Object.keys(K).filter((c) => !N.kanji[c]?.keyword && S.components[c]?.story); H.редкие = RARE.length;
for (const c of RARE) { const x = viewKanji(c); look('редкий ' + c, x, true); if (x.includes('ещё не готова')) bad.push(c + ' нет истории'); }
console.log('\n## КАРТОЧКИ', JSON.stringify(H), 'ошибок', bad.length, bad.slice(0, 30).join('; '));
