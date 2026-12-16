import json,unicodedata
from pathlib import Path
D=Path(__file__).resolve().parent
A=D.parent/'work/kanji-app2'
def read(p):return json.loads(p.read_text(encoding='utf8'))
def norm(t):return ''.join(chr(ord(c)-96) if 'ァ'<=c<='ヶ' else c for c in unicodedata.normalize('NFKC',t) if c not in '.-・')
e=read(A/'examples.json')
k=read(A/'stories.json')['kanji']
assert set(k)==set(e)
issues=[];missing={};words=set()
for c,rows in e.items():
 r=k[c]['r']
 for w,y,rank,segment,kind,base in rows:
  words.add(w)
  if c not in w or not segment or norm(segment) not in norm(y):issues.append([c,w,y,segment])
 if not any(norm(r)==norm(row[5]) for row in rows):
  missing[c]=[r,[row[:2] for row in rows]]
out=dict(entries=sum(map(len,e.values())),words=len(words),cards=len(k),issues=issues,noMatchingBase=missing)
(D/'word-links.json').write_text(json.dumps(out,ensure_ascii=False,indent=1),encoding='utf8')
print(out['entries'],len(words),len(issues),len(missing),list(missing)[:10])
