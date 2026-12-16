"""Заглавная буква у выделенного слова в начале предложения: [[корзина]] → [[корзина|Корзина]]"""
import json,re,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
p=Path(__file__).resolve().parent.parent/'work/kanji-app3/stories.json';s=json.loads(p.read_text('utf8'));n=0
R=re.compile(r'((?:^|[.!?…][»)]?\s+)[«(]?)(\[\[|\{\{|<<)([^\]}>|]+)(?:\|([^\]}>]+))?(\]\]|\}\}|>>)')
def f(t):
    global n
    def g(m):
        global n
        w=m[4] or m[3]
        if not w[0].islower():return m[0]
        n+=1;return f'{m[1]}{m[2]}{m[3]}|{w[0].upper()+w[1:]}{m[5]}'
    return R.sub(g,t or '')
for x in s['kanji'].values():
    for y in [x,*x.get('more',[])]:
        for k in('meaning','reading'):
            if k in y:y[k]=f(y[k])
for x in s['components'].values():
    if x.get('story'):x['story']=f(x['story'])
p.write_text(json.dumps(s,ensure_ascii=False),encoding='utf8');print('исправлено',n)
