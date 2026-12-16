from pathlib import Path
import shutil
p=Path('kanji-app2/index.html')
b=Path('../backup/parts-2026-12-14/second')/p
if not b.exists():shutil.copy2(p,b)
s=p.read_text(encoding='utf8')
start=s.index("  if (nodeId === '自'")
end=s.index('  const out = [];',start)
s=s[:start]+"""  const groups = N.overrides?.[nodeId];
  if (groups) {
    const paths = strokes(node), ids = Object.values(groups).flat();
    if (paths.length === ids.length && new Set(ids).size === paths.length &&
        ids.every(i => Number.isInteger(i) && i >= 1 && i <= paths.length)) {
      return Object.entries(groups).map(([id, indices]) => {
        const part = { id, paths: indices.map(i => paths[i - 1]), node: null };
        // 民 shares the lower edge of 口 and the upper left of 氏.
        // Only the isolated thumbnails repeat these contours, never the main glyph.
        if (nodeId === '民') part.preview = id === '口'
          ? [...part.paths, 'M23,18.75 Q24.5,20 24.2,36.4'] : [paths[1], ...part.paths];
        return part;
      });
    }
  }
"""+s[end:]
s=s.replace("pimg(p.id, p.paths,", "pimg(p.id, p.preview || p.paths,").replace('else draw(p.paths.map','else draw((p.preview || p.paths).map')
s=s.replace("const [k, n, s, ex, wd]","const [k, n, s, ex, wd, ov]").replace("opt('words.json')]);","opt('words.json'), opt('overrides.json')]);").replace("if (n) N = n; EX", "if (n) N = n; N.overrides = ov || {}; EX")
start=s.index('    const walk = (n) => { if (N.wholeParts')
end=s.index('    walk(K[k].v);',start)
s=s[:start]+"""    const add = id => {
      if (!id || id === k || seen.has(id)) return;
      seen.add(id); (USED[id] ||= []).push(k);
    };
    const walk = n => {
      const id = n.u || n.e;
      if (N.wholeParts?.includes(id)) return;
      if (N.overrides?.[id]) {
        for (const p of partsOf(n)) if (!p.loose) {
          add(p.id);
          if (!K[p.id] && !N.samples[p.id]) N.samples[p.id] = { u:p.id, c:p.paths };
        }
      }
      for (const c of sub(n)) {
        const child = c.u || c.e;
        if (N.overrides?.[id] && !Object.hasOwn(N.overrides[id], child)) continue;
        add(child); walk(c);
      }
    };
"""+s[end:]
s=s.replace('function buildIndex() {','function buildIndex() {\n  N.samples = {};').replace('function nodeOf(id) {','function nodeOf(id) {\n  if (N.samples?.[id]) return N.samples[id];')
p.write_text(s,encoding='utf8')
p=Path('../audit/composition.py')
s=p.read_text(encoding='utf8').replace("const N = JSON.parse(fs.readFileSync(namesPath, 'utf8'));","const N = JSON.parse(fs.readFileSync(namesPath, 'utf8'));\nN.overrides = JSON.parse(fs.readFileSync(require('node:path').join(require('node:path').dirname(namesPath), 'overrides.json'), 'utf8'));")
s=s.replace('proposal = RECOMMENDATIONS[char]','proposal = dict(RECOMMENDATIONS[char])\n            actual = json.loads((APP / "overrides.json").read_text(encoding="utf-8")).get(char)\n            if actual:\n                proposal.update(status="в панели", parts=actual)\n                proposal["note"] = "В миниатюрах общие участки повторяются, в основном знаке каждый штрих учтён один раз." if char=="民" else "Состав загружен из overrides.json."')
p.write_text(s,encoding='utf8')
p=Path('kanji-app2/overrides.json')
p.write_text(p.read_text(encoding='utf8').replace('"十":[4,5]','"丄":[4,5]'),encoding='utf8')
