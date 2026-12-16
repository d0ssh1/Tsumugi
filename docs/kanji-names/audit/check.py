"""Проверка текстов после правок: состав, ключ, якорь, чтение, дубли."""
import json,re,sys
from pathlib import Path
from collections import defaultdict,Counter
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent;A=D.parent/'work/kanji-app3'
import composition;composition.APP=A
from composition import calculate_rows
rd=lambda p:json.loads(p.read_text(encoding='utf8'))
n,s,e,K=[rd(A/f) for f in('names.json','stories.json','examples.json','kanji.json')]
rows,_=calculate_rows(0,99999);bad=defaultdict(list);key=defaultdict(list);nm=defaultdict(list)
H=lambda t:''.join(chr(ord(c)-96) if 'ァ'<=c<='ヶ' else c for c in t).replace('.','').replace('-','')
lab=lambda c:(n['kanji'].get(c,{}).get('part') or n['kanji'].get(c,{}).get('keyword') or n['parts'].get(c,{}).get('name') or '').casefold()
used=set()
for r in rows:
    c=r['kanji'];x=s['kanji'][c];m=x['meaning'];k=n['kanji'][c]['keyword'];key[k.casefold()].append(c)
    marks=[y.casefold() for y in re.findall(r'\[\[([^]|]+)',m)]
    if re.findall(r'\{\{([^}|]+)',m)!=[k]:bad['ключ не ровно один раз'].append(c)
    if r['showsFormula']:
        own=[p['name'].casefold() for p in r['parts']];used|={p['id'] for p in r['parts']}
        if set(own)-set(marks):bad['часть потеряна'].append((c,sorted(set(own)-set(marks))))
        if set(marks)-set(own):bad['чужая часть'].append((c,sorted(set(marks)-set(own))))
    elif marks:bad['части у цельного знака'].append((c,marks))
    valid={H(q) for q in K[c]['on']+K[c]['kun']}|{H(w[5]) for w in e[c]}
    seen=set()
    for t in [x,*x.get('more',[])]:
        if H(t['r']) not in valid:bad['чтения нет у знака'].append((c,t['r']))
        if t['r'] in seen:bad['чтение дважды'].append((c,t['r']))
        seen.add(t['r']);a=re.findall(r'<<([^>|]+)',t['reading'])
        if not a:bad['нет якоря'].append((c,t['r']))
        elif re.search(r'[ぁ-ヺ一-龯]',a[0]):bad['якорь не по-русски'].append((c,a[0]))
        on=H(t['r']) in {H(q) for q in K[c]['on']};want=(n['readings'].get(H(t['r'])) or {}).get('anchor')
        if on and want and want.casefold() not in [q.casefold() for q in a]:bad['он: якорь не из таблицы'].append((c,t['r'],a,want))
        if '('+t['r']+')' not in t['reading']:bad['чтение не в скобках'].append(c)
    for t in(m,*[q['reading'] for q in [x,*x.get('more',[])]]):
        if t.count('[[')!=t.count(']]') or t.count('{{')!=t.count('}}') or t.count('<<')!=t.count('>>'):bad['разметка'].append(c)
for c in used:nm[lab(c)].append(c)
for c,x in s['components'].items():
    if lab(c) and lab(c) not in [y.casefold() for y in re.findall(r'\[\[([^]|]+)',x['story'])]:bad['имя не в истории части'].append((c,lab(c)))
names={lab(c) for c in set(n['parts'])|set(n['kanji'])}
for c,x in s['components'].items():
    z=[y for y in re.findall(r'\[\[([^]|]+)',x['story']) if y.casefold() not in names and y not in [q['name'] for q in n.get('shapeParts',{}).get(c,[])]]
    if z:bad['в истории части старое имя'].append((c,z))
bad['одинаковые ключи']=[(a,b) for a,b in key.items() if len(b)>1];bad['одинаковые имена частей']=[(a,b) for a,b in nm.items() if len(b)>1]
for a,b in bad.items():
    if b:print(a,len(b),b[:40 if '-v' in sys.argv else 8])
print('карточек',len(rows),'сцен чтения',sum(1+len(x.get('more',[])) for x in s['kanji'].values()))
