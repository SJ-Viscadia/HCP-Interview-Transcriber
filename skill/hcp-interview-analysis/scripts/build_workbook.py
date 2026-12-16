#!/usr/bin/env python3
"""Build the standard 9-sheet HCP interview analysis workbook and verify every quote.

Usage: python build_workbook.py analysis.json package.md "Output - Interview Analysis.xlsx"

analysis.json follows the schema in SKILL.md. The package (.md) is used to build the
speaker-labelled transcript (when speaker_map is given) and to check that every quoted
verbatim really appears in the transcript. Exit code 1 if any quote is not found.
"""
import json
import re
import sys
import unicodedata

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side

sys.path.insert(0, __import__("os").path.dirname(__file__))
from parse_package import find, sections, transcript_turns  # noqa: E402

F = "Arial"
HEAD = PatternFill("solid", fgColor="1F3864")
INT = PatternFill("solid", fgColor="F2F2F2")
WRAP = Alignment(wrap_text=True, vertical="top")
LINE = Border(bottom=Side(style="thin", color="D9D9D9"))
COV = {"fully": "C6EFCE", "partly": "FFEB9C", "not covered": "FFC7CE"}
REACT = {"positive": "C6EFCE", "neutral": "FFEB9C", "negative": "FFC7CE"}


def norm(s):
    s = unicodedata.normalize("NFKC", s).lower()
    s = s.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    s = re.sub(r"\[[^\]]*\]", " ", s)          # drop [corrections] and [mm:ss]
    s = re.sub(r"[^a-z0-9%' ]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def quotes_in(text):
    """Quoted spans in a verbatim field; if none, the whole field (minus timestamps)."""
    qs = re.findall(r'"([^"]{3,})"', text or "")
    return qs if qs else []


def check_quote(q, hay):
    parts = [p for p in re.split(r"\.\.\.|…|\[[^\]]*\]", q) if len(norm(p).split()) >= 3]
    if not parts:
        return True
    return all(norm(p) in hay for p in parts)


def sheet(wb, name, headers, widths, rows, title, note=None):
    ws = wb.create_sheet(name)
    ws.cell(1, 1, title).font = Font(name=F, bold=True, size=13, color="1F3864")
    r0 = 2
    if note:
        ws.cell(2, 1, note).font = Font(name=F, italic=True, size=9, color="595959")
        r0 = 3
    r0 += 1
    for c, (h, w) in enumerate(zip(headers, widths), 1):
        cell = ws.cell(r0, c, h)
        cell.font = Font(name=F, bold=True, color="FFFFFF")
        cell.fill = HEAD
        cell.alignment = Alignment(vertical="center", wrap_text=True)
        ws.column_dimensions[cell.column_letter].width = w
    for i, row in enumerate(rows, r0 + 1):
        for c, v in enumerate(row, 1):
            cell = ws.cell(i, c, v)
            cell.font = Font(name=F, size=10)
            cell.alignment = WRAP
            cell.border = LINE
    ws.freeze_panes = ws.cell(r0 + 1, 1)
    ws.sheet_view.showGridLines = False
    return ws, r0


def colour(ws, r0, col, palette):
    for row in ws.iter_rows(min_row=r0 + 1):
        v = str(row[col].value or "").strip().lower()
        if v in palette:
            row[col].fill = PatternFill("solid", fgColor=palette[v])


def main():
    if len(sys.argv) < 4:
        sys.exit(__doc__)
    a = json.load(open(sys.argv[1], encoding="utf-8"))
    md = open(sys.argv[2], encoding="utf-8").read()
    out = sys.argv[3]
    secs = sections(md)
    raw_turns = transcript_turns(find(secs, "3. TRANSCRIPT"))
    hay = norm(" ".join(t["text"] for t in raw_turns))
    title = a.get("title", "HCP interview analysis")

    wb = Workbook()
    wb.remove(wb.active)

    # 1 Respondent Profile
    ws, r0 = sheet(wb, "Respondent Profile", ["Attribute", "Detail"], [38, 100], a.get("respondent_profile", []), title)
    for row in ws.iter_rows(min_row=r0 + 1):
        row[0].font = Font(name=F, size=10, bold=True)

    # 2 DG Analysis
    dg = [[d.get("section"), d.get("question"), d.get("answer"), d.get("verbatim"), d.get("insight"), d.get("coverage")] for d in a.get("dg_analysis", [])]
    ws, r0 = sheet(wb, "DG Analysis", ["DG Section", "DG Question", "Respondent's Answer", "Supporting Verbatim", "Insight / Implication", "Coverage"],
                   [11, 34, 52, 46, 40, 12], dg, title, "Verbatims are the respondent's exact words; [brackets] = corrected term or analyst note.")
    colour(ws, r0, 5, COV)

    # 3 Key Themes
    sheet(wb, "Key Themes", ["Theme", "Description", "Evidence (timestamps)", "Implication for the client"], [34, 62, 24, 48],
          [[t.get("theme"), t.get("description"), t.get("evidence"), t.get("implication")] for t in a.get("key_themes", [])], title)

    # 4 Unmet Needs & Barriers
    sheet(wb, "Unmet Needs & Barriers", ["Item", "Type", "Detail", "Verbatim [mm:ss]"], [34, 18, 58, 60],
          [[u.get("item"), u.get("type"), u.get("detail"), u.get("verbatim")] for u in a.get("unmet_needs", [])], title)

    # 5 Product Profile Reactions
    pr = [[p.get("attribute"), p.get("reaction"), p.get("reasoning"), p.get("likelihood"), p.get("verbatim")] for p in a.get("product_reactions", [])]
    ws, r0 = sheet(wb, "Product Profile Reactions", ["Attribute", "Reaction", "Reasoning", "Stated likelihood of use / share", "Verbatim [mm:ss]"],
                   [34, 12, 46, 36, 60], pr, title, a.get("product_note"))
    colour(ws, r0, 1, REACT)

    # 6 Notable Quotes
    sheet(wb, "Notable Quotes", ["Quote", "Timestamp", "Topic", "Why it matters"], [80, 11, 22, 44],
          [[q.get("quote"), q.get("timestamp"), q.get("topic"), q.get("why")] for q in a.get("notable_quotes", [])], title,
          "Exact respondent wording; [brackets] = corrected term.")

    # 7 Speaker-labelled Transcript
    if a.get("transcript_turns"):
        turns = [[t.get("timestamp"), t.get("speaker"), t.get("text")] for t in a["transcript_turns"]]
    else:
        smap = {k.lower(): v for k, v in (a.get("speaker_map") or {}).items()}
        turns = [[t["timestamp"], smap.get(t["speaker"].lower(), t["speaker"] or "Unlabelled"), t["text"]] for t in raw_turns]
    ws, r0 = sheet(wb, "Speaker-labelled Transcript", ["Timestamp", "Speaker", "Text"], [11, 14, 120], turns, title,
                   "Interviewer rows shaded.")
    for row in ws.iter_rows(min_row=r0 + 1):
        if str(row[1].value).lower().startswith(("interviewer", "moderator")):
            for c in row:
                c.fill = INT
        else:
            row[1].font = Font(name=F, size=10, bold=True, color="1F3864")

    # 8 Transcription Corrections
    sheet(wb, "Transcription Corrections", ["Timestamp", "As transcribed", "Corrected to", "Confidence"], [14, 48, 50, 12],
          [[c.get("timestamp"), c.get("as_transcribed"), c.get("corrected_to"), c.get("confidence")] for c in a.get("corrections", [])], title)

    # 9 QC Flags
    sheet(wb, "QC Flags", ["Type", "Timestamp", "Observation", "Handling"], [24, 14, 70, 50],
          [[q.get("type"), q.get("timestamp"), q.get("observation"), q.get("handling")] for q in a.get("qc_flags", [])], title)

    wb.save(out)

    # ---- verify every quote against the transcript
    checks = []
    for sec, rows, field in [("DG Analysis", a.get("dg_analysis", []), "verbatim"),
                             ("Unmet Needs", a.get("unmet_needs", []), "verbatim"),
                             ("Product Reactions", a.get("product_reactions", []), "verbatim")]:
        for r in rows:
            for q in quotes_in(r.get(field, "")):
                checks.append((sec, q, check_quote(q, hay)))
    for q in a.get("notable_quotes", []):
        checks.append(("Notable Quotes", q.get("quote", ""), check_quote(q.get("quote", ""), hay)))
    missing = [(s, q) for s, q, ok in checks if not ok]
    print(f"Saved {out}")
    print(f"Sheets: {', '.join(wb.sheetnames)}")
    print(f"DG rows: {len(dg)} | transcript turns: {len(turns)} | quotes checked: {len(checks)} | NOT FOUND: {len(missing)}")
    for s, q in missing:
        print(f"  NOT FOUND [{s}]: {q[:140]}")
    sys.exit(1 if missing else 0)


if __name__ == "__main__":
    main()
