from pathlib import Path
import json,re,shutil
p=Path('kanji-app2/index.html')
b=Path('../backup/parts-2026-12-14')/p
if not b.exists():shutil.copy2(p,b)
s=p.read_text(encoding='utf8')
if 'N.wholeParts?.includes(nodeId)' not in s:
 s=s.replace('function partsOf(node) {','''function partsOf(node) {
  const nodeId = node.u || node.e;
  if (N.wholeParts?.includes(nodeId)) return [{id: nodeId, node, paths: strokes(node)}];
  if (nodeId === '自' && typeof node.c[0] === 'string' && node.c.length === 2 && node.c[1].e === '目')
    return [{id:'丿', paths:[node.c[0]], node:null}, {id:'目', paths:strokes(node.c[1]), node:node.c[1]}];''')
 s=s.replace('const walk = (n) => { for (const c of sub(n)) { const id = c.u || c.e;',"""const walk = (n) => { if (N.wholeParts?.includes(n.u || n.e)) return;
      if ((n.u || n.e) === '自' && !seen.has('丿')) { seen.add('丿'); (USED['丿'] ||= []).push(k); }
      for (const c of sub(n)) { const id = c.u || c.e;""")
 s=s.replace('const splits = (p) => {','const splits = (p) => { if (N.wholeParts?.includes(p.id)) return false;')
 s=s.replace('subp = node ? partsOf(node) : [];','subp = node && !N.wholeParts?.includes(p.id) ? partsOf(node) : [];')
 s=s.replace('const parts = node ? partsOf(node) : [];','const parts = node && !N.wholeParts?.includes(id) ? partsOf(node) : [];')
for c in ('亠','𠂉','干','攵'):
 s=re.sub('"'+c+r'": "img/[^"]+\.webp", ','',s)
p.write_text(s,encoding='utf8')

