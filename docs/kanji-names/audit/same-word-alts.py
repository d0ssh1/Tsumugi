"""Убирает из «Также / Ещё бывает» то же слово в другой форме (выход/выходить). Другие значения остаются."""
import json,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
p=Path(__file__).resolve().parent.parent/'work/kanji-app3/names.json';N=json.loads(p.read_text('utf8'))
KEEP={'価':'ценность','酸':'кислый','軟':'мягкий','汽':'паровоз'}
EXTRA='''動 движение;経 проходить;加 прибавлять;病 больной;味 привкус;買 купить;母 мама;走 бег;歌 петь;河 крупная река;航 плыть;葬 хоронить;測 мерить;染 окрашивать;傾 клониться;雇 наём;浦 бухта;預 сдавать на хранение;納 платить;贈 дарить;晴 проясняться;寝 лечь спать;寝 спать;深 углублять;漁 рыболовство;吹 дунуть;泊 ночевать;彩 краски;沈 утонуть;凍 мёрзлый;漏 течь;干 сухой;涙 слеза;粘 быть липким;据 установить;咲 расцветать;庶 простой народ;謡 петь;酔 пьяный;潤 влага;猫 кошка;鼓 бить в барабан;遍 всюду;暁 утренняя заря;謹 почтение;褒 хвалить;訃 известие о смерти;拭 утирать;貼 наклеивать;捻 крутить;捻 скрутить;墾 распахивать целину;逝 скончаться;廉 дешёвый;選 избирать;挑 бросить вызов;冶 выплавлять'''
ex={tuple(x.strip().split(' ',1)) for x in EXTRA.split(';')};seen=set();out=[]
def cp(a,b):
    n=0
    while n<min(len(a),len(b)) and a[n]==b[n]:n+=1
    return n
for c,v in N['kanji'].items():
    k=v['keyword'].lower();keep=[]
    for x in v.get('alt') or []:
        y=x.lower();n=cp(k,y);hit=(c,x) in ex
        if hit:seen.add((c,x))
        if hit or (n>=3 and n>=min(len(k),len(y))-3 and KEEP.get(c)!=x):out.append(f'{c} {k}/{x}')
        else:keep.append(x)
    if 'alt' in v:v['alt']=keep
print(len(out),'знаков',len({o[0] for o in out}),'не нашлось:',ex-seen)
if '--dry' not in sys.argv:p.write_bytes(json.dumps(N,ensure_ascii=False).encode('utf8'))
