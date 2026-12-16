# Вход для агента-сказочника: кандзи с разбором, чтениями, якорями; компоненты с формой.
import sys, json; sys.stdout.reconfigure(encoding="utf-8")
gl, app, a, b, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), sys.argv[5]
K = json.load(open(f'{app}/kanji.json', encoding='utf-8')); N = json.load(open(f'{app}/names.json', encoding='utf-8'))
lines = open(f'{gl}/decomp.txt', encoding='utf-8').read().split('\n')[a:b]
kan, need = [], {}
def kata2hira(s): return ''.join(chr(ord(ch) - 0x60) if 'ァ' <= ch <= 'ヶ' else ch for ch in s)
for ln in lines:
    c = ln[0]; d = K[c]; nk = N['kanji'].get(c, {})
    parts = [] if '(цельный)' in ln else [p.strip() for p in ln.split(' = ', 1)[1].split(' | ')[0].split(' + ')]
    for p in parts:
        pc = p.split(' ')[0]
        if pc != '·': need[pc] = p.split(' ', 1)[1]
    on = [{'r': o, 'anchor': N['readings'].get(kata2hira(o), {}).get('anchor')} for o in d.get('on', [])[:3]]
    kan.append({'c': c, 'keyword': nk.get('keyword'), 'part_name': nk.get('part'), 'en': (d.get('m') or [])[:4], 'parts': parts, 'on': on, 'kun': d.get('kun', [])[:4]})
comps = []
for pc, nm in need.items():
    p = N['parts'].get(pc)
    if p: comps.append({'c': pc, 'name': p['name'], 'why': p.get('why', '')})
json.dump({'kanji': kan, 'components': comps}, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print(len(kan), 'кандзи,', len(comps), 'компонентов')
