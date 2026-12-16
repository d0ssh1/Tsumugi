# Убирает из alt слова, которые уже являются чьим-то названием.
import sys, json, glob; sys.stdout.reconfigure(encoding="utf-8")
gl = sys.argv[1]; norm = lambda s: (s or '').strip().lower().replace('ё', 'е')
comps = json.load(open(f'{gl}/out-components.json', encoding='utf-8'))
files = {p: json.load(open(p, encoding='utf-8')) for p in sorted(glob.glob(f'{gl}/out-kanji-*.json'))}
taken = {norm(x['name']) for x in comps}
for d in files.values():
    for x in d: taken.add(norm(x['keyword'])); taken.add(norm(x.get('part')))
n = 0
for d in files.values():
    for x in d:
        a = x.get('alt') or []
        if isinstance(a, str): a = [a]
        b = [s for s in a if norm(s) not in taken and norm(s) != norm(x['keyword'])]
        n += len(a) - len(b)
        if b: x['alt'] = b
        else: x.pop('alt', None)
for p, d in files.items(): json.dump(d, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('убрано alt', n)
