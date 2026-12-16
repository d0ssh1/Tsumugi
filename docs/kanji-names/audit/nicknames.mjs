// Кандзи, у которых прозвище части расходится со значением: где часть реально видна в составе. node audit/nicknames.mjs
import fs from 'node:fs';
const A = new URL('../work/kanji-app3/', import.meta.url), J = (f) => JSON.parse(fs.readFileSync(new URL(f + '.json', A), 'utf8'));
const h = fs.readFileSync(new URL('index.html', A), 'utf8'), sc = h.slice(h.indexOf('<script>') + 8, h.lastIndexOf('</script>'));
const cut = sc.slice(sc.indexOf('{') + 1, sc.indexOf('навигация внутри панели')).replace(/\/\*[ -]*$/, '');
globalThis.window = globalThis; globalThis.document = { getElementById: () => ({}), querySelector: () => null, addEventListener() {} };
const { partsOf, info, nodeOf, wholeSign, N, S, K, JOYO } = new Function('K0', 'N0', 'S0', 'O', cut + ';K=K0;N=N0;S=S0;N.overrides=O;buildIndex();return {partsOf,info,nodeOf,wholeSign,N,S,K,JOYO}')(J('kanji'), J('names'), J('stories'), J('overrides'));
const use = {};
for (const c of JOYO) for (const p of partsOf(K[c].v)) if (!p.loose && p.id !== c) (use[p.id] ||= []).push(c);
for (const c of Object.keys(S.components)) { const n = nodeOf(c); if (!n || N.wholeParts?.includes(c) || N.wholeShape?.includes(c) || JOYO.includes(c)) continue; const ps = partsOf(n); if (ps.length > 1) for (const p of ps) if (!p.loose) (use[p.id] ||= []).push('~' + c); }
const rows = Object.entries(N.kanji).filter(([, v]) => v.part && v.part !== v.keyword).map(([c, v]) => ({ c, kw: v.keyword, alt: v.alt || [], part: v.part, use: use[c] || [], comp: partsOf(K[c].v).filter((p) => !p.loose && p.id !== c).map((p) => info(p.id).name), story: !!S.components[c] })).sort((a, b) => b.use.length - a.use.length);
console.log(rows.length, 'используются', rows.filter((r) => r.use.length).length);
for (const r of rows) if (r.use.length) console.log(`${r.c} ${r.kw}${r.alt.length ? ',' + r.alt.join(',') : ''} → ${r.part} | ${r.comp.join('+') || 'цел.'} | ${r.use.length}: ${r.use.slice(0, 7).map((u) => u.startsWith('~') ? u + info(u.slice(1)).name : u + N.kanji[u].keyword).join(' ')}`);
console.log('НЕ ВИДНЫ НИ В ОДНОМ СОСТАВЕ:', rows.filter((r) => !r.use.length).map((r) => `${r.c} ${r.kw}→${r.part}`).join('; '));
