import json,re,sys
A='../work/kanji-app3/'
s=json.load(open(A+'stories.json',encoding='utf8'));n=json.load(open(A+'names.json',encoding='utf8'))
for c in sys.argv[1]:
    v=s['kanji'][c];print('\n'+c,n['kanji'][c]['keyword'],'| R',v.get('r'),v.get('reading'),'| more',[(m['r'],m['reading']) for m in v.get('more',[])]);print('  M',v['meaning'])
pat=re.compile(sys.argv[2],re.I)
print('\n=== ПОИСК');
def walk(o,path):
    if isinstance(o,dict):
        for k,v in o.items(): walk(v,path+[k])
    elif isinstance(o,list):
        for i,v in enumerate(o): walk(v,path+[str(i)])
    elif isinstance(o,str) and pat.search(o): print('/'.join(path),'::',o[:330])
walk(s,['S']);walk(n,['N'])
