import sys, json, re, collections; sys.stdout.reconfigure(encoding="utf-8")
app, gl = sys.argv[1], sys.argv[2]
data = json.load(open(app+'/kanji.json', encoding='utf-8'))
JOYO = {k for k,v in data.items() if v.get('g') in (1,2,3,4,5,6,8)}
clean = lambda e: re.sub(r'[A-Za-z0-9\-]+$', '', e or '') or None

# Чистим имена в деревьях и пересчитываем частоты компонентов.
def fix(n):
    if 'e' in n:
        e = clean(n['e'])
        if e: n['e'] = e
        else: del n['e']
    for c in n['c']:
        if isinstance(c, dict): fix(c)
for v in data.values(): fix(v['v'])
cnt = collections.Counter(); ex = collections.defaultdict(list)
def walk(n, top, seen):
    for c in n['c']:
        if isinstance(c, dict):
            e = c.get('e')
            if e and e != top and e not in seen: seen.add(e); cnt[e] += 1; ex[e].append(top)
            walk(c, top, seen)
for k in JOYO: walk(data[k]['v'], k, set())
for k, v in data.items(): v['n'] = cnt.get(k, 0)

UNIT = 3
def unit(e): return bool(e) and (e in JOYO or cnt.get(e, 0) >= UNIT)
def chunks(n):
    out = []
    for c in n['c']:
        if isinstance(c, str):
            if out and out[-1] == '·': continue
            out.append('·'); continue
        e = c.get('e')
        if unit(e): out.append(e)
        elif any(isinstance(x, dict) for x in c['c']): out += chunks(c)
        else: out.append(e or '·')
    return out

# Сочетания без имени: одна и та же группа частей (艹+口+夫) в разных кандзи — 漢, 難, 嘆.
def sub(n): return [c for c in n['c'] if isinstance(c, dict)]
sigs = collections.Counter(); signame = collections.defaultdict(collections.Counter); sigex = collections.defaultdict(list)
def sigwalk(n, top, seen):
    for c in sub(n):
        parts = chunks(c) if sub(c) else []
        if len(parts) >= 2 and '·' not in parts and not unit(c.get('e')):
            sig = '+'.join(parts)
            if sig not in seen: seen.add(sig); sigs[sig] += 1; sigex[sig].append(top)
            if c.get('e'): signame[sig][c['e']] += 1
        sigwalk(c, top, seen)
for k in JOYO: sigwalk(data[k]['v'], k, set())
def comboname(sig):
    named = [e for e, _ in signame[sig].most_common() if len(e) == 1]
    return named[0] if named else sig.replace('+', '')
COMBO = {sig: comboname(sig) for sig, n in sigs.items() if n >= UNIT}
# Помечаем узлы: u — единица (именованная частая часть, дзёё-кандзи или сочетание).
def mark(n):
    for c in sub(n):
        parts = chunks(c) if sub(c) else []
        sig = '+'.join(parts)
        if unit(c.get('e')): c['u'] = c['e']
        elif sig in COMBO: c['u'] = COMBO[sig]; c['sig'] = sig
        mark(c)
for v in data.values(): mark(v['v'])
for sig, name in COMBO.items():
    if name not in cnt: cnt[name] = sigs[sig]; ex[name] = sigex[sig]
def chunks2(n):
    out = []
    for c in n['c']:
        if isinstance(c, str):
            if not out or out[-1] != '·': out.append('·')
        elif c.get('u'): out.append(c['u'])
        elif sub(c): out += chunks2(c)
        else: out.append(c.get('e') or '·')
    return out
chunks = chunks2
print('combos:', len(COMBO), ' '.join(f'{v}({k})' for k, v in list(COMBO.items())[:40]))

freq = lambda k: data.get(k, {}).get('f') or 9999
comps = {}
for e, c in cnt.items():
    comps[e] = dict(n=c, ex=sorted(ex[e], key=freq)[:8], en=(data.get(e, {}).get('m') or [])[:3],
                    joyo=e in JOYO, orig=None)
# Варианты: 氵 → 水 и т. п. (kvg:original)
def origs(n):
    for c in n['c']:
        if isinstance(c, dict):
            if c.get('e') and c.get('o') and c['e'] in comps: comps[c['e']]['orig'] = clean(c['o'])
            origs(c)
for v in data.values(): origs(v['v'])

json.dump(data, open(app+'/kanji.json','w',encoding='utf-8'), ensure_ascii=False, separators=(',',':'))
json.dump({e: {'n': v['n'], 'ex': v['ex']} for e, v in comps.items()}, open(app+'/comps.json','w',encoding='utf-8'), ensure_ascii=False, separators=(',',':'))

# Вход для агентов: 1) компоненты (не дзёё-кандзи), 2) дзёё-кандзи пачками.
SIGOF = {name: sig for sig, name in COMBO.items()}
cl = [dict(c=e, n=v['n'], variant_of=v['orig'], en=v['en'], examples=''.join(v['ex']), **({'combo_of': SIGOF[e]} if e in SIGOF else {})) for e, v in sorted(comps.items(), key=lambda x: -x[1]['n']) if not v['joyo']]
# Оны дзёё-кандзи: для постоянных звуковых якорей.
kata2hira = lambda t: ''.join(chr(ord(ch) - 0x60) if 'ァ' <= ch <= 'ヶ' else ch for ch in t)
ons = collections.defaultdict(list)
for k in sorted(JOYO, key=freq):
    for r in data[k].get('on', []):
        ons[kata2hira(r.replace('-', ''))].append(k)
rl = [dict(r=r, n=len(ks), examples=''.join(ks[:6])) for r, ks in sorted(ons.items(), key=lambda x: -len(x[1]))]
json.dump(rl, open(gl+'/in-readings.json','w',encoding='utf-8'), ensure_ascii=False, indent=0)
print('on readings:', len(rl))
json.dump(cl, open(gl+'/in-components.json','w',encoding='utf-8'), ensure_ascii=False, indent=0)
kl = []
for k in sorted(JOYO, key=freq):
    d = data[k]
    kl.append(dict(c=k, en=d.get('m', [])[:4], on=d.get('on', [])[:3], kun=d.get('kun', [])[:3], parts=' + '.join(chunks(d['v'])), used_in=d['n']))
B = 5; size = -(-len(kl)//B)
for i in range(B):
    json.dump(kl[i*size:(i+1)*size], open(f'{gl}/in-kanji-{i+1}.json','w',encoding='utf-8'), ensure_ascii=False, indent=0)
print('components (non-joyo):', len(cl), 'joyo:', len(kl), 'batch', size)
for k in '漢難鬱権職': print(k, ' + '.join(chunks(data[k]['v'])))
