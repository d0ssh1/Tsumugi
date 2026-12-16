# Сводная таблица всех названий для агента-согласователя.
import sys, json, glob; sys.stdout.reconfigure(encoding="utf-8")
gl, app = sys.argv[1], sys.argv[2]
K = json.load(open(f'{app}/kanji.json', encoding='utf-8'))
N = json.load(open(f'{app}/names.json', encoding='utf-8'))
inc = {x['c']: x for x in json.load(open(f'{gl}/in-components.json', encoding='utf-8'))}
rows = ['# KANJI: c | grade | freq | en | keyword | alt | part']
for c, v in sorted(N['kanji'].items(), key=lambda kv: K.get(kv[0], {}).get('f') or 9999):
    k = K.get(c, {})
    rows.append(' | '.join(map(str, [c, k.get('g', ''), k.get('f') or '-', '; '.join((k.get('m') or [])[:3]), v.get('keyword', ''), v.get('alt', ''), v.get('part', '')])))
rows.append('# PARTS (non-kanji components): c | uses | en | name | why')
for c, v in N['parts'].items():
    i = inc.get(c, {})
    rows.append(' | '.join(map(str, [c, i.get('n', ''), '; '.join((i.get('en') or [])[:2]) if isinstance(i.get('en'), list) else i.get('en', ''), v.get('name', ''), (v.get('why') or '')[:80]])))
open(f'{gl}/table.txt', 'w', encoding='utf-8').write('\n'.join(rows))
print(len(rows))
