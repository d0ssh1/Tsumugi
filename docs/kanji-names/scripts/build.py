import sys; sys.stdout.reconfigure(encoding="utf-8")
import gzip, json, re, sys, collections
import xml.etree.ElementTree as ET
dl, out = sys.argv[1], sys.argv[2]
KVG = '{http://kanjivg.tagaini.net}'

# --- KANJIDIC2 ---
dic = {}
for ch in ET.parse(gzip.open(f'{dl}/kanjidic2.xml.gz')).getroot().iter('character'):
    lit = ch.findtext('literal')
    misc = ch.find('misc')
    grade = misc.findtext('grade'); freq = misc.findtext('freq'); jlpt = misc.findtext('jlpt')
    strokes = misc.findtext('stroke_count')
    rm = ch.find('reading_meaning')
    on, kun, mean = [], [], []
    if rm is not None:
        for g in rm.iter('rmgroup'):
            for r in g.iter('reading'):
                if r.get('r_type') == 'ja_on': on.append(r.text)
                elif r.get('r_type') == 'ja_kun': kun.append(r.text)
            for m in g.iter('meaning'):
                if m.get('m_lang') is None: mean.append(m.text)
    dic[lit] = dict(g=int(grade) if grade else 0, f=int(freq) if freq else 0, j=int(jlpt) if jlpt else 0,
                    s=int(strokes) if strokes else 0, on=on, kun=kun, m=mean)

# --- KanjiVG ---
def node(el):
    n = {}
    name = el.get(KVG+'element') or el.get(KVG+'phon')
    if name: n['e'] = name
    if el.get(KVG+'original'): n['o'] = el.get(KVG+'original')
    if el.get(KVG+'phon') and el.get(KVG+'element') is None: n['ph'] = 1
    kids = []
    for c in el:
        if c.tag == 'g': kids.append(node(c))
        elif c.tag == 'path': kids.append(c.get('d'))
    n['c'] = kids
    return n

vg = {}
for k in ET.parse(gzip.open(f'{dl}/kanjivg.xml.gz')).getroot().iter('kanji'):
    kid = k.get('id')
    if '-' in kid.split('_')[-1]: continue  # варианты начертаний
    g = k.find('g')
    if g is None or not g.get(KVG+'element'): continue
    vg[g.get(KVG+'element')] = node(g)

joyo = {c for c, d in dic.items() if d['g'] in (1,2,3,4,5,6,8)}
print('joyo', len(joyo), 'kvg', len(vg), 'joyo with kvg', len(joyo & set(vg)))

# Частота компонентов: в скольких дзёё-кандзи встречается как группа (не сам кандзи).
cnt = collections.Counter()
def walk(n, top, seen):
    for c in n['c']:
        if isinstance(c, dict):
            e = c.get('e')
            if e and e != top and e not in seen:
                seen.add(e); cnt[e] += 1
            walk(c, top, seen)
for k in joyo & set(vg):
    walk(vg[k], k, set())
json.dump(cnt.most_common(), open(f'{out}/comp-count.json','w',encoding='utf-8'), ensure_ascii=False)
print('components', len(cnt), '>=4:', sum(1 for v in cnt.values() if v>=4), '>=8:', sum(1 for v in cnt.values() if v>=8))
print(' '.join(f'{e}{v}' for e,v in cnt.most_common(60)))

# Нужные кандзи: дзёё + все компоненты, у которых есть своё начертание.
need = set(joyo & set(vg))
stack = list(need)
while stack:
    k = stack.pop()
    def coll(n):
        for c in n['c']:
            if isinstance(c, dict):
                for key in (c.get('e'), c.get('o')):
                    if key and key in vg and key not in need: need.add(key); stack.append(key)
                coll(c)
    coll(vg[k])
data = {}
for k in need:
    d = dic.get(k, {})
    data[k] = dict(v=vg[k], **({kk: d[kk] for kk in ('g','f','j','s','on','kun','m')} if d else {}), n=cnt.get(k,0))
json.dump(data, open(f'{out}/kanji.json','w',encoding='utf-8'), ensure_ascii=False, separators=(',',':'))
import os; print('kanji', len(data), round(os.path.getsize(f'{out}/kanji.json')/1e6,2),'MB')
