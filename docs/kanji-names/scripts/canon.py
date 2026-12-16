# Закрепляет канонические ключевые слова кандзи поверх ответов агентов.
import sys, json, glob; sys.stdout.reconfigure(encoding="utf-8")
gl = sys.argv[1]
CANON = dict(木='дерево',口='рот',日='солнце',一='один',十='десять',土='почва',目='глаз',大='большой',月='луна',人='человек',手='рука',水='вода',火='огонь',心='сердце',女='женщина',子='ребёнок',山='гора',川='река',田='поле',力='сила',言='слово',糸='нить',金='золото',石='камень',米='рис',竹='бамбук',戸='дверь',門='ворота',雨='дождь',馬='лошадь',鳥='птица',魚='рыба',犬='собака',牛='корова',羊='овца',虫='насекомое',刀='меч',弓='лук',矢='стрела',白='белый',王='король',玉='жемчуг',天='небо',道='путь')
PART = {'一': 'земля', '十': 'крест'}
n = 0
for p in sorted(glob.glob(f'{gl}/out-kanji-*.json')):
    d = json.load(open(p, encoding='utf-8'))
    for x in d:
        c = x['c']
        if c in CANON and x.get('keyword') != CANON[c]:
            print(c, x.get('keyword'), '→', CANON[c]); x['keyword'] = CANON[c]; n += 1
        if c in PART: x['part'] = PART[c]
        elif c in CANON and x.get('part'): print(c, 'part', x['part'], 'убрано'); x.pop('part'); n += 1
    json.dump(d, open(p, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
print('правок', n)
