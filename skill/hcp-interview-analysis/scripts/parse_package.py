#!/usr/bin/env python3
"""Parse an HCP Interview Analysis Package (.md) and write the transcript as turns.

Usage: python parse_package.py <package.md> [turns.json]

Prints a short summary (sections, speakers, turn count, timestamps, notes) so the
analyst knows which transcript type they are dealing with.
"""
import json
import re
import sys

TURN = re.compile(r"^\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(?:([^:\n]{1,60}):\s)?(.*)$")


def sections(md):
    """Split the package into {heading: body} on '## ' headings."""
    out, cur, buf = {}, None, []
    for line in md.splitlines():
        if line.startswith("## "):
            if cur:
                out[cur] = "\n".join(buf).strip()
            cur, buf = line[3:].strip(), []
        else:
            buf.append(line)
    if cur:
        out[cur] = "\n".join(buf).strip()
    return out


def find(secs, prefix):
    for k, v in secs.items():
        if k.upper().startswith(prefix.upper()):
            return v
    return ""


def transcript_turns(transcript_text):
    turns = []
    for para in re.split(r"\n\s*\n", transcript_text):
        para = para.strip()
        if not para:
            continue
        m = TURN.match(para.replace("\n", " "))
        if m:
            ts, spk, text = m.group(1), (m.group(2) or "").strip(), m.group(3).strip()
            # a "speaker" with sentence punctuation is really text (e.g. "Yes. So: ...")
            if spk and (len(spk.split()) > 5 or re.search(r"[.?!,]", spk)):
                text, spk = f"{spk}: {text}", ""
            turns.append({"timestamp": ts, "speaker": spk, "text": text})
        elif turns:
            turns[-1]["text"] += " " + para
        else:
            turns.append({"timestamp": "", "speaker": "", "text": para})
    return turns


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    md = open(sys.argv[1], encoding="utf-8").read()
    secs = sections(md)
    tr = find(secs, "3. TRANSCRIPT")
    turns = transcript_turns(tr)
    speakers = sorted({t["speaker"] for t in turns if t["speaker"]})
    summary = {
        "sections": list(secs.keys()),
        "has_guide": bool(find(secs, "2. DISCUSSION GUIDE")) and "No discussion guide was attached" not in find(secs, "2. DISCUSSION GUIDE"),
        "has_notes": bool(find(secs, "4. SUPPORTING NOTES")),
        "turns": len(turns),
        "speakers": speakers,
        "transcript_type": "speaker-labelled" if speakers else "unlabelled (e.g. Whisper): build transcript_turns yourself",
        "timestamps": sum(1 for t in turns if t["timestamp"]),
        "first_ts": turns[0]["timestamp"] if turns else None,
        "last_ts": turns[-1]["timestamp"] if turns else None,
        "words": sum(len(t["text"].split()) for t in turns),
    }
    print(json.dumps(summary, indent=2))
    if len(sys.argv) > 2:
        json.dump(turns, open(sys.argv[2], "w", encoding="utf-8"), indent=1, ensure_ascii=False)
        print(f"wrote {len(turns)} turns to {sys.argv[2]}")


if __name__ == "__main__":
    main()
