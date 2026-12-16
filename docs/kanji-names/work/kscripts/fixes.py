# Применяет fixes.json к названиям (в памяти или на диске) и печатает оставшиеся конфликты.
# python -I fixes.py <gloss> <fixes.json> [--write]
import sys, json, glob, collections; sys.stdout.reconfigure(encoding="utf-8")
gl, fx = sys.argv[1], sys.argv[2]; write = '--write' in sys.argv
norm = lambda s: (s or '').strip().lower().replace('ё', 'е')
F = json.load(open(fx, encoding='utf-8'))
comps = json.load(open(f'{gl}/out-components.json', encoding='utf-8'))
files = {p: json.load(open(p, encoding='utf-8')) for p in sorted(glob.glob(f'{gl}/out-kanji-*.json'))}
CANON = set('木口日一十土目大月人手水火心女子山川田力言糸金石米竹戸門雨馬鳥魚犬牛羊虫刀弓矢白王玉天道')
bad = []
for x in comps:
    f = F.get('parts', {}).get(x['c'])
    if f: x.update({k: v for k, v in f.items() if k in ('name', 'why', 'confusable')})
for d in files.values():
    for x in d:
        f = F.get('kanji', {}).get(x['c'])
        if not f: continue
        if x['c'] in CANON and 'keyword' in f and f['keyword'] != x['keyword']: bad.append(f'{x["c"]}: каноническое слово менять нельзя'); f.pop('keyword')
        for k in ('keyword', 'alt', 'part'):
            if k in f:
                if f[k] in (None, ''): x.pop(k, None)
                else: x[k] = f[k]
owners = collections.defaultdict(list)
for x in comps: owners[norm(x.get('name'))].append(f'{x["c"]}(часть)')
for d in files.values():
    for x in d:
        owners[norm(x.get('keyword'))].append(f'{x["c"]}(кандзи)')
        if x.get('part') and norm(x['part']) != norm(x.get('keyword')): owners[norm(x['part'])].append(f'{x["c"]}(кандзи-часть)')
dups = {n: o for n, o in owners.items() if n and len(o) > 1}
for b in bad: print('!', b)
print('конфликтов', len(dups))
for n, o in dups.items(): print(' ', n, '←', ' '.join(o))
if write:
    json.dump(comps, open(f'{gl}/out-components.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    for p, d in files.items(): json.dump(d, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print('записано')
