import json
inp=json.load(open('in-kanji-5.json',encoding='utf8'))
res=set(l.strip() for l in open('reserved-components.txt',encoding='utf8') if l.strip())
res|=set("дерево рот солнце один земля десять крест восемь почва глаз большой луна человек рука вода огонь сердце женщина ребёнок гора река поле сила слово нить золото камень рис бамбук дверь ворота дождь лошадь птица рыба собака корова овца насекомое меч лук стрела белый король жемчуг небо путь".split())
n=lambda s:s.lower().replace('ё','е')
R={n(x) for x in res}
out=[];seen={}
for line,k in zip(open('k5.txt',encoding='utf8').read().strip().split('\n'),inp):
    p=line.split('|');assert p[0]==k['c'],(p[0],k['c'])
    o={'c':p[0],'keyword':p[1],'alt':[a for a in p[2].split(';') if a]}
    if len(p)>3 and p[3]:o['part']=p[3]
    out.append(o)
    for w in [o['keyword']]+([o['part']] if 'part' in o else []):
        if n(w) in seen:print('DUP',w,seen[n(w)],p[0])
        seen[n(w)]=p[0]
        if n(w) in R:print('RES',p[0],w)
print(len(out),len(inp))
json.dump(out,open('out-kanji-5.json','w',encoding='utf8'),ensure_ascii=False,indent=1)
