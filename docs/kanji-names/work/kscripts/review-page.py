import os
R='C:/jp_mnemonic/docs/kanji-names/work/gloss/r500'
import json,re,html
rows=[];comps=[]
for n in (1,2):
    I=json.load(open(f'{R}/in-{n}.json',encoding='utf-8'));O=json.load(open(f'{R}/out-{n}.json',encoding='utf-8'))
    for x in I['kanji']:
        o=O['kanji'].get(x['c'],{});rows.append((x,o,n))
    for x in I['components']:
        comps.append((x,O['components'].get(x['c'],{}),n))
def mk(t):
    t=html.escape(t or '')
    t=re.sub(r'\[\[([^\]|]+?)(?:\|([^\]]+?))?\]\]',lambda m:f'<b class=p>{m.group(2) or m.group(1)}</b>',t)
    t=re.sub(r'\{\{([^}|]+?)(?:\|([^}]+?))?\}\}',lambda m:f'<b class=k>{m.group(2) or m.group(1)}</b>',t)
    t=re.sub(r'&lt;&lt;(.+?)(?:\|(.+?))?&gt;&gt;',lambda m:f'<b class=r>{m.group(2) or m.group(1)}</b>',t)
    return t
H=['''<!DOCTYPE html><html lang=ru><head><meta charset=utf-8><title>Истории кандзи — на проверку</title><meta name=viewport content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:dark;--bg:#12141c;--card:#1a1e2d;--b:#2a3045;--t:#e6e8ef;--m:#8b93a7;--y:#ffd84d;--g:#5ee0c8;--bl:#8fb0ff}
body{margin:0;background:var(--bg);color:var(--t);font:15px/1.55 system-ui,sans-serif}
header{position:sticky;top:0;z-index:2;background:#12141cf2;border-bottom:1px solid var(--b);padding:10px 16px;display:flex;gap:10px;flex-wrap:wrap;align-items:center}
header h1{font-size:16px;margin:0 8px 0 0}input,select,button{background:var(--card);color:var(--t);border:1px solid var(--b);border-radius:8px;padding:6px 10px;font:inherit}
button{cursor:pointer}button.pri{background:var(--y);color:#12141c;border-color:var(--y);font-weight:600}
main{max-width:1100px;margin:0 auto;padding:12px 16px 60px}
.row{display:grid;grid-template-columns:84px 1fr;gap:14px;background:var(--card);border:1px solid var(--b);border-radius:12px;padding:12px 14px;margin:10px 0}
.g{font-size:52px;line-height:1;text-align:center;font-family:"Yu Gothic","Noto Sans JP",sans-serif}.g small{display:block;font-size:11px;color:var(--m);margin-top:6px}
.kw{font-weight:700;font-size:17px}.meta{color:var(--m);font-size:13px}.parts{color:var(--m);font-size:13px;margin:2px 0 6px}
.st{margin:4px 0}.lab{display:inline-block;min-width:64px;color:var(--m);font-size:12px;text-transform:uppercase;letter-spacing:.04em}
b.p{color:var(--g);font-weight:600}b.k{color:var(--y);background:#ffd84d22;padding:0 3px;border-radius:4px}b.r{color:var(--bl)}
.fb{display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;align-items:center}.fb button{padding:3px 10px;font-size:13px}.fb button[aria-pressed=true].ok{background:#2c6e4f;border-color:#2c6e4f}.fb button[aria-pressed=true].bad{background:#8a2f3a;border-color:#8a2f3a}
.fb textarea{flex:1 1 300px;min-height:34px;background:var(--bg);color:var(--t);border:1px solid var(--b);border-radius:8px;padding:6px 8px;font:inherit;font-size:14px;resize:vertical}
.whole{font-size:11px;border:1px solid var(--b);border-radius:6px;padding:0 6px;color:var(--m);margin-left:6px}
h2{margin:28px 0 6px;font-size:18px}
</style></head><body><header><h1>Истории кандзи — на проверку</h1>
<input id=q placeholder="Кандзи или слово" size=14><select id=f><option value="">Все</option><option value=k>Только кандзи</option><option value=c>Только части</option><option value=bad>Помечены «плохо»</option><option value=note>С комментарием</option><option value=none>Без оценки</option></select>
<span class=meta id=cnt></span><button class=pri id=exp>Скопировать отзывы</button></header><main><p class=meta>Цвета: <b class=p>часть</b>, <b class=k>ключ</b>, <b class=r>звуковой якорь</b>. Оценки и комментарии сохраняются в этом браузере. В конце нажми «Скопировать отзывы» и вставь текст мне в чат.</p>
<h2>Кандзи (500, по частоте)</h2>''']
for x,o,n in rows:
    c=x['c']
    H.append(f'''<div class=row data-id="k:{c}" data-t=k data-s="{html.escape(c+' '+(x['keyword'] or '')+' '+' '.join(x['parts']))}"><div class=g>{c}<small>№{x['freq']}</small></div><div>
<div><span class=kw>{html.escape((x['keyword'] or '').capitalize())}</span>{' <span class=whole>цельный</span>' if x['whole'] else ''} <span class=meta>· {html.escape(', '.join(x['en'][:3]))}</span></div>
<div class=parts>{html.escape(' + '.join(p for p in x['parts'] if not p.startswith('·'))) or '—'}</div>
<div class=st><span class=lab>Значение</span> {mk(o.get('meaning'))}</div>
<div class=st><span class=lab>Картинка</span> {mk(o.get('hint'))}</div>
<div class=st><span class=lab>Чтение {html.escape(o.get('r') or '')}</span> {mk(o.get('reading'))}</div>
<div class=fb><button class=ok>Хорошо</button><button class=bad>Плохо</button><textarea placeholder="Что не так / как лучше"></textarea></div></div></div>''')
H.append('<h2>Части (300)</h2>')
from pathlib import Path
lex=json.loads((Path(R).parents[1]/'kanji-app2/names.json').read_text(encoding='utf8'))
def gloss(c):
 k=lex['kanji'].get(c,{});p=lex['parts'].get(c,{})
 val=k.get('meaning') or k.get('keyword') or p.get('meaning')
 if val:return 'Значение кандзи · '+html.escape(val)
 return 'Форма · '+html.escape(p['formNote']) if p.get('formNote') else ''
for x,o,n in comps:
    c=x['c']
    H.append(f'''<div class=row data-id="c:{c}" data-t=c data-s="{html.escape(c+' '+(x['name'] or ''))}"><div class=g>{c}</div><div>
<div>Образ · <span class=kw>{html.escape((x['name'] or '').capitalize())}</span></div><div>{gloss(c)}</div><div class=parts>{html.escape(' + '.join(p for p in x['subparts'] if not p.startswith('·'))) or 'без подчастей'}</div>
<div class=st><span class=lab>Форма</span> {mk(o.get('story'))}</div>
<div class=fb><button class=ok>Хорошо</button><button class=bad>Плохо</button><textarea placeholder="Что не так / как лучше"></textarea></div></div></div>''')
H.append('''</main><script>
const KEY='kanji-review-v1',st=JSON.parse(localStorage.getItem(KEY)||'{}'),save=()=>localStorage.setItem(KEY,JSON.stringify(st));
const rows=[...document.querySelectorAll('.row')];
for(const r of rows){const id=r.dataset.id,s=st[id]||{},[ok,bad]=r.querySelectorAll('.fb button'),ta=r.querySelector('textarea');
 const paint=()=>{ok.setAttribute('aria-pressed',st[id]?.v==='ok');bad.setAttribute('aria-pressed',st[id]?.v==='bad')};
 ta.value=s.n||'';paint();
 ok.onclick=()=>{st[id]={...st[id],v:st[id]?.v==='ok'?'':'ok'};save();paint()};
 bad.onclick=()=>{st[id]={...st[id],v:st[id]?.v==='bad'?'':'bad'};save();paint()};
 ta.oninput=()=>{st[id]={...st[id],n:ta.value};save()};}
const q=document.getElementById('q'),f=document.getElementById('f'),cnt=document.getElementById('cnt');
function filt(){const t=q.value.trim().toLowerCase();let n=0;for(const r of rows){const s=st[r.dataset.id]||{};let v=(!t||r.dataset.s.toLowerCase().includes(t));
 const m=f.value;if(m==='k'||m==='c')v=v&&r.dataset.t===m;if(m==='bad')v=v&&s.v==='bad';if(m==='note')v=v&&!!s.n;if(m==='none')v=v&&!s.v&&!s.n;r.hidden=!v;if(v)n++;}cnt.textContent='Показано: '+n;}
q.oninput=f.onchange=filt;filt();
document.getElementById('exp').onclick=async()=>{const L=[];for(const[id,s]of Object.entries(st)){if(!s.v&&!s.n)continue;L.push(id.slice(2)+' — '+(s.v==='ok'?'хорошо':s.v==='bad'?'плохо':'')+(s.n?': '+s.n:''));}
 const txt=L.join('\\n')||'(отзывов нет)';try{await navigator.clipboard.writeText(txt);alert('Скопировано: '+L.length+' отзывов');}catch{prompt('Скопируй вручную:',txt);}};
</script></body></html>''')
open('C:/jp_mnemonic/docs/kanji-names/review.html','w',encoding='utf-8').write('\n'.join(H));print(len(rows),len(comps))
import shutil;shutil.copy('C:/jp_mnemonic/docs/kanji-names/review.html','C:/jp_mnemonic/docs/kanji-names/work/kanji-app2/review.html')
