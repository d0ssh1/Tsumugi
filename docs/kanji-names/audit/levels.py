"""Предложение порядка изучения: по частоте, но часть-кандзи всегда раньше знака. Пишет audit/levels.json (уровни по 36)."""
import json,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent;sys.path.insert(0,str(D));A=D.parent/'work/kanji-app3'
import composition;composition.APP=A
rows,_=composition.calculate_rows(0,99999)
K=json.loads((A/'kanji.json').read_text('utf8'));P={r['kanji']:[p['id'] for p in r['parts']] if r['showsFormula'] else [] for r in rows}
J=sorted(P,key=lambda c:K[c].get('f') or 9999);old={c:i for i,c in enumerate(J)}
late=[c for c in J if any(old.get(p,-1)>old[c] for p in P[c])]
out=[];seen=set()
def add(c,way=()):
    if c in seen or c in way:return
    for p in P[c]:
        if p in P:add(p,(*way,c))
    if c not in seen:seen.add(c);out.append(c)
for c in J:add(c)
new={c:i for i,c in enumerate(out)};bad=[c for c in out if any(new.get(p,-1)>new[c] for p in P[c])]
L=[out[i:i+36] for i in range(0,len(out),36)]
print('сейчас часть позже знака у',len(late),'→ станет',len(bad),'| уровней',len(L))
up=sorted(out,key=lambda c:new[c]-old[c])
print('сильнее всех поднялись:',' '.join(f'{c}{old[c]+1}→{new[c]+1}' for c in up[:15]))
top=J[:500];print('первые 500 частых знаков пройдены к уровню',max(new[c] for c in top)//36+1,'| сдвиг частых вниз, максимум',max(new[c]-old[c] for c in top))
for i in(0,1,2):print(i+1,''.join(L[i]))
(D/'levels.json').write_text(json.dumps(L,ensure_ascii=False),encoding='utf8')
