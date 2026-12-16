import json,sys,re
sys.stdout.reconfigure(encoding="utf-8")
d=json.load(open(sys.argv[1],encoding='utf-8'));o=json.load(open(sys.argv[2],encoding='utf-8'))
err=[]
for c in d['components']:
    if c['c'] not in o['components']: err.append(('missing comp',c['c']));continue
    s=o['components'][c['c']]['story']
    for x in re.findall(r'\[\[([^\]|]+)',s):
        if x!=c['name']: err.append((c['c'],'bad',x))
for k in d['kanji']:
    e=o['kanji'].get(k['c'])
    if not e: err.append(('missing',k['c']));continue
    names={p.split(' ',1)[1] for p in k['parts']}
    for f in ('meaning','hint','reading'):
        t=e[f]
        for x in re.findall(r'\[\[([^\]|]+)',t):
            if x not in names: err.append((k['c'],f,'part',x))
        for x in re.findall(r'\{\{([^}|]+)',t):
            if x!=k['keyword']: err.append((k['c'],f,'kw',x))
        if '...' in t or '|...' in t: err.append((k['c'],f,'junk'))
    if k['keyword'] not in re.findall(r'\{\{([^}|]+)',e['meaning']): err.append((k['c'],'no kw'))
    if not re.search(r'<<[^>]+>> \([ぁ-ゖー]+\)',e['reading']): err.append((k['c'],'no anchor'))
    if not re.fullmatch(r'[ぁ-ゖー]+',e['r']): err.append((k['c'],'r',e['r']))
print(len(o['kanji']),len(o['components']),err)
