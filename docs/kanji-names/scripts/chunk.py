import sys, json; sys.stdout.reconfigure(encoding="utf-8")
data = json.load(open(sys.argv[1]+'/kanji.json', encoding='utf-8'))
cnt = dict(json.load(open(sys.argv[1]+'/comp-count.json', encoding='utf-8')))
joyo = {k for k,v in data.items() if v.get('g') in (1,2,3,4,5,6,8)}
def strokes(n): return sum(1 if isinstance(c,str) else strokes(c) for c in n['c'])
def unit(name): return name and (name in joyo or cnt.get(name,0) >= 4)
def chunks(n, top=True):
    out = []
    for c in n['c']:
        if isinstance(c, str): out.append('·'); continue
        e = c.get('e')
        if unit(e) and not (top is False and False): out.append(e)
        elif any(isinstance(x, dict) for x in c['c']): out += chunks(c, False)
        else: out.append(e or f'[{strokes(c)}]')
    return out
for k in sys.argv[2]: print(k, ' + '.join(chunks(data[k]['v'])), '  ', data[k].get('m',[])[:2])
