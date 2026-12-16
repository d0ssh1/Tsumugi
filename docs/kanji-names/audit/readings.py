#!/usr/bin/env python3
"""Check every story and report example coverage for the 500 most frequent kanji."""
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
APP = HERE / "work" / "kanji-app2"
GLOSS = HERE / "work" / "gloss" / "r500"
OUT = HERE / "audit" / "readings.json"


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def main():
    names = load(APP / "names.json")
    examples = load(APP / "examples.json")
    stories = load(APP / "stories.json").get("kanji", {})
    gloss = {}
    for path in sorted(GLOSS.glob("out-*.json")):
        gloss.update(load(path).get("kanji", {}))

    db = load(APP / "kanji.json")
    def normalize_kana(value):
        return ''.join(chr(ord(ch)-96) if 'ァ' <= ch <= 'ヶ' else ch
                       for ch in value if ch not in '.-')
    incomplete = {c: story['r'] for c, story in stories.items()
                  if story['r'] not in {normalize_kana(r) for r in db[c]['on'] + db[c]['kun']}}
    if incomplete:
        raise ValueError(f'Check full readings for {incomplete}')
    top = sorted((k for k,d in db.items() if d.get("g") in (1,2,3,4,5,6,8)),
                 key=lambda k: db[k].get("f") or 9999)[:500]

    results = []
    reading_names = names.get("readings", {})
    kanji_names = names.get("kanji", {})
    for kanji in top:
        k_rank = db[kanji].get("f")
        rows = examples.get(kanji, [])
        picks = {}
        for kind in ("on", "kun"):
            candidates = [r for r in rows if len(r) > 5 and r[4] == kind]
            if candidates:
                row = min(candidates, key=lambda r: (r[2] is None, r[2], rows.index(r)))
                base = row[5]
                entry = reading_names.get(base, {})
                picks[kind] = {
                    "word": row[0], "word_reading": row[1], "word_rank": row[2],
                    "fragment": row[3], "reading": row[5], "anchor_key": base,
                    "anchor": entry.get("anchor"), "anchor_why": entry.get("why"),
                }
            else:
                picks[kind] = None
        story = stories.get(kanji)
        gloss_entry = gloss.get(kanji, {})
        results.append({
            "kanji": kanji, "kanji_rank": k_rank,
            "keyword": kanji_names.get(kanji, {}).get("keyword"),
            "on": picks["on"], "kun": picks["kun"],
            "has_story": bool(story and story.get("meaning")),
            "has_story_reading": bool(story and story.get("reading")),
            "has_anchor_on": bool(picks["on"] and picks["on"].get("anchor")),
            "has_anchor_kun": bool(picks["kun"] and picks["kun"].get("anchor")),
            "gloss_reading": gloss_entry.get("r"),
            "gloss_reading_story": bool(gloss_entry.get("reading")),
        })

    def count(field):
        return sum(bool(x[field]) for x in results)

    payload = {
        "source": {
            "examples": "work/kanji-app2/examples.json",
            "stories": "work/kanji-app2/stories.json#kanji",
            "names": "work/kanji-app2/names.json#kanji,readings",
            "gloss": "work/gloss/r500/out-*.json#kanji",
        },
        "method": "Top 500 by panel JOYO rank (kanji.json f). Lowest word rank per type. Exact canonical anchor lookup. No frequency cutoff.",
        "total": len(results),
        "coverage": {
            "story_meaning": count("has_story"), "story_reading": count("has_story_reading"),
            "both_types": sum(bool(x["on"] and x["kun"]) for x in results),
            "on_candidates": count("on"), "kun_candidates": count("kun"),
            "on_anchor": count("has_anchor_on"), "kun_anchor": count("has_anchor_kun"),
            "gloss_reading_story": count("gloss_reading_story"),
        },
        "kanji": results,
    }
    # Check every story independently of example frequency and of the top-500 report.
    answers = {}
    for sign, story in stories.items():
        expected = names["kanji"][sign]["keyword"]
        found = re.findall(r"\{\{([^}|]+)", story.get("meaning") or "")
        if found != [expected]:
            answers[sign] = dict(expected=expected, found=found)
    OUT.with_name("answer-queue.json").write_text(
        json.dumps(answers, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print("Meaning stories needing review", len(answers))
    queue = {}
    for sign, story in stories.items():
        reading = story.get("r")
        expected = names["readings"].get(reading, {}).get("anchor", "")
        found = re.findall(r"<<([^>|]+)", story.get("reading") or "")
        if not expected or expected.casefold() not in {word.casefold() for word in found}:
            queue[sign] = dict(reading=reading, expected=expected, found=found,
                               reason="different" if expected else "unregistered")
    missing = sum(item["reason"] == "unregistered" for item in queue.values())
    print("Reading stories", len(stories), "different", len(queue)-missing, "unregistered", missing)
    OUT.with_name("reading-queue.json").write_text(
        json.dumps(queue, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
