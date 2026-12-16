# Разбор каждого кандзи на верхние части с русскими названиями (как в артефакте).
import sys, json; sys.stdout.reconfigure(encoding="utf-8")
gl, app = sys.argv[1], sys.argv[2]
K = json.load(open(f'{app}/kanji.json', encoding='utf-8')); N = json.load(open(f'{app}/names.json', encoding='utf-8'))
sub = lambda n: [c for c in n.get('c', []) if isinstance(c, dict)]
def parts(n):
    out = []
    for c in n.get('c', []):
        if isinstance(c, str):
            if not out or out[-1] != '·': out.append('·')
        elif c.get('u'): out.append(c['u'])
        elif sub(c): out += parts(c)
        else: out.append(c.get('e') or '·')
    return out
def name(i):
    k, p = N['kanji'].get(i), N['parts'].get(i)
    return (k and (k.get('part') or k.get('keyword'))) or (p and p['name']) or ('черты' if i == '·' else (K.get(i, {}).get('m') or [i])[0])
J = sorted([k for k in K if K[k].get('g') in (1,2,3,4,5,6,8)], key=lambda k: K[k].get('f') or 9999)
rows = []
for k in J:
    ps = list(dict.fromkeys(p for p in parts(K[k]['v']) if p != k))
    if all(p == '·' for p in ps): ps = []
    kw = N['kanji'].get(k, {}).get('keyword', '?')
    rows.append(f"{k} {kw} = " + (' + '.join(f'{p} {name(p)}' for p in ps) if ps else '(цельный)') + f" | en: {'; '.join((K[k].get('m') or [])[:2])}")
open(f'{gl}/decomp.txt', 'w', encoding='utf-8').write('\n'.join(rows)); print(len(rows)); print('\n'.join(rows[:12]))
