# Сливает stories-*.json в один stories.json для панели и проверяет разметку.
import sys, json, glob, re; sys.stdout.reconfigure(encoding="utf-8")
gl, app = sys.argv[1], sys.argv[2]
N = json.load(open(f'{app}/names.json', encoding='utf-8'))
out = {'components': {}, 'kanji': {}}
for p in ['stories-pilot.json'] + [f'stories-{b}.json' for b in 'abcdefghijk']:
    try: d = json.load(open(f'{gl}/{p}', encoding='utf-8'))
    except FileNotFoundError: continue
    out['components'].update(d.get('components', {})); out['kanji'].update(d.get('kanji', {}))
# Исторические партии не должны откатывать ручную редактуру панели.
# При наличии активной базы из партий добавляются только недостающие записи.
from pathlib import Path
current = Path(app) / "stories.json"
if current.exists():
    active = json.loads(current.read_text(encoding="utf-8"))
    for kind in out:
        out[kind].update(active[kind])
bad = 0
for c, e in out['kanji'].items():
    kw = N['kanji'].get(c, {}).get('keyword')
    for m in re.findall(r'\{\{([^}|]+)', (e.get('meaning') or '') + (e.get('reading') or '')):
        if m != kw: bad += 1; print('kw', c, m, kw)
    if '<<' not in (e.get('reading') or ''): bad += 1; print('anchor', c)
json.dump(out, open(f'{app}/stories.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('кандзи', len(out['kanji']), 'компонентов', len(out['components']), 'ошибок', bad)

