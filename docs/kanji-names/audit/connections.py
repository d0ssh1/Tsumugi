"""Rebuild cross-card references using the panel's own split rules."""
from composition import calculate_rows, APP
import json,re,html
from pathlib import Path
from collections import defaultdict, Counter
D=Path(__file__).parent
def read(p): return json.loads(p.read_text(encoding="utf8"))
n=read(APP/'names.json')
s=read(APP/'stories.json')
def label(c):
 k=n['kanji'].get(c,{})
 return k.get('part') or k.get('keyword') or n['parts'].get(c,{}).get('name')
def meaning(c):
 k=n['kanji'].get(c,{})
 return k.get('meaning') or k.get('keyword') or n['parts'].get(c,{}).get('meaning','')
def marks(t):return {w.casefold() for w in re.findall(r'\[\[([^]|]+)',t)}
def plain(t):return re.sub(r'\[\[([^]]+)\]\]|\{\{([^}]+)\}\}|<<([^>]+)>>',lambda m:next(i for i in m.groups() if i).split('|')[-1],t)
rows,_=calculate_rows(0,99999)
assert len(rows)==len(s['kanji'])==2136
links=defaultdict(list)
issues={}
for row in rows:
 c=row['kanji']
 if not row['showsFormula']:continue
 names=marks(s['kanji'][c]['meaning'])
 for p in row['parts']:
  j=p['id']
  if not p['loose'] and j!=c and c not in links[j]:links[j].append(c)
  if p['loose'] or p['name'].casefold() not in names:
   issues.setdefault(c,[]).append('·' if p['loose'] else j)
# A sign cannot serve as its own mnemonic component.
assert not any(c in row and c!='·' for c,row in issues.items())
assert not issues,issues
extra=defaultdict(list)
for c,parts in read(D/'final-check.json')['allShapes'].items():
 # A partial stroke match is not a displayed mnemonic formula.
 if any(j=='·' for j,_ in parts):continue
 for j,_ in parts:
  if j!='·' and j!=c and j in n['parts']|n['kanji'] and c not in extra[j]:extra[j].append(c)

def descendants(c):
 # Only a formula edge reaches a kanji card. Shape edges reach component cards.
 seen={c}
 todo=[c]
 reached=set()
 while todo:
  node=todo.pop()
  children=links.get(node,[])
  reached.update(children)
  for child in children+extra.get(node,[]):
   if child not in seen:
    seen.add(child)
    todo.append(child)
 return sorted(reached-{c})

assert '蒦' in extra['隻'] and set('護獲穫') <= set(descendants('隻'))
pairs=[x for x in read(D/'dictionary.json') if x['image'] and x['meaning']]
conflict=set('丁七与且丗丙乃乍乙九也了予云五亡交亦介以允兌八六共其具再出刑制則勿区千午単卜去又反周咸圭壬夬孝定寅寸小尚尸尺州工己幸幾廿弔必成我才斥旨是曲曽東欠次正毋毎氏求然玄用由申疋矣示系而臣血西要賁辰酉隻非')
direct=set('万丈世丸乗争亥付代会保元兄先全内切利前加勺北半占卯受右合同名固士失委守害容帚干平広府度建弟復思戍支新明最有武死段甘生疑発百監県聿肖能若衣豕走農重間頁高鬲黄')
# A bridge in the story does not approve an illustration. Visual flags still take priority.
conflict.difference_update('東西五七八九乙丙千六又尸丁廿工己欠示卜由酉臣了共且反曲氏予尺午周交介具再刑則申系血要隻与非勿毋丗允定州幸幾弔才斥旨是毎亡区単去孝尚必求然玄乍云亦其咸而辰出制圭賁矣乃疋壬以我成夬')
review=read(D/'visual-review.json')
result={}
for item in pairs:
 c=item['sign'];item['meaning']=meaning(c);item['image']=label(c)
 status='разобрать' if c in conflict or c in review else 'близко' if c in direct or label(c)==meaning(c) else 'через сцену'
 result[c]=dict(image=label(c),meaning=meaning(c),status=status,uses=links.get(c,[]),downstream=descendants(c))
assert len(result)==len(pairs)
assert {'案'}<=set(links['安']) and {'英','映'}<=set(links['央'])
for c in '安央':
 for j in links[c]:assert label(c) in marks(s['kanji'][j]['meaning']),(c,j)
assert 'распродаж' not in str(s).lower()
(D/'meaning-screen.json').write_text(json.dumps(result,ensure_ascii=False,indent=1),'utf8')
(D/'dependencies.json').write_text(json.dumps(dict(uses=links,componentUses=extra,unmatched=issues),ensure_ascii=False,indent=1),'utf8')
print(len(rows),sum(map(len,links.values())),len(issues),Counter(v['status'] for v in result.values()),[(c,len(links[c]),len(descendants(c))) for c in '安央方用中'])

import html
def htmlpage(title,body,js,data):
 return f"""<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>{title}</title>
<style>body{{margin:0 auto;max-width:920px;padding:24px;background:#101624;color:#eef3ff;font:17px/1.5 system-ui}}a{{color:#9edbff}}h1{{font-size:27px}}section,article{{background:#19243a;border:1px solid #354560;border-radius:16px;padding:20px;margin:12px 0}}button,input,select{{color:#edf6ff;background:#253854;border:1px solid #49648b;font:inherit;border-radius:10px;padding:10px;margin:4px;max-width:94%}}button{{cursor:pointer}}button:hover,button:focus{{border-color:#7eeed7}}small,aside{{color:#abbedb}}.big{{font:72px/1.5 'Yu Gothic',sans-serif;color:#95c6ff}}strong{{color:#85ecd4}}.warm{{color:#ffd184}}#play{{text-align:center}}#answer{{text-align:left}}[hidden]{{display:none}}details{{margin-top:8px}}summary{{cursor:pointer}}article a{{display:inline-block;margin:4px 8px 0 0}}p{{margin:8px 0}}nav{{display:flex;gap:14px;flex-wrap:wrap}}</style>
<nav><a href="parts.html">Словарь</a><a href="connections.html">Все связи</a><a href="practice.html">Тренировка</a><a href="pairs.html">Пары</a><a href="guide.html">方 · Компас или гид?</a></nav><h1>{title}</h1>{body}
<script>const data={json.dumps(data,ensure_ascii=False).replace('<',r'\u003c')};
const $=id=>document.getElementById(id);
{js}</script></html>"""
words=read(D/'pilot.json')
for c,x in words.items():
 k=n['kanji'][c];x.update(sign=c,syn=k.get("synonyms",[]),keyword=k['keyword'],meaning=meaning(c),image=k.get('part',''),story=plain(s['kanji'][c]['meaning']),sound=plain(s['kanji'][c]['reading']))
 assert [x['word'],x['reading']] in [a[:2] for a in read(APP/'examples.json')[c]]
H=htmlpage('Вспомнить без подсказки','''<small>Сначала ответьте по памяти. Ответ и историю можно открыть после попытки.</small>
<div><select id="mode"><option>Знак → значение</option><option>Значение → написать знак</option><option>Слово → чтение и перевод</option></select></div>
<section id="play"><aside id="progress"></aside><div id="prompt"></div><button id="show">Сверить ответ</button><div id="answer" hidden></div><div id="rating" hidden><button id="again">Повторить</button><button id="ok">Вспомнил</button></div></section><button id="reset">Начать заново</button>''',"""
let queue,repeat,total;
function start(ids=Object.keys(data)){
 const focus=decodeURIComponent(location.hash.slice(1));
 queue=[...ids];for(let i=queue.length-1;i>0;i--){let j=Math.floor(Math.random()*(i+1));[queue[i],queue[j]]=[queue[j],queue[i]]}
 if(queue.includes(focus)){queue.splice(queue.indexOf(focus),1);queue.unshift(focus)}
 total=queue.length;repeat=[];draw()
}
function draw(){
 $('answer').hidden=$('rating').hidden=true;$('show').hidden=!queue.length
 if(!queue.length){$('progress').textContent='Раунд завершён';$('prompt').textContent='Вспомнили '+(total-repeat.length)+' из '+total+'.';if(repeat.length){let b=document.createElement('button');b.textContent='Повторить '+repeat.join(' ');b.onclick=()=>start(repeat);$('prompt').append(b)}return}
 let x=data[queue[0]],i=$('mode').selectedIndex;
 $('progress').textContent=(total-queue.length+1)+' / '+total;
 $('prompt').innerHTML=i===1?'<h2>'+x.keyword+'</h2><p>Напишите знак на бумаге.</p>':'<div class="big">'+(i===0?x.sign:x.word)+'</div>';
 $('answer').innerHTML='<div class="big">'+x.sign+'</div><strong>Значение · '+x.meaning+'</strong>'+(x.syn.length?'<p>Близкие переводы · '+x.syn.join(', ')+'</p>':'')+'<p>'+x.word+' 〔'+x.reading+'〕 — '+x.translation+'</p>'+(x.image?'<p class="warm">Образ · '+x.image+'</p>':'')+'<p>'+x.cue+'</p><details><summary>История и подсказка к чтению знака</summary><p>'+x.story+'</p><p>'+x.sound+'</p></details><p><a target="_blank" rel="noopener" href="'+x.source+'">漢字ペディア</a></p>'
}
$('show').onclick=()=>{$('show').hidden=true;$('answer').hidden=$('rating').hidden=false};
$('again').onclick=()=>{repeat.push(queue.shift());draw()};$('ok').onclick=()=>{queue.shift();draw()};$('mode').onchange=$('reset').onclick=()=>start();start()
""",words)
(D/'practice.html').write_text(H,'utf8')
options=read(D/'shape-options.json')
gallery=(D/'parts.html').read_text('utf8')
for sign,opt in options.items():
 assert opt['child'] in links[sign],sign
 header=gallery.split('data-sign="'+sign+'"',1)[1].split('</header>',1)[0]
 opt['paths']=re.findall(r'<path[^>]* d="([^"]+)"',header)
 assert opt['paths'],sign
cards={}
for c in sorted(set(links)|set(extra)|set(result)):
 cards[c]=dict(visual=review.get(c,''),syn=n['kanji'].get(c,{}).get('synonyms',[]),image=label(c) or c,meaning=meaning(c),status=result.get(c,{}).get('status',''),parts=extra.get(c,[]),uses=links.get(c,[]),reach=descendants(c))
H=htmlpage('Как образ работает в других знаках','''<p>Выберите часть, чтобы увидеть связанные истории. Число справа учитывает только прямые связи в формулах кандзи. Оценка сходства со значением предварительная.</p>
<button id="quiz">Узнать знак без подсказки</button>
<button id="exportVotes" hidden>Скачать выбор</button>
<small style="display:block">18 сравнений · Выбор хранится до обновления страницы. Названия в словаре не меняются.</small>
<section id="blind" hidden style="text-align:center">
<small id="progress"></small><div id="symbol" lang="ja" style="font-size:clamp(88px,20vw,150px);line-height:1.35"></div>
<p>Какой образ вы видите? Что означает знак?</p>
<button id="reveal">Открыть ответ</button><div id="solution" hidden></div>
<button id="advance" hidden>Дальше</button> <button id="quit">К карте</button></section>
<div id="browse"><input id="search" placeholder="Знак, образ или значение"><select id="state"><option value="">Все связи</option><option>разобрать</option><option value="visual">Проверить силуэт</option><option>через сцену</option><option>близко</option></select><div id="chosen"></div><div id="results"></div></div>''',"""
const {options,cards,stories,issues,components}=data
const silhouettes=Object.keys(options)
const votes={}
function showShape(c){
 const ns='http://www.w3.org/2000/svg',svg=document.createElementNS(ns,'svg')
 svg.setAttribute('viewBox','0 0 109 109')
 svg.setAttribute('aria-label',c)
 svg.style='width:145px;max-width:100%;display:block;margin:auto;stroke:currentColor;stroke-width:5;stroke-linecap:round;stroke-linejoin:round;fill:none'
 for(const d of options[c].paths){
  const path=document.createElementNS(ns,'path');path.setAttribute('d',d);svg.append(path)
 }
 $('symbol').replaceChildren(svg)
}
function compare(c){
 const opt=options[c],x=cards[c],out=$('solution')
 const add=(tag,str)=>{const el=document.createElement(tag);el.textContent=str;out.append(el);return el}
 add('h3',c+' · '+x.meaning)
 add('p','Сейчас · '+x.image)
 add('p',components[c]||stories[c]?.[1]||'')
 add('p','Вариант · '+opt.title).className='warm'
 add('p',opt.scene)
 add('h3','Проверка в '+opt.child+' · '+stories[opt.child][0])
 add('p',stories[opt.child][1])
 add('p',opt.test).className='warm'
 add('p',opt.check)
 const choices=add('div','')
 const buttons=['Оставить','Вариант','Искать ещё'].map(label=>{
  const btn=document.createElement('button');choices.append(btn)
  btn.textContent=label
  btn.onclick=()=>{votes[c]=label;paint()}
  return btn
 })
 function paint(){
  buttons.forEach(btn=>{const on=btn.textContent===votes[c];btn.setAttribute('aria-pressed',String(on));btn.style.outline=on?'2px solid currentColor':''})
  $('exportVotes').hidden=!Object.keys(votes).length
 }
 paint()
}
$('exportVotes').onclick=()=>{
 const rows=Object.entries(votes).map(([c,v])=>[c,cards[c].image,options[c].title,v].join(' — '))
 const a=document.createElement('a')
 a.href=URL.createObjectURL(new Blob([rows.join(String.fromCharCode(10))],{type:'text/plain;charset=utf-8'}))
 a.download='tsumugi-choices.txt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000)
}
let cursor=0
function question(){
 $('progress').textContent=(cursor+1)+' / '+silhouettes.length
 showShape(silhouettes[cursor])
 $('solution').replaceChildren()
 $('solution').hidden=$('advance').hidden=true
 $('reveal').hidden=false
 $('reveal').focus();$('blind').scrollIntoView({block:'start'})
}
function leave(){
 $('blind').hidden=true
 $('browse').hidden=$('quiz').hidden=false
 $('quiz').focus()
}
$('quiz').onclick=()=>{
 cursor=0
 $('browse').hidden=$('quiz').hidden=true
 $('blind').hidden=false
 question()
}
$('reveal').onclick=()=>{
 compare(silhouettes[cursor])
 $('solution').hidden=$('advance').hidden=false
 $('reveal').hidden=true
 $('advance').textContent=cursor===silhouettes.length-1?'Завершить':'Дальше'
 $('solution').setAttribute('tabindex','-1');$('solution').focus({preventScroll:true});$('solution').scrollIntoView({block:'nearest'})
}
$('advance').onclick=()=>{if(++cursor===silhouettes.length)leave();else question()}
$('quit').onclick=leave
function screen(){
 const search=$('search').value.toLowerCase().trim()
 const list=Object.keys(cards).filter(c=>(!$('state').value||cards[c].status===$('state').value||($('state').value==='visual'&&cards[c].visual))&&[c,cards[c].image,cards[c].meaning,...cards[c].syn].join(' ').toLowerCase().includes(search)).sort((a,b)=>cards[b].uses.length-cards[a].uses.length)
 $('results').innerHTML=list.map(c=>'<button data-c="'+c+'">'+c+' · '+cards[c].image+' · '+cards[c].uses.length+'</button>').join('')||'Совпадений нет'
}
function select(){
 let [id,child]=decodeURIComponent(location.hash.slice(1)).split('/');
 let x=cards[id];if(!x){$('chosen').replaceChildren();return}
 let title=c=>cards[c]?'<a href="#'+c+'">'+c+'</a>':c
 let item=c=>'<article id="row-'+c+'"><b>'+title(c)+'</b> · '+stories[c][0]+'<p>'+stories[c][1]+'</p>'+(issues[c]?'<small class="warm">Нужна сверка формулы и истории</small>':'')+'</article>'
 $('chosen').innerHTML='<section><h2>'+id+' · Образ «'+x.image+'»</h2>'+(x.meaning?'<strong>Значение · '+x.meaning+'</strong>'+(x.syn.length?'<p>Близкие переводы · '+x.syn.join(', ')+'</p>':''):'<small>Название образа не является переводом</small>')+(stories[id]?'<p><b>Как запомнить значение</b><br>'+stories[id][1]+'</p>':'')+(components[id]?'<p><b>Как узнать часть</b><br>'+components[id]+'</p>':'')+(x.visual?'<p class="warm"><b>Проверить силуэт</b><br>'+x.visual+'</p>':'')+'<p>Кандзи напрямую · '+x.uses.length+' / С учётом вложенных компонентов · '+x.reach.length+'</p>'+(x.parts.length?'<details><summary>Внутри других образов · '+x.parts.length+'</summary>'+x.parts.map(c=>'<p>'+title(c)+' '+(components[c]||'')+'</p>').join('')+'</details>':'')+'<p>'+x.uses.map(c=>'<a href="#'+id+'/'+c+'">'+c+'</a>').join(' · ')+'</p><button id="clear">Закрыть</button></section>'+x.uses.map(item).join('')
 $('clear').onclick=()=>{location.hash=''};($('row-'+child)||$('chosen')).scrollIntoView()
}
$('results').onclick=e=>{if(e.target.dataset.c)location.hash=e.target.dataset.c}
$('search').oninput=screen;$('state').onchange=screen;window.onhashchange=select;screen();select()
""",dict(options=options,cards=cards,stories={c:[n['kanji'][c]['keyword'],plain(x['meaning'])] for c,x in s['kanji'].items()},components={c:plain(x['story']) for c,x in s['components'].items()},issues=issues))
(D/'connections.html').write_text(H,'utf8')


import runpy
runpy.run_path(str(D/'pairs.py'))
