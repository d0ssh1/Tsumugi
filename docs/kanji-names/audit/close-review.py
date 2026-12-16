# Record the decision together with the actual name, decomposition and story.
notes=dict(t.split(' ',1) for t in (D/'decisions.txt').read_text(encoding='utf8').splitlines() if t)
for char in prior['looseSubparts']:
 notes.setdefault(char,reasons[char])
assert set(notes)>=set(prior['pending']),(set(prior['pending'])-notes.keys(),notes.keys()-set(prior['pending']))
indexed={x['c']:x for inp in ins for x in inp['components']}
reviewed={}
for c in prior['pending']:
 entry=indexed[c]
 assert name(c).casefold() in marks(d[c]['story']),c
 reviewed[c]=dict(name=name(c),subparts=entry['subparts'],story=d[c]['story'],reason=notes[c],strokes=ov.get(c))
for line in (D/'close-links.txt').read_text(encoding='utf8').splitlines():
 c=line[0]
 assert c not in o
 x=ks[c];x['reading']=re.sub(r'<([^>]+)>',lambda a:'<<'+a[1]+'>> ('+x['r']+')',line[2:])
ks['超'].update(meaning='Забег окончен, но [[спринтер]] пробегает ещё круг. На трибуне [[глашатай]] объявляет, сколько метров тот пробежал {{сверх}} нормы.',hint='',reading='От встречного ветра <<чёлка>> (ちょう) у бегуна встала дыбом.')
ks['販'].update(meaning='Продавец поставил у прилавка [[трамплин]]. Наступишь на край, и прямо в ладонь покупателю летит [[ракушка]]. Вот как весело можно {{торговать}}!',hint='')
assert n['kanji']['拾']['keyword']=='подбирать'
n['readings']['ひろ']={'anchor':'Хиросима','why':'Первые два слога названия города.'}
ks['拾'].update(meaning='Робот увидел на полу монетку. К ней потянулась механическая [[лапа]], произошла [[стыковка]]. Так робот учится {{подбирать}} мелкие предметы.',hint='',r='ひろ',reading='На монетке изображена <<Хиросима>> (ひろ). Робот нашёл её на вокзале этого города.')
for c,x in ks.items():
 if x.get('r') in ('ちょう','はん','だん','ぎょう','ぎん','なん','へん','あた','にし','くち','まち','むら','かぶ','あし','あたま','さま','ひろ'):
  canonical=n['readings'][x['r']]['anchor']
  assert re.findall('<<([^>|]+)',x['reading'])==[canonical],(c,x)
o['欧']['hint']='В открытом [[сейф|сейфе]] лежит билет до Парижа.'
o['語'].update(meaning='Логопед просит открыть [[рот]] и повторить каждое [[слово]]. Это тренировка для языка, как [[гантель]] для руки. Понемногу возвращается чёткая {{речь}}.',hint='',reading='После занятий <<гонщик>> (ご) впервые сам произнёс речь на награждении.')
o['名'].update(meaning='Наступил [[вечер]]. В темноте друг не узнаёт тебя. Открой [[рот]] и скажи, как тебя зовут. Ему достаточно услышать твоё {{имя}}.',hint='')
data[D/'resolved.json']=reviewed
for p in (A/'index.html',D/'parts.py',D/'final-check.py',R/'work/test-panel.py'):
 base(p)
if '--apply' in sys.argv:
 html=(A/'index.html').read_text(encoding='utf8')
 for c in renames:html=re.sub('"'+c+r'": "img/[^"]+\.webp", ','',html)
 (A/'index.html').write_text(html,encoding='utf8')

