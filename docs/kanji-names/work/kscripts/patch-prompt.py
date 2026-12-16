import sys,re
p=sys.argv[1]; s=open(p,encoding='utf-8').read()
a=s.index('const PROMPT = `'); b=s.index('function mnInput()')
NEW=r'''const STYLE_RULES = `Форма — как у WaniKani: разговорно, на «ты», как друг объясняет. Смешно от ЛОГИКИ, а не от абсурда: сцена почти правдоподобна, а вывод напрашивается сам («дай машине сердце — она обленится»). В конце поворот или вывод (риторический вопрос, «ну уж нет», «вот и …»). Части называются сразу, без пейзажа и эпитетов, без королей и сказок.
ГРАММАТИКА: всё по-русски склоняется. Разметка с формой: [[название части|форма в тексте]], {{ключевое слово|форма в тексте}}, <<якорь|форма в тексте>>. Пример: «Поставь [[сердце]] на [[подставка|подставку]] — зачем ему трудиться? Вот она, {{небрежность}}». Никогда не вставляй слово в неверном падеже («ничего трудный» — ошибка; надо «ничего {{трудный|труднее}}»).`;
const PROMPT = `Ты придумываешь мнемоники для японских кандзи на русском — для русскоязычного ученика.
1. Мнемоника значения: 2–3 предложения, 25–45 слов. В ней ДЕЙСТВУЮТ части кандзи под их постоянными названиями (не переименовывай) и она неизбежно приводит к ключевому слову.
2. Если даны похожие кандзи — одна фраза contrast: какой части тут нет или какая лишняя.
3. Три варианта — разные сюжеты, а не перефразы.
${STYLE_RULES}
Верни СТРОГО JSON: {"variants":[{"meaning":"...","contrast":"..."}]}`;

const READ_PROMPT = `Ты придумываешь подсказку, как запомнить ЧТЕНИЕ японского слова, для русскоязычного ученика. Значения кандзи он уже знает.
Правила созвучия:
- Если у чтений кандзи даны якоря (anchor) — используй ИМЕННО их, в порядке кандзи; новые не ищи.
- Если якоря нет (кун, окуригана, нерегулярное чтение) — найди ОДНО русское слово или живую короткую фразу, где звучит чтение (лучше вместе с окуриганой). Слово должно мгновенно узнавать любой подросток: бытовые предметы, известные персонажи, разговорные словечки («кайф», «хайп», «Хай!») — хорошо; редкие животные, города, имена «для взрослых» — нельзя. Никаких бессмысленных слогов, японских слов и приклеенных одиночных букв.
- Сравни согласные чтения и созвучия; если совпадает меньше 60% — ищи другое. Если ничего хорошего нет, честно верни ok:false и пустую историю: плохая подсказка хуже никакой.
История: 1–3 предложения, в одной сцене звучат и созвучие, и ЗНАЧЕНИЕ СЛОВА (прямо, лучше в конце).
${STYLE_RULES}
Верни СТРОГО JSON: {"ok":true,"sound":"кок + кайф ≈ こっ + かい","story":"..."}`;

'''
s=s[:a]+NEW+s[b:]
# варианты: рендер через renderStory
s=s.replace('''const marked = (s) => esc(s).replace(/\\[\\[(.+?)\\]\\]/g, '<mark>$1</mark>');
const plain = (s) => String(s || '').replace(/\\[\\[(.+?)\\]\\]/g, '$1');''','''const named0 = () => partsOf(K[cur].v).map((p, i) => ({ name: info(p.id).name, i })).filter((p, i) => p.name !== 'черты');
const marked = (s) => renderStory(String(s || ''), named0());
const plain = (s) => String(s || '').replace(/\\[\\[([^\\]|]+?)(?:\\|([^\\]]+?))?\\]\\]|\\{\\{([^}|]+?)(?:\\|([^}]+?))?\\}\\}|<<(.+?)(?:\\|(.+?))?>>/g, (m, a, af, b, bf, c, cf) => af || a || bf || b || cf || c);''')
s=s.replace('''      <h4>Значение</h4><p>${marked(v.meaning)}</p>
      <h4>Чтение</h4><p>${marked(v.reading)}</p>
      ${v.contrast ? `<h4>Не путать</h4><p>${marked(v.contrast)}</p>` : ''}
      ${v.hint ? `<h4>Представьте</h4><p>${marked(v.hint)}</p>` : ''}''','''      <p class="story">${marked(v.meaning)}</p>
      ${v.contrast ? `<h4>Не путать</h4><p>${marked(v.contrast)}</p>` : ''}''')
s=s.replace('''  const text = [`Значение: ${plain(v.meaning)}`, `Чтение: ${plain(v.reading)}`, v.contrast && `Не путать: ${plain(v.contrast)}`, v.hint && `Представьте: ${plain(v.hint)}`].filter(Boolean).join('\\n\\n');''','''  const text = [plain(v.meaning), v.contrast && `Не путать: ${plain(v.contrast)}`].filter(Boolean).join('\\n\\n');''')
s=s.replace("""<p class="note">Claude предложит три сцены из частей этого знака — выберите одну, поправьте и сохраните.</p>""","""<p class="note">Три сцены из частей этого знака в той же форме — выберите одну, поправьте и сохраните.</p>""")
s=s.replace("""<select id="tone" aria-label="Тон"><option>Смешно и абсурдно</option><option>Спокойно</option><option>Мрачно и драматично</option></select>""","""<select id="tone" aria-label="Тон"><option>Смешно, с логичным выводом</option><option>Спокойно</option><option>Мрачно и драматично</option></select>""")
# генерация подсказки чтения
s=s.replace("""  if (t.dataset.crumb !== undefined)""","""  if (t.id === 'rgen') return genReading();
  if (t.dataset.crumb !== undefined)""")
s=s.replace("function pick(v) {",r'''/** Подсказка для чтения всего слова: якоря кандзи из словаря + созвучие для кун/окуриганы. */
async function genReading() {
  if (!sample) { $('rst').textContent = 'Генерация недоступна на этой странице.'; return; }
  const e = WD[word], segs = e?.[1] || [];
  const ks = [...word].map((c, i) => {
    if (!K[c]) return { kana: c };
    const g = readingGroups(c), m = matchSeg(g, segs[i]);
    return { kanji: c, keyword: kw(c), reading_in_word: segs[i] || null, type: m?.kind || (segs[i] ? 'irregular' : null), anchor: m?.kind === 'on' ? N.readings[m.canon]?.anchor || null : null };
  });
  $('rgen').disabled = true; $('rst').textContent = 'Подбираю созвучие…'; $('rout').innerHTML = '';
  try {
    const r = await sample.json(`${READ_PROMPT}\n\nВходные данные:\n${JSON.stringify({ word, reading: e?.[0] || null, parts: ks }, null, 1)}`);
    if (!r?.ok || !r.story) { $('rst').textContent = 'Хорошего созвучия не нашлось — лучше запомнить по примерам.'; return; }
    $('rst').textContent = r.sound ? `Созвучие: ${r.sound}` : '';
    $('rout').innerHTML = `<p class="story">${renderStory(r.story, [])}</p>`;
  } catch (err) { $('rst').textContent = 'Не получилось: ' + (err?.message || 'ошибка'); }
  finally { $('rgen').disabled = false; }
}

function pick(v) {''',1)
open(p,'w',encoding='utf-8').write(s)
print('ok', s.count('READ_PROMPT'), s.count('genReading'))
