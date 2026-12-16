"""Сверка имён и выпуск локальной страницы проверки. Сначала обновить composition.py."""
from pathlib import Path
import json,re,html
from collections import Counter
ROOT=Path(__file__).resolve().parents[1]
A=ROOT/'work/kanji-app2'
G=ROOT/'work/gloss/r500'
B=ROOT/'backup/parts-2026-12-14'
D=ROOT/'audit'
def read(p):return json.loads(p.read_text(encoding='utf8'))
def title(n,c):
 k=n['kanji'].get(c,{})
 return k.get('part') or k.get('keyword') or n['parts'].get(c,{}).get('name')
def marks(s):return {w.casefold() for w in re.findall(r'\[\[([^]|]+)',s)}
n=read(A/'names.json'); old=read(B/'kanji-app2/names.json')
stories=read(A/'stories.json');prev=read(B/'kanji-app2/stories.json')
names={c:title(n,c) for c in set(n['parts'])|set(n['kanji'])}
changes={c:(title(old,c),v) for c,v in names.items() if c in stories["components"] and title(old,c) and title(old,c)!=v}
retired={v[0].casefold() for v in changes.values()}-{v.casefold() for v in names.values() if v}
checks={x['c']:x for f in 'abc' for x in read(D/f'names-{f}.json')}
data=[read(G/f'in-{i}.json') for i in '12']
inputs=[x for d in data for x in d['components']]
outs=[read(G/f'out-{i}.json') for i in '12']
draft={k:{c:x for d in outs for c,x in d[k].items()} for k in stories}
assert len(checks)==len(inputs)==300 and set(checks)==set(draft['components'])=={x['c'] for x in inputs}
issues=[];missing=[];loose=[];other=[]
for tag,d in [('panel',stories),('r500',draft)]:
 for k,v in d.items():
  for c,x in v.items():
   stale=marks(str(x))&retired
   if stale:issues.append([tag,c,'old',sorted(stale)])
   if k=='kanji' and x!=prev[k].get(c) and (tag=='panel' or x==stories[k].get(c)):
    if re.findall(r'\{\{([^}|]+)',x['meaning'])!=[n['kanji'][c]['keyword']]:issues.append([tag,c,'key'])
    if '<<' not in x['reading']:issues.append([tag,c,'anchor'])
for x in inputs:
 c=x['c'];s=draft['components'][c]['story']
 if x['name']!=names[c] or stories['components'][c]['story']!=s:issues.append([c,'sync'])
 required={names[c].casefold()}
 for t in x['subparts']:
  key,word=t.split(' ',1)
  if key=='·':loose.append(c);continue
  if names.get(key)!=word:other.append([c,key,word,names.get(key)])
  required.add(word.casefold())
 if required-marks(s):issues.append([c,'subparts',sorted(required-marks(s))])
rows=read(D/'composition.json')['kanji']
for row in rows:
 c=row['kanji']
 if not row['showsFormula']:continue
 req={t['name'].casefold() for t in row['parts'] if not t['loose']}
 for tag,d in [('r500',draft),('panel',stories)]:
  diff=req-marks(d['kanji'][c]['meaning'])
  if diff:missing.append([tag,c,sorted(diff)])
stats={k:sum(prev[k].get(c)!=x for c,x in v.items()) for k,v in stories.items()}
print('changes',len(changes),'panel',stats,'issues',len(issues),issues[:8],'missing',Counter(x[0] for x in missing),'subparts',other[:5],'loose',len(set(loose)))
notes={x['c']:x for x in inputs}
db=read(A/'kanji.json')
def children(node):
 for ch in node['c']:
  if isinstance(ch,dict):yield ch;yield from children(ch)
def paths(node):
 for ch in node['c']:
  if isinstance(ch,str):yield ch
  else:yield from paths(ch)
nodes={c:d['v'] for c,d in db.items() if 'v' in d}
for c,d in sorted(db.items(),key=lambda x:x[1].get('f') or 99999):
 if 'v' in d:
  for ch in children(d['v']):
   for k in ('u','e'):
    if ch.get(k):nodes.setdefault(ch[k],ch)
for k,groups in read(A/'overrides.json').items():
 ps=list(paths(nodes[k]))
 for c,idx in groups.items():nodes.setdefault(c,{'c':[ps[i-1] for i in idx]})
e=html.escape
def cap(w):return w[:1].upper()+w[1:]
def link(j,label,color):
 return f'<button type="button" data-part="{e(j)}" style="color:{color}" title="Открыть · {e(cap(names[j]))}">{label}</button>'
def display(c,s,legend):
 local={names[j].casefold():(j,colors[i%len(colors)]) for i,(j,_) in enumerate(detail[c])} if legend else {}
 def word(m):
  key=m[1].casefold()
  j,color=local.get(key,(c if key==names[c].casefold() else by_name[key],'#a4cbff'))
  return link(j,e(cap(m[2] or m[1])),color)
 return re.sub(r'\[\[([^]|]+)(?:\|([^]]+))?\]\]',word,e(s))
def shape(c):
 return '<svg viewBox="0 0 109 109" aria-label="'+e(c)+'">'+''.join('<path d="'+e(s)+'"/>' for s in paths(nodes[c]))+'</svg>'
pics=json.loads(re.search(r'const IMAGES = (.*?);',(A/'index.html').read_text(encoding='utf8'))[1])
resolved=read(D/'resolved.json')
groups=read(A/'overrides.json')
valid={c for c,m in resolved.items() if m['name']==names[c] and m['story']==stories['components'][c]['story'] and m['subparts']==notes[c]['subparts'] and m['strokes']==groups.get(c) and m['reason'].strip() and c not in loose}
detail=read(D/'detail.json')
colors=['#83b6ff','#ffbf70','#74dfc3','#ef9ffc','#f1e47a']
def diagram(c):
 parts=detail.get(c,[])
 if len(parts)<2 or any(not names.get(j) or j==c for j,_ in parts):return shape(c),''
 absent={names[j].casefold() for j,_ in parts}-marks(stories['components'][c]['story'])
 if absent:raise ValueError((c,'В истории нет подписанной части',absent))
 def draw(focus=None):
  lines=''.join(f'<path stroke="{colors[i%5] if focus in (None,i) else "#41506a"}" d="{e(path)}"/>' for i,(_,group) in enumerate(parts) for path in group)
  return '<svg viewBox="0 0 109 109" aria-label="'+e(names[c])+'">'+lines+'</svg>'
 keys=''.join(link(j,draw(i)+e(cap(names[j])),colors[i%len(colors)]) for i,(j,_) in enumerate(parts))
 variants=[names[j] for j,ps in parts if j in detail and len(ps)!=sum(len(g) for _,g in detail[j])]
 note='<small>В этом знаке иначе выглядит '+e(', '.join(variants))+'.</small>' if variants else ''
 return draw(),'<div class="legend">'+keys+'</div>'+note
visual=read(D/'visual-review.json')
pilot=read(D/'pilot.json')
def meaning(c):
 value=n['kanji'].get(c,{}).get('meaning') or n['kanji'].get(c,{}).get('keyword') or n['parts'].get(c,{}).get('meaning')
 if not value:
  note=n['parts'].get(c,{}).get('formNote')
  return '<div class="meaning">Форма · '+e(note)+'</div>' if note else ''
 syn=n['kanji'].get(c,{}).get('synonyms',[])
 example='<br>Близкие переводы · '+e(', '.join(syn)) if syn else ''
 if c in pilot:
  w=pilot[c]
  example+=f'<br>{e(w["cue"])}<br><a href="practice.html#{c}">{w["word"]} · {w["reading"]} — {w["translation"]}</a>'
 return f'<div class="meaning">Значение кандзи · <strong>{e(value)}</strong>{example}</div>'
uses=read(D/'dependencies.json')['uses']
def more(c):
 if c not in uses:return ''
 return f'<details><summary>Входит в кандзи · {len(uses[c])}</summary>'+ ' '.join(f'<a href="connections.html#{c}/{j}">{j}</a>' for j in uses[c])+'</details>'
def card(c):
 figure,legend=diagram(c)
 x=checks.get(c,{});s=stories['components'][c]['story']
 flag='Проверить' if c in loose or (c in resolved and c not in valid) else 'Изменено' if c in changes else 'Сохранено' if not x and title(old,c) else 'Добавлено' if not x else 'Проверено' if c in valid else 'Проверить' if x.get('decision')!='keep' or c=='攵' else 'Сохранено'
 oldtext='<del>'+e(changes[c][0])+'</del> → ' if c in changes else ''
 affected=' '.join(r['kanji'] for r in rows if r['showsFormula'] and any(t['id']==c for t in r['parts']))
 note='Остались неразмеченные черты. ' if c in loose else ''
 if c in valid:note=resolved[c]['reason']
 if flag=='Проверить':note+=x.get('reason','')
 if c in visual:note=visual[c]
 pic=''
 if c in pics:
  asset=pics[c]
  assert (A/asset).exists(),asset
  pic=f'<img width="84" height="84" alt="{e(names[c])}" loading="lazy" src="../work/kanji-app2/{e(asset)}">'
 return f'<article data-visual="{int(c in visual)}" data-sign="{e(c)}" data-type="{flag}"><header>{figure}{pic}<div><small>{"Проверить образ" if c in visual else flag} · {e(c)} · Образ</small><h2>{oldtext}{e(cap(names[c]))}</h2></div></header>{meaning(c)}{legend}<p>{display(c,s,legend)}</p><aside>{e(note)}</aside>{more(c)}</article>'
order=list(checks)+[c for c in names if c not in checks and c not in old['parts'] and c not in old['kanji'] and c in stories['components']]
extra=set(changes)|{j for g in groups.values() for j in g if j in n['parts'] or n['kanji'].get(j,{}).get('part')}
order+=sorted(extra-set(order))
order.extend(sorted(set(visual)-set(order)))
order.sort(key=lambda c:(c not in changes,c not in loose,checks.get(c,{}).get('decision')=='keep'))
extra_ids={j for v in detail.values() for j,_ in v if names.get(j)}-set(order)
by_name={names[j].casefold():j for j in sorted(extra_ids)+order}
def extra_card(j):
 raw=stories['components'].get(j,{}).get('story') or stories['kanji'].get(j,{}).get('meaning') or n['parts'][j]['why']
 plain=re.sub(r'\[\[([^]]+)\]\]|\{\{([^}]+)\}\}',lambda m:(m[1] or m[2]).split('|')[-1],raw)
 return f'<section data-sign="{e(j)}"><header>{shape(j)}<h2>{e(cap(names[j]))} · {e(j)}</h2></header>{meaning(j)}<p>{e(plain)}</p></section>'
head="""<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Словарь образов</title><style>
*{box-sizing:border-box}body{margin:0 auto;padding:24px;max-width:1450px;background:#101524;color:#eef3ff;font:16px/1.45 system-ui}h1{font-size:28px;margin:0}nav{display:flex;flex-wrap:wrap;gap:8px;position:sticky;top:0;padding:16px 0;background:#101524}input,select{background:#202b40;border:1px solid #576580;color:white;border-radius:8px;padding:10px;font:inherit;min-width:0}input{flex:1}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr));gap:14px}article{padding:18px;border:1px solid #303d59;border-radius:14px;background:#192235}header{display:flex;align-items:center;gap:9px;flex-wrap:wrap}header div{flex:1;min-width:110px}header img{border-radius:10px;background:white;padding:3px;box-sizing:border-box}.meaning{font-size:15px;color:#c5d4eb;margin-top:8px}.meaning strong{color:#fff}svg{width:84px;flex:none;stroke:#679bff;fill:none;stroke-width:5;stroke-linecap:round;stroke-linejoin:round}h2{font-size:19px;margin:3px 0}del,small{color:#aec0da}del{font-weight:400;font-size:15px}aside{font-size:14px;color:#ffdb90}b{color:#86c4ff}footer{font-size:20px;color:#a6bde2;margin-top:8px}.legend{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}.legend button{display:inline-flex;align-items:center;gap:4px;padding:4px 9px 4px 4px;border-radius:9px;background:#101827;font-size:14px}.legend svg{width:44px}nav{z-index:2}button{font:inherit;color:inherit;cursor:pointer;background:transparent;border:0;padding:0}p button{font-weight:700;text-decoration:underline dotted;text-underline-offset:4px}p button:hover{text-decoration-style:solid}.legend button:hover,button:focus-visible{outline:2px solid currentColor;outline-offset:2px}dialog{background:#192235;color:inherit;border:1px solid #53688a;border-radius:18px;padding:20px;width:min(470px,88vw);box-sizing:border-box}dialog::backdrop{background:#060914cc}dialog article{padding:0;border:none}dialog section{display:block}.toolbar{display:flex;justify-content:space-between;margin-bottom:12px}.toolbar button{padding:7px 12px;color:#bcd8ff;background:#101827;border-radius:8px}#back:disabled{visibility:hidden}main.blind article:not(.revealed) :is(header div,header img,.legend,p,aside,footer,.meaning,small){display:none}main.blind article:not(.revealed) header{justify-content:center}main.blind article:not(.revealed) svg{width:128px}main.blind article:not(.revealed) path{stroke:#86b6ff}.reveal{display:none}main.blind .reveal,#blind{display:block;color:#a6ceff;padding:8px 12px;border:1px solid #576580;border-radius:8px}main.blind .reveal{margin:12px auto 0}#blind[aria-pressed=true]{background:#344f78;color:white}a{color:#9edbff}details{font-size:14px;color:#cad8ec;margin-top:8px}summary{cursor:pointer}main.blind article:not(.revealed) details{display:none}</style>
<h1>Словарь образов</h1><a href="practice.html">Тренировка по словам</a> · <a href="connections.html">Все связи</a> · <a href="guide.html">方 · Компас или гид?</a><p>300 проверенных частей и дополнительные формы из разбора. Нажмите на цветное слово в истории или на подпись под знаком, чтобы открыть карточку части. Рядом приведён рисунок, если он подключён к панели. Внизу карточки видны примеры из первой пятисотни.</p><nav><input id="q" placeholder="Знак или название"><select id="f"><option value="">Все части</option><option>Изменено</option><option>Проверить</option><option>Проверено</option><option>Добавлено</option><option>Сохранено</option></select><button id="blind" aria-pressed="false">Без подсказок</button><output id="count"></output></nav><main>"""
tail='</main><template id="extras">'+''.join(extra_card(j) for j in sorted(extra_ids))+'</template>'+"""<dialog aria-label="Образ части"><div class="toolbar"><button id="back">← Назад</button><button id="close">Закрыть ×</button></div><div id="preview"></div></dialog><script>
const grid=document.querySelector('main'),blind=document.querySelector('#blind');
for(const a of grid.children){
 const b=document.createElement('button');b.className='reveal';b.textContent='Показать образ';
 b.onclick=()=>{b.textContent=a.classList.toggle('revealed')?'Скрыть образ':'Показать образ'};a.append(b);
}
blind.onclick=()=>{const on=grid.classList.toggle('blind');blind.setAttribute('aria-pressed',String(on));for(const a of grid.children){a.classList.remove('revealed');a.querySelector('.reveal').textContent='Показать образ'}};
const modal=document.querySelector('dialog'),preview=document.querySelector('#preview'),back=document.querySelector('#back'),stack=[];
const cards=new Map([...document.querySelectorAll('main article'),...document.querySelector('#extras').content.children].map(a=>[a.dataset.sign,a]));
function show(id){
 const copy=cards.get(id).cloneNode(true);copy.hidden=false;copy.querySelector('.reveal')?.remove();
 copy.querySelectorAll('button[data-part]').forEach(b=>{if(b.dataset.part===id)b.replaceWith(Object.assign(document.createElement('b'),{textContent:b.textContent}))});
 preview.replaceChildren(copy);back.disabled=stack.length<2;
 if(!modal.open)modal.showModal();modal.scrollTop=0;document.querySelector('#close').focus()
}
document.addEventListener('click',ev=>{const b=ev.target.closest('button[data-part]');if(b){stack.push(b.dataset.part);show(b.dataset.part)}});
modal.onclose=()=>{stack.length=0;preview.replaceChildren()};
back.onclick=()=>{stack.pop();show(stack.at(-1))};document.querySelector('#close').onclick=()=>modal.close();
</script><script>const q=document.querySelector('#q'), f=document.querySelector('#f');function filter(){let n=0;for(let a of document.querySelectorAll('article')){a.hidden=!!((f.value&&a.dataset.type!==f.value&&!(f.value==="Проверить"&&a.dataset.visual==="1"))||!a.textContent.toLowerCase().includes(q.value.toLowerCase().trim()));if(!a.hidden)n++} document.querySelector('#count').textContent=n}q.oninput=f.onchange=filter;filter()</script></html>"""
(D/'parts.html').write_text(head+''.join(card(c) for c in order)+tail,encoding='utf8')
(D/'parts.json').write_text(json.dumps(dict(visualReview=sorted(visual),resolved=sorted(valid),changes=changes,panelChanges=stats,issues=issues,missing=missing,unknownSubparts=other,looseSubparts=sorted(set(loose)),pending=[c for c in order if 'data-type="Проверить"' in card(c)]),ensure_ascii=False,indent=2),encoding='utf8')
if issues or missing or other:raise SystemExit(1)
