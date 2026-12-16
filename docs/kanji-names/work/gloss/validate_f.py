import json, re, sys
sys.stdout.reconfigure(encoding="utf-8")
d = json.load(open("story-in-f.json", encoding="utf-8"))
o = json.load(open("stories-f.json", encoding="utf-8"))
err = []
for c in d["components"]:
    if c["c"] not in o["components"]: err.append(("comp missing", c["c"]))
for x in d["kanji"]:
    c = x["c"]; e = o["kanji"].get(c)
    if not e: err.append(("missing", c)); continue
    names = {p.split(" ", 1)[1] for p in x["parts"] if " " in p}
    for f in ("meaning", "hint", "reading"):
        t = e[f]
        for m in re.findall(r"\[\[([^\]|]+)", t):
            if m not in names: err.append((c, f, "part", m))
        for m in re.findall(r"\{\{([^}|]+)", t):
            if m != x["keyword"]: err.append((c, f, "kw", m))
        if "…" in t or "нет," in t.lower() or "проще" in t.lower(): err.append((c, f, "junk"))
    if "{{" not in e["meaning"]: err.append((c, "no kw"))
    if not re.search(r"<<[^>]+>> \([ぁ-ゖー]+\)", e["reading"]): err.append((c, "anchor"))
    if not re.fullmatch(r"[ぁ-ゖー]+", e["r"]): err.append((c, "r"))
print(len(o["kanji"]), len(o["components"]))
for e in err: print(e)
print("errors", len(err))
