# Собирает names.json из ответов агентов и ищет одинаковые названия во всей системе.
import sys, json, os, glob, collections; sys.stdout.reconfigure(encoding="utf-8")
gl, app = sys.argv[1], sys.argv[2]
load = lambda p: json.load(open(p, encoding='utf-8')) if os.path.exists(p) else []
norm = lambda s: (s or '').strip().lower().replace('ё', 'е')
parts = {x['c']: {k: x[k] for k in ('name', 'why', 'confusable') if x.get(k)} for x in load(f'{gl}/out-components.json')}
kanji = {}
for p in sorted(glob.glob(f'{gl}/out-kanji-*.json')):
    for x in load(p): kanji[x['c']] = {k: x[k] for k in ('keyword', 'alt', 'part') if x.get(k)}
readings = {x['r']: {'anchor': x['anchor'], 'why': x.get('why', '')} for x in load(f'{gl}/out-readings.json')}
json.dump({'parts': parts, 'kanji': kanji, 'readings': readings}, open(f'{app}/names.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))

# Конфликты: одно название у разных сущностей (часть ↔ часть, кандзи ↔ кандзи, часть ↔ кандзи).
owners = collections.defaultdict(list)
for c, v in parts.items(): owners[norm(v.get('name'))].append(('часть', c))
for c, v in kanji.items():
    owners[norm(v.get('keyword'))].append(('кандзи', c))
    if v.get('part') and norm(v['part']) != norm(v.get('keyword')): owners[norm(v['part'])].append(('кандзи-часть', c))
dups = {n: o for n, o in owners.items() if n and len(o) > 1}
an = collections.defaultdict(list)
for r, v in readings.items(): an[norm(v['anchor'])].append(r)
adups = {a: rs for a, rs in an.items() if len(rs) > 1}
json.dump({'names': dups, 'anchors': adups}, open(f'{gl}/conflicts.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(f'части {len(parts)}, кандзи {len(kanji)}, чтения {len(readings)}; конфликтов названий {len(dups)}, якорей {len(adups)}')
for n, o in list(dups.items())[:30]: print(' ', n, '←', ' '.join(f'{c}({t})' for t, c in o))
