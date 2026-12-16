"""Тест силуэта: контуры частей без подписи + варианты имён в случайном порядке (3 бланка)."""
import json,random,re
from pathlib import Path
from playwright.sync_api import sync_playwright
D=Path(__file__).resolve().parent;O=D/'silhouette'
g=(D/'parts.html').read_text('utf8')
opt={'小':['крошечный душ','гном с руками в стороны','перьевая ручка'],'寸':['тюбик клея с каплей','водопроводный кран с каплей','линейка с меткой'],
'方':['компас','человек указывает путь','якорь'],'艮':['упрямец: голова задрана, ноги расставлены','сапог','кресло'],'曽':['походный котелок с ручками','старый телевизор с антенной','книжная полка'],
'也':['скорпион с загнутым хвостом','санки','чайник'],'今':['часы с кукушкой','зонт','домик с флюгером'],'充':['фляга','фонтанчик для питья','вешалка'],
'兌':['человек с торчащими усами','человек с поднятыми руками','жук'],'同':['лицо клона в окне','телефон','ворота'],'寅':['рысь с кисточками на ушах','танцор в шляпе','фонарь'],
'次':['человек чихает, летят брызги','человек в очереди','лодка с веслом'],'正':['штанга на подставке','лестница','стул'],'爾':['господин за решёткой','узорная ширма','книжный шкаф'],
'用':['бак','доска объявлений на ножках','кровать'],'亟':['марафонец','лифт','лодка'],'貞':['оракул','ракушка с антенной','сейф на ножках'],'黄':['яичница в шляпе повара','жук-носорог','корзина'],
'古':['надгробие','часовня с крестом','подсвечник'],'弗':['знак доллара','лук со стрелой','арфа'],'責':['плеть','ценник на ракушке','ёлка на подставке'],'衆下':['струи из лейки','бахрома','три лыжника']}
def paths(c):
    h=g.split('data-sign="'+c+'"',1)
    if len(h)<2:return []
    return re.findall(r'<path[^>]* d="([^"]+)"',h[1].split('</header>',1)[0])
K=json.loads((D.parent/'work/kanji-app3/kanji.json').read_text('utf8'))
def st(n):return [y for x in n['c'] for y in ([x] if isinstance(x,str) else st(x))]
ids=list(opt);cells=''
for i,c in enumerate(ids,1):
    p=paths(c) or (st(K[c]['v']) if c in K else [])
    assert p,c
    cells+=f'<div><b>{i}</b><svg viewBox="0 0 109 109">'+''.join(f'<path d="{d}"/>' for d in p)+'</svg></div>'
html='<style>body{margin:0;background:#fff;display:grid;grid-template-columns:repeat(6,190px);font:20px Arial}div{border:1px solid #ccc;padding:6px;text-align:center}svg{width:150px;fill:none;stroke:#111;stroke-width:5;stroke-linecap:round;display:block;margin:auto}</style>'+cells
with sync_playwright() as pw:
    b=pw.chromium.launch(channel='chrome',headless=True);pg=b.new_page(viewport=dict(width=1220,height=860));pg.set_content(html)
    pg.evaluate("document.querySelectorAll('svg').forEach(s=>{const b=s.getBBox(),m=Math.max(b.width,b.height)+16;s.setAttribute('viewBox',`${b.x+b.width/2-m/2} ${b.y+b.height/2-m/2} ${m} ${m}`)})")
    pg.screenshot(path=str(O/'sheet.png'),full_page=True);b.close()
for f in (1,2,3):
    random.seed(f);rows=[]
    for i,c in enumerate(ids,1):
        v=opt[c][:];random.shuffle(v);rows.append(f'{i}. '+' | '.join(v))
    (O/f'form-{f}.txt').write_text('\n'.join(rows),'utf8')
(O/'options.json').write_text(json.dumps(opt,ensure_ascii=False,indent=1),'utf8')
