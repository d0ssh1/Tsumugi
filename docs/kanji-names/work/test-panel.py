from pathlib import Path
from playwright.sync_api import sync_playwright
import json
a=Path('kanji-app2').resolve()
with sync_playwright() as pw:
 b=pw.chromium.launch(channel='chrome',headless=True)
 page=b.new_page()
 def respond(route):
  f=(a/route.request.url.split('local.test/')[-1].split('#')[0]).resolve()
  if f.is_relative_to(a) and f.is_file():route.fulfill(path=f)
  else:route.abort()
 page.route('**/*',respond)
 errors=[]
 page.on('pageerror',lambda m:errors.append(str(m)))
 page.goto('http://local.test/index.html#c-6535')
 page.wait_for_selector('#view .kw',timeout=5000)
 assert 'Складной стул' in page.locator('#view').inner_text()
 for w in [480,860,1320]:
  page.set_viewport_size(dict(width=w,height=900))
  for t,c in [('k',c) for c in '裏表難語会木前民行国自年備平事首監三政教又夂']+[('c',c) for c in ['干','攵','𠂉','耂','丄','丷','亍','備右','共','小','長','曲','京','朱','血','与','刑','斥','㓁','憂','戋']]:
   h=t+'-'+'_'.join(format(ord(s),'x') for s in c)
   page.evaluate('(h)=>{location.hash=h}',h)
   page.wait_for_timeout(40)
   r=page.locator('#view').inner_text()
   if 'Не удалось' in r or 'бумеранг' in r.lower() or 'рогатин' in r.lower() or not r:raise AssertionError((w,c,r[:50]))
   if c=='裏':
    assert 'задняя сторона' in r and 'оборотная сторона' in r and 'позади' in r
   if c=='表':
    assert 'лицевая сторона' in r and 'таблица' in r
    assert 'таблица' not in page.locator('#view .alt').first.inner_text()
   if t=='c':
    name=json.loads((a/'names.json').read_text(encoding='utf8'))
    expected=name['kanji'].get(c,{}).get('part') or name['parts'][c]['name']
    assert expected.lower() in r.lower(),(c,r[:60])
   if w==860 and c in ['前','民','行','備','年','三','政','教']:
    page.locator('#ankiBtn').click()
    page.wait_for_selector('#ankiCopy',timeout=4000)
    print(c,'Anki',page.locator('#ankiSheet img').count())
    page.locator('#ankiBtn').click()
  print(w,'ok')
 for c,val in [('央','центр'),('廿','двадцать'),('艮','противиться'),('長','длинный')]:
  page.goto('http://local.test/index.html#c-'+format(ord(c),'x'))
  page.locator('#view .sign-meaning').filter(has_text=val).wait_for(timeout=3500)
  if c=='艮':assert not page.locator('#view .ill img[src*="826e"]').count()
  if c=='長':assert page.locator('#view .ill img[src="img/9577.webp"]').count()
 page.unroute('**/*')
 page.goto((a.parents[1]/'audit/parts.html').as_uri())
 audit=json.loads((a.parents[1]/'audit/parts.json').read_text(encoding='utf8'))
 assert len(audit['resolved'])==83 and not audit['pending']
 page.locator('#f').select_option(label='Проверить')
 assert set(page.locator('article:visible').evaluate_all('(rows)=>rows.map(a=>a.dataset.sign)'))==set(audit['visualReview'])
 page.locator('#blind').click()
 assert not page.locator('article:visible h2').first.is_visible()
 page.locator('article:visible .reveal').first.click()
 assert page.locator('article.revealed h2').first.is_visible()
 page.locator('#blind').click()
 page.locator('#f').select_option(label='Изменено')
 assert page.locator('article:visible').count()==len(audit['changes'])
 page.locator('#q').fill('складной стул')
 assert page.locator('article:visible').count()>=1
 page.locator('#f').select_option(value='')
 page.locator('#q').fill('')
 for char,labels in {'充':['лилия','циркуль'],'尺':['флаг','подпорка'],'申':['солнце','шест'],'自':['горка','глаз'],'甬':['мачете','бак'],'吉':['боец','рот'],'交':['берет','отец']}.items():
  card=page.locator('article').filter(has=page.locator('small',has_text='· '+char)).first
  assert card.locator('.legend button').all_text_contents()==[v.capitalize() for v in labels],char
 assert page.evaluate("""() => [...document.querySelectorAll('main button[data-part]')].every(b=>cards.has(b.dataset.part)&&b.textContent[0]===b.textContent[0].toUpperCase())""")
 assert page.evaluate("""() => [...document.querySelectorAll('main .legend button')].every(b=>[...b.closest('article').querySelectorAll('p button')].some(w=>w.dataset.part===b.dataset.part&&w.style.color===b.style.color))""")
 page.locator('#q').fill('сиделка')
 nurse=page.locator('main article[data-sign="憂"]')
 for word,sign in [('Сотый','百'),('Сердце','心'),('Покрывало','冖'),('Коньки','夂'),('Сиделка','憂')]:
  nurse.locator('p').get_by_role('button',name=word,exact=True).click(timeout=2500)
  assert page.locator('dialog[open] [data-sign]').get_attribute('data-sign')==sign
  page.keyboard.press('Escape')
 assert page.locator('#q').input_value()=='сиделка'
 print('gallery filters, colors and links OK')
 root=a.parents[1]/'audit'
 page.goto((root/'connections.html').as_uri()+'#安/案')
 assert 'убежище' in page.locator('#row-案').inner_text(timeout=3000)
 page.locator('#clear').click()
 page.locator('#search').fill('央')
 page.locator('button[data-c="央"]').click(timeout=3000)
 assert page.locator('#chosen article').count()==2
 pilot=json.loads((root/'pilot.json').read_text('utf8'))
 assert set('安小少寸付') <= pilot.keys()
 page.goto((root/'practice.html').as_uri()+'#安')
 for i in range(3):
  page.locator('#mode').select_option(index=i)
  assert page.locator('#answer').is_hidden()
  seen=set()
  for j in range(len(pilot)):
   page.locator('#show').click(timeout=2500)
   answer=page.locator('#answer')
   sign=answer.locator('.big').inner_text()
   assert sign in pilot and sign not in seen
   seen.add(sign)
   assert pilot[sign]['word']+' 〔'+pilot[sign]['reading']+'〕' in answer.inner_text()
   if sign=='裏':assert 'задняя сторона' in answer.inner_text()
   if sign=='表':assert 'лицевая сторона' in answer.inner_text()
   if not j:assert sign=='安'
   page.locator('#again' if j==0 else '#ok').click()
  assert seen==set(pilot)
  assert f'{len(pilot)-1} из {len(pilot)}' in page.locator('#prompt').inner_text()
  page.locator('#prompt button').click()
  assert '1 / 1' in page.locator('#progress').inner_text()
 page.goto((root/'pairs.html').as_uri())
 expected=json.loads((a/'names.json').read_text('utf8'))['kanji']
 seen=set()
 for j in range(24):
  task=page.locator('#task').inner_text().split('·')[-1].strip()
  choices=page.locator('#choices button')
  words=choices.all_inner_texts()
  correct,=[i for i,w in enumerate(words) if expected[w[0]]['keyword']==task]
  assert words[correct] not in seen
  seen.add(words[correct])
  if j==0: missed=words[correct]
  assert 'задняя сторона' not in page.locator('body').inner_text()
  choices.nth(1-correct if j==0 else correct).click()
  assert page.locator('.good').inner_text()==words[correct]
  assert page.locator('#detail details').count()==2
  if '裏' in words:assert 'задняя сторона' in page.locator('#detail').inner_text()
  page.locator('#next').click()
 assert '23 из 24' in page.locator('#task').inner_text()
 page.locator('#next').click()
 assert '1 из 1' in page.locator('#count').inner_text()
 page.get_by_role('button',name=missed,exact=True).click()
 page.locator('#next').click()
 assert '1 из 1' in page.locator('#task').inner_text()
 page.goto((root/'guide.html').as_uri())
 assert page.locator('article').count()==18
 page.locator('input[type=checkbox]').check()
 assert page.locator('article:visible').count()==page.locator('aside').count()>0
 assert '[[' not in page.locator('body').inner_text()
 print('connections, comparison and recall OK')
 assert not errors,errors
 b.close()
