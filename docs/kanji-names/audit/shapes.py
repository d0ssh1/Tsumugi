"""Цветные подсказки к форме: слова объяснения привязаны к своим линиям, отдельными частями они не становятся.
Файл: «знак имя=1,2; имя=3 | история». Пишет names.shapeParts, добавляет знак в wholeShape. shapes.py claude-edits/NN.txt"""
import json,re,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent;A=D.parent/'work/kanji-app3'
raw={f:(A/f).read_text('utf8') for f in('names.json','stories.json')}
n,s=[json.loads(x) for x in raw.values()];M=json.loads((D/'read/partmap.json').read_text('utf8'))
for l in Path(sys.argv[1]).read_text('utf8').splitlines():
    if not l.strip():continue
    head,st=l.split(' | ',1);c,spec=head.split(' ',1)
    ps=[(a.strip(),[int(x) for x in b.split(',')]) for a,b in(y.split('=') for y in spec.split(';'))]
    used=sorted(x for _,b in ps for x in b);total=len(M[c]['strokes'])
    assert used==list(range(1,total+1)),(c,'линии',used,'всего',total)
    for a,_ in ps:assert '[['+a in st,(c,a)
    n.setdefault('shapeParts',{})[c]=[dict(name=a,s=b) for a,b in ps]
    if c not in n['wholeShape']:n['wholeShape'].append(c)
    s['components'][c]['story']=st
for f,d in(('names.json',n),('stories.json',s)):
    ind=None if raw[f].count('\n')<5 else len(re.search(r'\n( *)"',raw[f])[1])
    (A/f).write_text(json.dumps(d,ensure_ascii=False,indent=ind),'utf8')
print(len(n['shapeParts']))
