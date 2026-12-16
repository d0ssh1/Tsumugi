"""Слова-подсказки, совпавшие с именами настоящих частей, и лист для глаз (аргумент: файл html, с какого, сколько)"""
import json,sys
from pathlib import Path
sys.stdout.reconfigure(encoding='utf8')
D=Path(__file__).resolve().parent;A=D.parent/'work/kanji-app3'
N,S=[json.loads((A/f).read_text('utf8')) for f in('names.json','stories.json')]
nm={}
for i in S['components']:
    v=N['kanji'].get(i,{});x=(N['parts'].get(i)or{}).get('name') or v.get('part') or v.get('keyword');nm.setdefault(x,[]).append(i)
for c,p in N['shapeParts'].items():
    for x in p:
        if x['name'] in nm:print(c,x['name'],nm[x['name']],end='; ')
