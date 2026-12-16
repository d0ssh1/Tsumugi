// Истории частей, которые не называют часть из показанного на карточке состава. node audit/parts-check.mjs [all]
import fs from 'node:fs';
const A = new URL('../work/kanji-app3/', import.meta.url), J = (f) => JSON.parse(fs.readFileSync(new URL(f + '.json', A), 'utf8'));
const h = fs.readFileSync(new URL('index.html', A), 'utf8'), sc = h.slice(h.indexOf('<script>') + 8, h.lastIndexOf('</script>'));
const cut = sc.slice(sc.indexOf('{') + 1, sc.indexOf('навигация внутри панели')).replace(/\/\*[ -]*$/, '');
globalThis.window = globalThis; globalThis.document = { getElementById: () => ({}), querySelector: () => null, addEventListener() {} };
const f = new Function('K0', 'N0', 'S0', 'O', cut + ';K=K0;N=N0;S=S0;N.overrides=O;buildIndex();return {partsOf,nodeOf,info,wholeSign,USED,N,S,K}');
const { partsOf, nodeOf, info, wholeSign, USED, N, S } = f(J('kanji'), J('names'), J('stories'), J('overrides'));
const out = [];
for (const id of Object.keys(S.components)) {
  const node = nodeOf(id), st = S.components[id].story;
  if (!node || !st || N.wholeParts?.includes(id) || N.wholeShape?.includes(id)) continue;
  const ps = partsOf(node); if (ps.length < 2 || wholeSign(ps)) continue;
  const names = ps.filter((p) => !p.loose).map((p) => info(p.id).name);
  const miss = names.filter((n) => !st.includes('[[' + n + ']]') && !st.includes('[[' + n + '|'));
  if (miss.length) out.push([(USED[id] || []).length, miss.length === names.length ? 'НИ ОДНОЙ' : 'часть', id, info(id).name, ps.map((p) => p.loose ? 'черты' : info(p.id).name).join('+'), 'нет: ' + miss.join(','), st]);
}
out.sort((a, b) => b[0] - a[0]);
console.log(out.length, 'из', Object.keys(S.components).length); for (const x of out) console.log(x.join(' | '));
