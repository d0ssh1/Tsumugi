"""Истории и чтения партией по частоте: read-batch.py <с> <по> (одобренные и 40 карточек пропущены)"""
import re,sys
sys.argv,a=sys.argv[:1],list(map(int,sys.argv[1:]))
from need import J,s,n
skip=set('日会国大十二中人出時社分月敬記府調完病初在永百屋透湧押本渉次要督功畑暴眠唐衛憧得週捕六騎様法泣装特魔思化品')
for i,c in enumerate(J[a[0]:a[1]],a[0]):
    if c in skip:continue
    x=s['kanji'][c];print(f"{i} {c} {n['kanji'][c]['keyword']} | {x['meaning']}")
    for t in [x,*x.get('more',[])]:print('  ',t['r'],t['reading'])
