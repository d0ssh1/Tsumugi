# Частотные слова с каждым кандзи (JPDB) и какое чтение кандзи в них звучит.
import sys, json, zipfile, collections; sys.stdout.reconfigure(encoding="utf-8")
zp, app = sys.argv[1], sys.argv[2]
K = json.load(open(f'{app}/kanji.json', encoding='utf-8'))
J = {k for k, v in K.items() if v.get('g') in (1,2,3,4,5,6,8)}
h = lambda s: ''.join(chr(ord(c) - 0x60) if 'ァ' <= c <= 'ヶ' else c for c in s)
DAK = dict(zip('かきくけこさしすせそたちつてとはひふへほ', 'がぎぐげござじずぜぞだぢづでどばびぶべぼ'))
HAN = dict(zip('はひふへほ', 'ぱぴぷぺぽ'))
def variants(r, kind):
    out = {r: kind}
    if r and r[0] in DAK: out.setdefault(DAK[r[0]] + r[1:], kind)
    if r and r[0] in HAN: out.setdefault(HAN[r[0]] + r[1:], kind)
    if len(r) > 1 and r[-1] in 'つちくき': out.setdefault(r[:-1] + 'っ', kind)
    return out
def cands(c):
    d = K[c]; out = {}
    for o in d.get('on', []): out.update({k: v for k, v in variants(h(o), ('on', h(o))).items() if k not in out})
    for k in d.get('kun', []):
        base = k.replace('-', '').split('.')[0]
        if base: out.update({x: v for x, v in variants(base, ('kun', k.replace('-', ''))).items() if x not in out})
    return out
C = {c: cands(c) for c in J}
def align(word, read):
    # Делит чтение слова между символами: кана совпадает с собой, кандзи — со своими чтениями.
    memo = {}
    def go(i, j):
        if i == len(word): return [] if j == len(read) else None
        if (i, j) in memo: return memo[(i, j)]
        ch, res = word[i], None
        if ch not in C:
            if read.startswith(h(ch), j): r = go(i + 1, j + 1); res = None if r is None else [(ch, h(ch), None)] + r
        else:
            for rd, info in sorted(C[ch].items(), key=lambda kv: -len(kv[0])):
                if read.startswith(rd, j):
                    r = go(i + 1, j + len(rd))
                    if r is not None: res = [(ch, rd, info)] + r; break
        memo[(i, j)] = res; return res
    return go(0, 0)
z = zipfile.ZipFile(zp); rows = json.loads(z.read('term_meta_bank_1.json'))
seen, ex = set(), collections.defaultdict(list)
for t, _, m in rows:
    if not isinstance(m, dict) or 'reading' not in m: continue
    f = m['frequency']['value']
    if '㋕' in m['frequency'].get('displayValue', '') or (t, m['reading']) in seen: continue
    seen.add((t, m['reading']))
    ks = [c for c in t if c in J]
    if not ks or len(t) > 6: continue
    a = align(t, m['reading'])
    if not a: continue
    for ch, rd, info in a:
        if info and len(ex[ch]) < 40: ex[ch].append([t, m['reading'], f, rd, info[0], info[1]])
out = {}
for c, lst in ex.items():
    lst.sort(key=lambda x: x[2]); out[c] = lst[:8]
# Preserve reviewed readings and supplementary examples outside the frequency cutoff.
from pathlib import Path
corrections = Path(app) / 'example-overrides.json'
if corrections.exists():
    for c, changes in json.loads(corrections.read_text('utf8')).items():
        group = out.setdefault(c, [])
        for row in changes:
            current = next((i for i in group if i[:2] == row[:2]), None)
            if current is None:
                group.append(row.copy())
            else:
                current[3:] = row[3:]
def exact_kun_forms(out, K):
    # Correct only standalone dictionary entries with matching spelling and kana.
    for c, rows in out.items():
        for row in rows:
            w, y, _, seg, kind, base = row
            if kind != 'kun' or not w.startswith(c):
                continue
            candidates = {u for u in K[c].get('kun', []) if '-' not in u
                          and u.replace('.', '') == y
                          and c + u.partition('.')[2] == w
                          and u.split('.')[0] == seg}
            if len(candidates) == 1:
                row[5] = candidates.pop()

exact_kun_forms(out, K)
json.dump(out, open(f'{app}/examples.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(out), 'кандзи с примерами')
for c in '国日行生休難':
    print(c, [(w, r, rd, k) for w, r, f, rd, k, _ in out.get(c, [])[:6]])
# Словарь слов для панели: слово → чтение и разбивка чтения по символам (топ-40000 по частоте).
W, seen2 = {}, set()
for t, _, m in rows:
    if not isinstance(m, dict) or 'reading' not in m or '㋕' in m['frequency'].get('displayValue', ''): continue
    if t in W or not any(c in J for c in t) or m['frequency']['value'] > 40000: continue
    a = align(t, m['reading'])
    W[t] = [m['reading'], [rd for _, rd, _ in a] if a else None]
json.dump(W, open(f'{app}/words.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print('слов', len(W), W.get('国会'), W.get('難しい'), W.get('日本語'))
