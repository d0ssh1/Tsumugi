"""Сводка «холодного читателя»: до и после. «синоним» — не в списке вариантов, но смысл тот же (разметка вручную)."""
import json,sys
from collections import Counter
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent/'cold'
rd=lambda p:json.loads((D/p).read_text(encoding='utf8'))
b=rd('before/final.json');a=dict(b)
m=rd('after/manual.json')
for c,x in rd('after/result.json').items():a[c]=m.get(c,x['verdict'])
for d,syn in(('recheck','淑'),('proof','借')):
    for c,x in rd(d+'/result.json').items():a[c]=x['verdict'] if x['verdict']!='не совпало' else 'синоним' if c in syn else 'мимо'
K=json.loads((D.parent.parent/'work/kanji-app3/kanji.json').read_text(encoding='utf8'));J=sorted(a,key=lambda c:K[c].get('f') or 9999)
for t,S in(('все 2136',J),('первые 500',J[:500]),('изменённые',[c for c in J if c in rd('after/result.json') or c in rd('proof/result.json')])):
    for q,v in(('до',b),('после',a)):
        C=Counter(v[c] for c in S);print(t,q,*[f'{k} {C[k]} ({C[k]/len(S):.1%})' for k in('точно','среди трёх','синоним','мимо')],sep=' | ')
print('мимо после:',''.join(c for c in J if a[c]=='мимо'))
