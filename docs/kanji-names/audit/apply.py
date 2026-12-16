"""Вносит правки из audit/claude-edits/*.txt. Запуск: apply.py <файл> [--dry]
Строки: 
K 字 новый ключ | alt1, alt2      — ключ и варианты
A 字 alt1, alt2                  — добавить варианты перевода
N 字 новое имя части             — имя части (значение форм в историях не трогает)
M 字 история значения            — C 字 история части
R 字 かな подсказка               — сцена чтения: основная, если то же чтение, иначе в more
D 字 かな                        — сделать это чтение основным (остальные в more)
X かな якорь                     — якорь он-чтения в таблице
"""
import json,re,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent;A=D.parent/'work/kanji-app3'
rd=lambda p:json.loads(p.read_text(encoding='utf8'))
n,s=rd(A/'names.json'),rd(A/'stories.json')
raw={f:(A/f).read_text(encoding='utf8') for f in('names.json','stories.json')}
def main(path,dry):
    cnt={}
    for i,l in enumerate(Path(path).read_text(encoding='utf8').splitlines(),1):
        if not l.strip() or l.startswith('#'):continue
        op,c,rest=l.split(' ',2) if l.count(' ')>1 else (*l.split(' '),'')
        cnt[op]=cnt.get(op,0)+1
        k=n['kanji'].get(c)
        if op=='K':
            key,_,alt=rest.partition('|');old=k['keyword'];k['keyword']=key.strip()
            if alt:k['alt']=[a.strip() for a in alt.split(',') if a.strip()]
            for t in [s['kanji'][c],*s['kanji'][c].get('more',[])]:
                for f in('meaning','reading'):
                    if t.get(f):t[f]=re.sub(r'\{\{'+re.escape(old)+r'(\||\}\})',lambda m:'{{'+key.strip()+m[1],t[f])
        elif op=='A':k['alt']=list(dict.fromkeys([*(k.get('alt') or []),*[a.strip() for a in rest.split(',')]]))
        elif op=='N':
            if k and c not in n['parts']:k['part']=rest
            else:n['parts'][c]['name']=rest;n['parts'][c]['why']=''
        elif op=='M':s['kanji'][c]['meaning']=rest;s['kanji'][c].pop('hint',None)
        elif op=='C':s['components'].setdefault(c,{})['story']=rest
        elif op=='R':
            r,t=rest.split(' ',1);x=s['kanji'][c]
            if x['r']==r:x['reading']=t
            else:
                m=[y for y in x.get('more',[]) if y['r']!=r];x['more']=m+[dict(r=r,reading=t)]
        elif op=='D':
            x=s['kanji'][c];m=x.get('more',[]);new=next(y for y in m if y['r']==rest)
            x['more']=[y for y in m if y is not new]+[dict(r=x['r'],reading=x['reading'])];x['r'],x['reading']=new['r'],new['reading']
        elif op=='X':n['readings'].setdefault(c,{})['anchor']=rest;n['readings'][c]['why']=''
        else:raise SystemExit(f'{i}: {l}')
    print(cnt)
    if not dry:
        for f,d in(('names.json',n),('stories.json',s)):
            ind=None if raw[f].count('\n')<5 else len(re.search(r'\n( *)"',raw[f])[1])
            (A/f).write_text(json.dumps(d,ensure_ascii=False,indent=ind),encoding='utf8')
if __name__=='__main__':main(sys.argv[1],'--dry' in sys.argv)
