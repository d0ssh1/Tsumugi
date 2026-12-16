import json,sys,re
sys.stdout.reconfigure(encoding="utf-8")
D=sys.argv[1]
inp=json.load(open(D+"/story-in-d.json",encoding="utf-8"));o=json.load(open(D+"/stories-d.json",encoding="utf-8"))
err=[]
for c in inp["components"]:
    e=o["components"].get(c["c"])
    if not e: err.append(("miss comp",c["c"]));continue
    for x in re.findall(r"\[\[([^\]|]+)",e["story"]):
        if x!=c["name"]: err.append((c["c"],x))
for k in inp["kanji"]:
    e=o["kanji"].get(k["c"])
    if not e: err.append(("miss",k["c"]));continue
    names={p.split(" ",1)[1] for p in k["parts"] if " " in p}
    for f in ["meaning","reading"]:
        for x in re.findall(r"\[\[([^\]|]+)",e[f]):
            if x not in names: err.append((k["c"],f,x))
        for x in re.findall(r"\{\{([^}|]+)",e[f]):
            if x!=k["keyword"]: err.append((k["c"],"kw",x))
    if not re.search(r"<<[^>]+>> \([ぁ-んァ-ンー]+\)",e["reading"]): err.append((k["c"],"anchor"))
    if not re.fullmatch(r"[ぁ-ん]+",e["r"]): err.append((k["c"],"r",e["r"]))
    if "нет" in e["reading"] or "..." in e["reading"] or "…" in e["reading"]: err.append((k["c"],"messy"))
    if k["keyword"] not in "".join(re.findall(r"\{\{([^}|]+)",e["meaning"])): err.append((k["c"],"nokw"))
print(len(o["kanji"]),len(o["components"]),err)
