"""Compare a proposed name against every direct child, without changing production cards."""
from pathlib import Path
import html,json,re
D=Path(__file__).parent
A=D.parent/'work/kanji-app2'
def load(p):return json.loads(p.read_text(encoding='utf8'))
n=load(A/'names.json');s=load(A/'stories.json')['kanji']
uses=load(D/'dependencies.json')['uses']['方']
def marks(x):return set(re.findall(r'\[\[([^]|]+)',x))
def display(x):
 return re.sub(r'\[\[(?:[^]|]+\|)?([^]]+)\]\]|\{\{(?:[^}|]+\|)?([^}]+)\}\}|&lt;&lt;(?:[^|&]+\|)?([^&]+)&gt;&gt;',lambda m:'<b>'+next(v for v in m.groups() if v)+'</b>',html.escape(x))
draft={l[0]:l[2:].split('§') for l in (D/'guide-draft.txt').read_text(encoding='utf-8-sig').splitlines() if l}
assert set(draft)==set(uses)|{'方'}
warnings={'施':'Робот помогает представить задумку, но глагол остаётся довольно общим.','族':'Витрина собирает предметы в сцену, но не объясняет, почему это именно племя.','旗':'Перед игрой приходится перечислять реквизит.','傍':'Много участников и предметов.','坊':'Стоит заменить редкое слово «бонза» на «буддийский монах».','紡':'Связь с прядением ясна, подсказка к чтению всё ещё натянута.','肪':'Связь с салом держится на месте действия.','遊':'Ассоль подсказывает только начало чтения.'}
out=['''<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>方 · Проверка образа</title>
<style>body{margin:28px auto;padding:0 20px;max-width:1050px;background:#101624;color:#eef3ff;font:17px/1.5 system-ui}article{padding:18px;margin:12px 0;background:#1a2539;border:1px solid #33425c;border-radius:16px}article div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr));gap:20px}h2{margin:0 0 12px}b,a{color:#97c6ff}section+section b,strong{color:#87e2cc}small{color:#becde5;font-size:15px}aside{color:#ffcf80;margin-top:12px}p{margin:6px 0}label{cursor:pointer}</style>
<a href="connections.html#方">Карта связей</a><h1>方 · Компас или гид?</h1><p>Пробная редакция. В основной версии остаётся компас. Представьте человека в берете. Руки раскинуты, колено согнуто, одна рука указывает, в какую сторону идти. В других знаках это тот же гид.</p>
<label><input type="checkbox" onchange="document.querySelectorAll('article').forEach(a=>a.hidden=this.checked&&!a.querySelector('aside'))"> Только спорные сцены</label>''']
for c in ['方']+uses:
 a,b=draft[c];x=s[c];k=n['kanji'][c]['keyword']
 assert marks(a)==(marks(x['meaning'])-{'компас'})|({'гид'} if c!='方' else set()),(c,marks(a),marks(x['meaning']))
 assert re.findall(r'\{\{([^}|]+)',a)==[k],c
 assert re.search(r'<<([^>|]+)',b)[1]==n['readings'].get(x['r'],{}).get('anchor',re.search(r'<<([^>|]+)',x['reading'])[1]),c
 note='<aside>'+warnings[c]+'</aside>' if c in warnings else ''
 out.append(f'<article><h2>{c} · {k}</h2><div><section>Компас<p>{display(x["meaning"])}</p><small>{display(x["reading"])}</small></section><section><strong>Гид</strong><p>{display(a)}</p><small>{display(b)}</small></section></div>{note}</article>')
(D/'guide.html').write_text(''.join(out),'utf8')
print(len(draft),len(warnings))

