import json,re,sys
A='../work/kanji-app3/'
s=json.load(open(A+'stories.json',encoding='utf8'));n=json.load(open(A+'names.json',encoding='utf8'))
pm=json.load(open('read/partmap.json',encoding='utf8'))
for c in sys.argv[1]:
    p=n['parts'].get(c,{});k=n['kanji'].get(c,{})
    print('\n#####',c,'| часть:',p.get('name') or k.get('part'),'| ключ:',k.get('keyword'),'| part',json.dumps(p,ensure_ascii=False)[:500], json.dumps(k,ensure_ascii=False))
    print('  whole',c in n.get('wholeParts',[]),c in n.get('wholeShape',[]),'map',json.dumps(pm.get(c),ensure_ascii=False)[:300])
    print('  C:',s['components'].get(c,{}).get('story'));print('  M:',s['kanji'].get(c,{}).get('meaning'))
    for q,v in s['kanji'].items():
        if q!=c and '[['+(p.get('name') or k.get('part') or '~~')+'|' in v.get('meaning','').lower(): print('  ',q,n['kanji'][q]['keyword'],'::',v['meaning'])
    for q,v in s['components'].items():
        if q!=c and '[['+(p.get('name') or k.get('part') or '~~')+'|' in v.get('story','').lower(): print('   часть',q,(n['parts'].get(q) or {}).get('name'),'::',v['story'])
