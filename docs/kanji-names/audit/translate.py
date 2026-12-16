"""claude-edits/tr-*.txt («слово перевод;») → work/kanji-app3/translations.json; печатает непереведённые слова рядом со сценами (ранг ≤ 5000)."""
import json,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent;sys.path.insert(0,str(D))
from need import groups,home,s,J,e
T={}
for p in sorted((D/'claude-edits').glob('tr-*.txt')):
    for x in p.read_text(encoding='utf8').split(';'):
        if x.strip():
            w,t=x.strip().split(' ',1)
            if w in T and T[w]!=t:print('дважды',w,T[w],'/',t)
            T[w]=t
known={x[0] for v in e.values() for x in v};print('нет среди примеров',[w for w in T if w not in known])
need={}
for c in J:
    g=groups(c)
    for y in [s['kanji'][c],*s['kanji'][c].get('more',[])]:
        h=home(g,y['r'])
        if h and g[h]['rank']<=5000:need[g[h]['w']]=c
print('переводов',len(T),'не хватает',[w for w in need if w not in T])
(D.parent/'work/kanji-app3/translations.json').write_text(json.dumps(T,ensure_ascii=False),encoding='utf8')
