"""Панель: несколько сцен чтения на карточку (поле more), частотное основное чтение, перевод примеров."""
# ВНИМАНИЕ: уже применён (результат в work/kanji-app3), повторно не запускать.
from pathlib import Path
p=Path(__file__).resolve().parents[1]/'work/kanji-app2/index.html';t=p.read_text(encoding='utf8')
def sub(a,b):
    global t
    assert t.count(a)==1,(t.count(a),a[:70]);t=t.replace(a,b)
sub("/** Чтение для строки под ключевым словом","""/** Сцена именно для этого чтения: основная (r/reading) или одна из дополнительных (more). */
function sceneFor(st, g, main) {
  if (!st || !main) return null;
  return [st, ...(st.more || [])].find((x) => {
    const h = x.reading && storyHome(g, x.r);
    return h && h.kind === main.kind && h.canon === main.canon;
  }) || null;
}
const trOf = (w) => TR[w] ? ` <span class="tr">${esc(TR[w])}</span>` : '';
/** Чтение для строки под ключевым словом""")
a=t.index("function readingHint(k, g, main, st, named, solo) {");b=t.index("/** Чтение: крупно то, что звучит в ЭТОМ слове")
t=t[:a]+"""function readingHint(k, g, main, st, named, extra) {
  const anchor = main.kind === 'on' ? N.readings[main.canon] : null;
  const scene = sceneFor(st, g, main);
  if (!anchor?.anchor && !scene) return '';
  const label = extra ? ` <span class="jp">${main.kind === 'kun' ? esc(kunWord(k, main.canon).kana) : esc(main.canon)}</span>` : '';
  return `<div class="rhint"><span class="rhint-h">Как запомнить чтение${label}</span>
    ${anchor?.anchor ? `<p class="story"><span class="jp">${esc(main.canon)}</span> ≈ <mark class="r">${esc(anchor.anchor)}</mark>${anchor.why ? ` <span class="note">${esc(anchor.why)}</span>` : ''}</p>` : ''}
    ${scene ? `<p class="story">${renderStory(scene.reading, named)}</p>` : ''}</div>`;
}
"""+t[b:]
sub("const main = items.find((i) => i.cur) || items[0], others","const top = EX[k]?.[0]; // список отсортирован по частоте\n  const main = items.find((i) => i.cur) || items.find((i) => top && i.kind === top[4] && i.canon === top[5]) || items[0], others")
sub("const hint = readingHint(k, g, main, st, named, solo);","const hint = readingHint(k, g, main, st, named);\n  const moreHints = others.filter((o) => sceneFor(st, g, o)).map((o) => readingHint(k, g, o, st, named, true)).join('');")
sub("<small>${esc(e.wr)}</small></span>`).join('')}</div>` : ''}\n      ${hint}${gen}","<small>${esc(e.wr)}</small>${trOf(e.w)}</span>`).join('')}</div>` : ''}\n      ${hint}${gen}")
sub("""restReadings(d, g).filter((r) => !shown.has(kanaOf(r)));""","""restReadings(d, g).filter((r) => !shown.has(kanaOf(r)));""")
sub("""</span></div>` : ''}
    </div></div>`;
}
const fold""","""</span></div>` : ''}
      ${moreHints ? (solo ? moreHints : `<details class="rmore"><summary>Подсказки к другим чтениям</summary>${moreHints}</details>`) : ''}
    </div></div>`;
}
const fold""")
sub("EX = {}, WD = {}, USED","EX = {}, WD = {}, TR = {}, USED")
sub("const [k, n, s, ex, wd, ov] =","const [k, n, s, ex, wd, ov, tr] =")
sub("opt('overrides.json')])","opt('overrides.json'), opt('translations.json')])")
sub("EX = ex || {}; WD = wd || {};","EX = ex || {}; WD = wd || {}; TR = tr || {};")
sub("""const home = storyHome(g, st?.r), storyOk = st?.reading && (solo || (home && used && home.kind === used.kind && home.canon === used.canon));""","""const scene = used ? sceneFor(st, g, used) : null;""")
sub("storyOk ? ankiStory(st.reading, named) : ''","scene ? ankiStory(scene.reading, named) : ''")
sub(".rexs{margin-top:6px;color:var(--muted)}",".rexs{margin-top:6px;color:var(--muted)}\n.tr{color:var(--muted);font:12.5px Inter,system-ui,sans-serif}\n.rmore{margin-top:8px}\n.rmore summary{cursor:pointer;color:var(--muted);font-size:13px}")
p.write_text(t,encoding='utf8')
