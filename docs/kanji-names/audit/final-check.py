from pathlib import Path
import json,re,collections,hashlib
from playwright.sync_api import sync_playwright
D=Path(__file__).resolve().parent
A=D.parent/'work/kanji-app2'
G=D.parent/'work/gloss/r500'
def read(p):return json.loads(p.read_text(encoding='utf8'))
n=read(A/'names.json');s=read(A/'stories.json')
r=read(D/'composition.json');p=read(D/'parts.json')
ks=[x['kanji'] for x in r['kanji']]
cs=[x['c'] for i in '12' for x in read(G/f'in-{i}.json')['components']]
draft={c:x for i in '12' for c,x in read(G/f'out-{i}.json')['kanji'].items()}
assert set(ks)==set(draft) and len(ks)==500 and len(set(cs))==300
overrides=read(A/'overrides.json')
cs+=sorted(set(p['changes'])-set(cs))
cs+=sorted({j for group in overrides.values() for j in group if j in n['parts'] or n['kanji'].get(j,{}).get('part')}-set(cs))
cs+=sorted((set(s['components']) & set(s['kanji']))-set(cs))
out=dict(componentCount=len(cs),strokes=r['summary'],pending=p['pending'],unlabelled=[x['kanji'] for x in r['kanji'] if x['showsFormula'] and any(t['loose'] for t in x['parts'])],subparts=p['looseSubparts'])
dependencies=read(D/'dependencies.json')
out['allKanjiWithLooseGroups']=[c for c,v in dependencies['unmatched'].items() if '·' in v]
out['allKanjiMissingNamedParts']=[c for c,v in dependencies['unmatched'].items() if set(v)-{'·'}]
assert not out['allKanjiMissingNamedParts'] and not out['allKanjiWithLooseGroups']
out['markedMissing']=p['missing'];out['panelsDifferent']=[c for c in ks if draft[c]!=s['kanji'][c]]
for title,items in [('panel',s['kanji']),('r500',draft)]:
 checks=collections.defaultdict(list)
 for c in ks:
  x=items[c];m=x['meaning'];k=n['kanji'][c]['keyword']
  if re.findall(r'\{\{([^}|]+)',m)!=[k]:checks['key'].append(c)
  if not re.search('<<[^>]+>>',x.get('reading') or ''):checks['missingAnchor'].append(c)
  a=n['readings'].get(x.get('r'),{}).get('anchor')
  if a and a.casefold() not in [v.casefold() for v in re.findall(r'<<([^>|]+)',x.get('reading') or '')]:checks['differentAnchor'].append(c)
  if not a:checks['noExactAnchorKey'].append(c)
  if re.search(r'\b(бумеранг|рогатин|кнут|шнобел)\w*',str(x),re.I):checks['oldTerms'].append(c)
 out[title]=checks
out['differentMeaning']=[c for c in ks if draft[c]['meaning']!=s['kanji'][c]['meaning']]
out['repeatedKey']=[c for c in s['kanji'] if re.findall(r'\{\{([^}|]+)',s['kanji'][c]['meaning'])!=[n['kanji'][c]['keyword']]]
out['reviewIdentical']=(A/'review.html').read_bytes()==(D.parent/'review.html').read_bytes()
errors=[];out['errors']=errors
with sync_playwright() as pw:
 b=pw.chromium.launch(channel='chrome',headless=True)
 page=b.new_page()
 def respond(route):
  f=(A/route.request.url.split('local.test/')[-1].split('#')[0]).resolve()
  if not f.is_relative_to(A) or not f.is_file():return route.abort()
  if f.name=='index.html':
   src=f.read_text(encoding='utf8').replace('    buildIndex();','    buildIndex(); window.qa={ankiPartRow,viewComp,viewKanji,buildAnkiKanjiField,renderCompositionImage,parse,enc,IMAGES,info,nodeOf,kw,partsOf,openWord,push};')
   return route.fulfill(content_type='text/html',body=src)
  route.fulfill(path=f)
 page.route('**/*',respond)
 page.on('pageerror',lambda m:errors.append(str(m)[:160]))
 page.goto('http://local.test/index.html#c-6535')
 page.wait_for_function("!!window.qa",timeout=6000)
 out['browser']=page.evaluate("""async ([ks,cs])=>{
 const q=window.qa, bad=[],fallback=[], images=[],errors=[], overflow=[], missing=[], loose=[], wrong=[], anki=[], splits={};
 const tmp=document.createElement('template');
 for(const [type,chars] of [['c',cs],['k',ks]]) for(const c of chars){
 try{
 const h=type+'-'+q.enc(c);
 if(q.parse(h)?.id!==c) bad.push(h);
 tmp.innerHTML=type==='k'?q.viewKanji(c):q.viewComp(c);
 const txt=tmp.content.textContent;
 if(!tmp.content.querySelector('.kw')||!txt||txt.includes('undefined')||txt.includes('[[')||txt.includes('{{')) wrong.push(c);
 if(type==='c'){
 const node=q.nodeOf(c);
 const value=tmp.content.querySelector('.sign-meaning')?.textContent;
 const row=q.ankiPartRow({id:c,node},0,0);
 if(!row.includes('Образ ·') || (value && !row.includes(value.split(' · ')[1])))anki.push(c);
 if(!node)fallback.push(c);else splits[c]=q.partsOf(node).map(t=>[t.id,t.paths.length]);
 if(!tmp.content.querySelector('.shapetext .story')) missing.push(c);
 if(tmp.content.querySelector('.tile.mut')) loose.push(c);
 }else{
 let uri=await q.renderCompositionImage(c);
 let field=q.buildAnkiKanjiField(c,null,{[c]:uri});
 if(!uri?.startsWith('data:image/png')||!field.includes(uri)||field.includes('undefined'))anki.push(c)
 }
 }catch(e){errors.push([c,''+e])}
 }
 const urls=Object.values(q.IMAGES).flatMap(f=>[f,f.replace('.webp','.dark.webp')]);
 for(let i=0;i<urls.length;i+=12)await Promise.all(urls.slice(i,i+12).map(async f=>{let im=new Image;im.src=f;try{await im.decode()}catch{images.push(f)}}));
 return {splits,bad,fallback,images,errors,missing,loose,wrong,anki,imagesChecked:urls.length};
}""",[list(s["kanji"]),cs])
 out["kanjiRendered"]=len(s["kanji"])
 assert out["kanjiRendered"]==2136
 detail=page.evaluate("cs=>Object.fromEntries(cs.map(c=>[c,window.qa.partsOf(window.qa.nodeOf(c)).map(t=>[t.id,t.paths])]))",cs)
 (D/'detail.json').write_text(json.dumps(detail,ensure_ascii=False),encoding='utf8')
 b.close()
splits=out['browser'].pop('splits')
out['shapeMismatch']={c:[splits.get(c),g] for c,g in overrides.items() if c in cs and splits.get(c)!=[[key,len(indices)] for key,indices in g.items()]}
out['allShapes']=splits

(D/'final-check.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf8')
for k,v in out.items():
 if k in ('strokes','allShapes'):continue
 print(k, {c:len(t) if type(t)==list else t for c,t in v.items()} if isinstance(v,dict) else len(v) if type(v)==list else v)
print(str({k:v[:4] for k,v in out['browser'].items() if type(v)==list and v})[:450])


assert out['reviewIdentical'] and not errors
assert not any(out['browser'][key] for key in ('bad','fallback','images','errors','missing','wrong','anki'))
assert set(out['browser']['loose'])==set(out['subparts'])
assert len(p['resolved'])==83 and not p['issues'] and not p['unknownSubparts']
assert not any(out[k] for k in ('pending','unlabelled','subparts','markedMissing','panelsDifferent','panel','r500','repeatedKey','shapeMismatch'))
