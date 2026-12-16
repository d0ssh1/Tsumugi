from pathlib import Path
import json,re
D=Path(__file__).parent
A=D.parent/'work/kanji-app2'
def read(p):return json.loads(p.read_text('utf8'))
n=read(A/'names.json')
k=read(A/'stories.json')['kanji']
def clean(t):
 return re.sub(r'\[\[([^]]+)\]\]|\{\{([^}]+)\}\}|<<([^>]+)>>',lambda m:next(i for i in m.groups() if i).split('|')[-1],t)
pairs=[]
for row in '帰る 替える|値 根|橋 端|紙 髪|花 鼻|織る 折る|河 皮|似る 煮る|裏 浦|塩 潮|潟 肩|鳴く 泣く'.split('|'):
 pair=[]
 for w in row.split():
  c=w[0];x=k[c];r=x['r']
  assert n['readings'][r]['anchor'] in re.findall('<<([^>|]+)',x['reading'])
  pair.append(dict(w=w,r=r,syn=n['kanji'][c].get('synonyms',[]),m=n['kanji'][c]['keyword'],scene=clean(x['meaning']),sound=clean(x['reading'])))
 assert pair[0]['r']==pair[1]['r']
 pairs.append(pair)
page="""<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Одинаковое чтение</title>
<style>body{margin:5vh auto;padding:0 18px;max-width:660px;background:#101624;color:#eef3ff;font:17px/1.5 system-ui}a,small{color:#9fc6ff}h1{font-size:clamp(23px,5vw,32px)}main{background:#19243a;border:1px solid #354560;border-radius:20px;padding:24px}#choices{display:grid;grid-template-columns:1fr 1fr;gap:12px}button{color:inherit;background:#253854;border:1px solid #61799c;border-radius:12px;cursor:pointer;font:inherit;padding:12px}button:focus-visible,button:hover{outline:2px solid #9fc6ff}#choices button{font:clamp(28px,7vw,46px) 'Yu Gothic',sans-serif}button.good{background:#174d46}button.bad{background:#683944}h2{font-size:23px;margin:12px 0 20px}#next{margin-top:16px;background:#3365ab}#result{color:#ffda90}summary{cursor:pointer;color:#a9caff}</style>
<a href="practice.html">← Тренировка</a><h1>Одинаковое чтение, разные знаки</h1>
<p>Выбери слово по смыслу. У обоих вариантов одинаковая запись каной. Высотный акцент может отличаться.</p>
<main><small id="count"></small><h2 id="task"></h2><div id="choices"></div><section aria-live="polite"><p id="result"></p><div id="detail"></div></section><button id="next" hidden>Дальше</button></main>
<script>const pairs=DATA;
const $=id=>document.getElementById(id);
let queue,missed,total,round;
function start(rows){
 queue=rows.slice();missed=[];total=queue.length;
 for(let i=total-1;i>0;i--){let j=Math.floor(Math.random()*(i+1));[queue[i],queue[j]]=[queue[j],queue[i]]}
 draw()
}
function draw(){
 $('choices').replaceChildren();$('result').textContent='';$('detail').replaceChildren();
 $('next').hidden=true
 if(!queue.length){
 $('count').textContent='Раунд завершён';$('task').textContent='Верно с первой попытки — '+(total-missed.length)+' из '+total;
 $('next').hidden=false;$('next').textContent=missed.length?'Повторить ошибки':'Ещё раз';
 $('next').onclick=()=>start(missed.length?missed:pairs.flat());return}
 const x=queue[0],pair=pairs.find(p=>p.includes(x)),y=pair.find(v=>v!==x);
 $('count').textContent='Задание '+(total-queue.length+1)+' из '+total;
 $('task').textContent=x.r+'  ·  '+x.m;
 for(const v of (Math.random()<.5?pair:pair.slice().reverse())){
 let btn=document.createElement('button');btn.lang='ja';btn.textContent=v.w;
 btn.onclick=()=>{
 if(v!==x)missed.push(x);
 for(const b of $('choices').children){b.disabled=true;if(b.textContent===x.w)b.className='good';else if(v!==x)b.className='bad'}
 $('result').textContent=(v===x?'Верно. ':'Запомни разницу. ')+x.w+' — '+x.m+'. '+y.w+' — '+y.m+'.';
 for(const item of [x,y]){
 if(item.syn.length){let alias=document.createElement('p');alias.textContent=item.w+' · '+item.syn.join(', ');$('detail').append(alias)}
 let d=document.createElement('details'),h=document.createElement('summary');h.textContent=item.w+' · '+item.m;d.append(h)
 for(const line of [item.scene,item.sound]){let p=document.createElement('p');p.textContent=line;d.append(p)}
 $('detail').append(d)}
 $('next').textContent='Дальше';$('next').hidden=false;$('next').onclick=()=>{queue.shift();draw()};$('next').focus()
 };$('choices').append(btn)}
}
start(pairs.flat())
</script></html>"""
(D/'pairs.html').write_text(page.replace('DATA',json.dumps(pairs,ensure_ascii=False).replace('<',r'\u003c')),'utf8')
