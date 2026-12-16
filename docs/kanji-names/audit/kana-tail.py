"""Старые подсказки: хвост «かな · ка·на» → «(かな)» сразу после якоря. Запуск: kana-tail.py [--dry]"""
import json,re,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
A=Path(__file__).resolve().parent.parent/'work/kanji-app3';p=A/'stories.json'
raw=p.read_text(encoding='utf8');s=json.loads(raw);K=r'[ぁ-ヺー]+';n=0;odd=[]
for c,x in s['kanji'].items():
    for y in [x,*x.get('more',[])]:
        t=y['reading'];r=y['r']
        if f'({r})' in t or '>>' not in t:continue
        kt=''.join(chr(ord(a)+96) if 'ぁ'<=a<='ゖ' else a for a in r)
        if f'({kt})' in t:y['reading']=t.replace(f'({kt})',f'({r})',1);n+=1;continue
        t=re.sub(r'(\s[А-Яа-яё]{1,4}(-[а-яё]{1,4})+\.)+\s*('+K+r')?$','',t)
        q=re.sub(r'\s*'+K+r'(\s*·\s*[а-яё·\s-]+)?\.?\s*$','',t).rstrip()
        if re.search(K,q):odd.append((c,r,q))
        q=q.replace('>>',f'>> ({r})',1);y['reading']=q;n+=1
print(n,'правок; посмотреть глазами',len(odd))
for o in odd:print(*o,sep=' | ')
if '--dry' not in sys.argv:p.write_text(json.dumps(s,ensure_ascii=False,indent=None if raw.count('\n')<5 else 1),encoding='utf8')
