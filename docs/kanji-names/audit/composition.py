"""Аудит состава панели. Нужны Python 3 и Node.js, сеть не используется.

python audit/composition.py
python audit/composition.py --check
python audit/composition.py --from-rank 501 --to-rank 750
"""

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys


ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "work" / "kanji-app2"
REPORT = ROOT / "audit" / "composition.json"

# Номера относятся к порядку путей в дереве v, с единицы.
RECOMMENDATIONS = {
    "事": {
        "status": "предложение",
        "parts": {"十": [1, 8], "口": [2, 3, 4], "⺕": [5, 6, 7]},
        "note": "Собрать крест 十 из верхней горизонтали и длинной вертикали с крюком.",
    },
    "自": {
        "status": "предложение",
        "parts": {"丿": [1], "目": [2, 3, 4, 5, 6]},
        "note": "Над 目 стоит короткая косая черта влево, по форме 丿.",
    },
    "行": {
        "status": "предложение",
        "parts": {"彳": [1, 2, 3], "亍": [4, 5, 6]},
        "note": "Правая половина 亍 состоит из двух горизонталей и вертикали с крюком. Для 亍 требуется имя части.",
    },
    "前": {
        "status": "предложение",
        "parts": {"丷": [1, 2], "一": [3], "月": [4, 5, 6, 7], "刂": [8, 9]},
        "note": "Две верхние сходящиеся черты — 丷. Под ними отдельная 一. Для 丷 подходит предложенное в отзыве имя «рога».",
    },
    "民": {
        "status": "нужна проверка формы",
        "parts": {"口": [1, 2, 3], "氏": [4, 5]},
        "note": (
            "Это пробная разметка 口 + 氏 целыми чертами. Для контура 口 нужны верхняя "
            "часть длинной черты 3 и черта 2. Обе сейчас входят в четырёхчертную группу 氏. "
            "При разметке по целым чертам у 氏 останутся только две черты. "
            "Для двух узнаваемых форм нужно вручную решить, как показывать общие участки."
        ),
    },
}

JS_AUDIT = r"""
const fs = require('node:fs');
const [kanjiPath, namesPath, fromRank, toRank] = process.argv.slice(1);
const K = JSON.parse(fs.readFileSync(kanjiPath, 'utf8'));
const N = JSON.parse(fs.readFileSync(namesPath, 'utf8'));
N.overrides = JSON.parse(fs.readFileSync(require('node:path').join(require('node:path').dirname(namesPath), 'overrides.json'), 'utf8'));
RANKED_KANJI

function auditKanji(k) {
  const d = K[k];
  const originalPaths = strokes(d.v);
  let number = 0;
  const numberLeaves = (node) => ({
    ...node,
    c: node.c.map((child) => typeof child === 'string' ? String(++number) : numberLeaves(child)),
  });
  const tree = numberLeaves(d.v);
  const parts = partsOf(tree);
  VIEW_FORMULA
  const hasRussianName = (id) => Boolean(N.kanji[id]?.part || N.kanji[id]?.keyword || N.parts[id]?.name);
  return {
    rank: d.f, kanji: k, strokes: originalPaths.length, dictionaryStrokeCount: d.s,
    duplicateSvgPaths: originalPaths.length - new Set(originalPaths).size,
    wholeSign: wholeSign(parts), showsFormula: hasF,
    parts: parts.map((p) => ({
      id: p.id, name: info(p.id).name, loose: Boolean(p.loose),
      hasRussianName: !p.loose && hasRussianName(p.id), strokes: p.paths.map(Number),
    })),
  };
}

const rows = JOYO.filter((k) => K[k].f >= +fromRank && K[k].f <= +toRank).map(auditKanji);
process.stdout.write(JSON.stringify({ rows }));
"""


def extract(pattern, source):
    match = re.search(pattern, source, re.MULTILINE | re.DOTALL)
    if not match:
        raise ValueError(f"В index.html изменился ожидаемый фрагмент: {pattern}")
    return match.group(0)


def calculate_rows(from_rank, to_rank):
    html = (APP / "index.html").read_text(encoding="utf-8")
    snippets = [
        extract(r"^const sub = [^\n]+;", html),
        extract(r"^const strokes = [^\n]+;", html),
        extract(r"^function partsOf\(node\) \{.*?^\}", html),
        extract(r"^const wholeSign = [^\n]+;", html),
        extract(r"^function info\(id\) \{.*?^\}", html),
    ]
    build_index = extract(r"^function buildIndex\(\) \{.*?^\}", html)
    ranked = extract(r"^  JOYO = [^\n]+;", build_index).replace("JOYO =", "const JOYO =", 1)
    view_kanji = extract(r"^function viewKanji\(k\) \{.*?^\}", html)
    formula = extract(r"^  const hasF = [^\n]+;", view_kanji).replace("!whole && ", "")  # whole бывает только у редких знаков, здесь одни дзёё
    program = "\n".join(snippets + [
        JS_AUDIT.replace("RANKED_KANJI", ranked).replace("VIEW_FORMULA", formula)
    ])
    result = subprocess.run(
        ["node", "-e", program, str(APP / "kanji.json"), str(APP / "names.json"),
         str(from_rank), str(to_rank)],
        check=True, capture_output=True, encoding="utf-8",
    )
    return json.loads(result.stdout)["rows"], hashlib.sha256(
        "\n".join([*snippets, ranked, formula]).encode("utf-8")
    ).hexdigest()


def coverage(stroke_numbers, total):
    counts = Counter(stroke_numbers)
    expected = set(range(1, total + 1))
    return {
        "missing": sorted(expected - counts.keys()),
        "repeated": sorted(number for number, count in counts.items() if count > 1),
        "outOfRange": sorted(counts.keys() - expected),
    }


def make_report(from_rank, to_rank):
    rows, logic_hash = calculate_rows(from_rank, to_rank)
    coverage_issues = []
    dictionary_count_issues = []
    duplicate_path_issues = []
    recommendations = []
    loose_sizes = Counter()
    loose_visible = Counter()
    loose_hidden = Counter()
    missing_names = {}

    for row in rows:
        char = row["kanji"]
        row["coverage"] = coverage(
            (number for part in row["parts"] for number in part["strokes"]), row["strokes"]
        )
        if any(row["coverage"].values()):
            coverage_issues.append(char)
        if row["strokes"] != row.get("dictionaryStrokeCount"):
            dictionary_count_issues.append(char)
        if row["duplicateSvgPaths"]:
            duplicate_path_issues.append(char)

        row["looseStrokes"] = sum(len(part["strokes"]) for part in row["parts"] if part["loose"])
        for part in row["parts"]:
            if part["loose"]:
                size = len(part["strokes"])
                loose_sizes[size] += 1
                (loose_visible if row["showsFormula"] else loose_hidden)[size] += 1
            elif not part["hasRussianName"]:
                missing_names.setdefault(part["id"], []).append(char)

        if char in RECOMMENDATIONS:
            proposal = dict(RECOMMENDATIONS[char])
            actual = json.loads((APP / "overrides.json").read_text(encoding="utf-8")).get(char)
            if actual:
                proposal.update(status="в панели", parts=actual)
                proposal["note"] = "В миниатюрах общие участки повторяются, в основном знаке каждый штрих учтён один раз." if char=="民" else "Состав загружен из overrides.json."
            recommended_coverage = coverage(
                (number for group in proposal["parts"].values() for number in group), row["strokes"]
            )
            if any(recommended_coverage.values()):
                raise ValueError(f"В ручной рекомендации для {char} нарушено покрытие черт")
            recommendations.append({
                "kanji": char, "rank": row["rank"], **proposal, "coverage": recommended_coverage,
            })

    summary = {
        "kanjiCount": len(rows),
        "strokes": sum(row["strokes"] for row in rows),
        "wholeSignCount": sum(row["wholeSign"] for row in rows),
        "formulaCount": sum(row["showsFormula"] for row in rows),
        "kanjiWithLooseStrokes": sum(bool(row["looseStrokes"]) for row in rows),
        "visibleFormulaWithLooseStrokes": sum(bool(row["looseStrokes"]) and row["showsFormula"] for row in rows),
        "looseGroups": sum(loose_sizes.values()),
        "looseGroupsBySize": dict(sorted(loose_sizes.items())),
        "visibleLooseGroupsBySize": dict(sorted(loose_visible.items())),
        "hiddenLooseGroupsBySize": dict(sorted(loose_hidden.items())),
        "coverageIssues": coverage_issues,
        "dictionaryStrokeCountIssues": dictionary_count_issues,
        "duplicateSvgPathIssues": duplicate_path_issues,
        "partsWithoutRussianName": missing_names,
        "missingRanks": sorted(set(range(from_rank, to_rank + 1)) - {row["rank"] for row in rows}),
    }

    return {
        "range": {"fromRank": from_rank, "toRank": to_rank},
        "source": {
            "logic": "work/kanji-app2/index.html",
            "logicSha256": logic_hash,
            "kanji": "work/kanji-app2/kanji.json",
            "names": "work/kanji-app2/names.json",
        },
        "method": {
            "range": "Границы включены. Отбор дзёё и порядок по частоте взяты из buildIndex.",
            "strokes": "Номера с единицы в порядке дерева v. Каждому пути присваивается отдельный номер.",
            "loose": "Безымянные группы из partsOf. Наличие русского имени для остальных частей проверяется отдельно.",
            "wholeSign": "Результат эвристики wholeSign. Одночастные знаки тоже могут не выводить формулу.",
            "showsFormula": "Условие hasF из viewKanji. Скрытые группы остаются в аудите.",
            "manualRecommendations": "Индексы черт проверены на полное покрытие. Проверка не оценивает сходство форм.",
        },
        "summary": summary,
        "manualRecommendations": recommendations,
        "kanji": rows,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--from-rank", type=int, default=1, help="Первый ранг частоты, включительно.")
    parser.add_argument("--to-rank", type=int, default=500, help="Последний ранг частоты, включительно.")
    destination = parser.add_mutually_exclusive_group()
    destination.add_argument("--output", type=Path, help="Записать отчёт по указанному пути.")
    destination.add_argument("--check", action="store_true", help="Сверить сохранённый отчёт топ-500.")
    args = parser.parse_args()
    if not 1 <= args.from_rank <= args.to_rank:
        parser.error("Требуется диапазон 1 <= from-rank <= to-rank.")
    default_range = (args.from_rank, args.to_rank) == (1, 500)
    if args.check and not default_range:
        parser.error("--check применяется к сохранённому отчёту топ-500.")

    sys.stdout.reconfigure(encoding="utf-8")
    try:
        report = make_report(args.from_rank, args.to_rank)
    except subprocess.CalledProcessError as error:
        parser.exit(1, error.stderr)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    content = json.dumps(report, ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if not REPORT.is_file() or REPORT.read_bytes() != content.encode("utf-8"):
            parser.exit(1, "Отчёт устарел. Запустите python audit/composition.py.\n")
    elif output := args.output or (REPORT if default_range else None):
        output.write_bytes(content.encode("utf-8"))
    else:
        print(content, end="")
    return int(bool(report["summary"]["coverageIssues"]))


if __name__ == "__main__":
    sys.exit(main())
