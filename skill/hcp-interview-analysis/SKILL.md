---
name: hcp-interview-analysis
description: Build the standard HCP interview analysis workbook (.xlsx) from an interview transcript and discussion guide. Use whenever the user attaches an "HCP Interview - Analysis Package" (.md from the HCP Interview Transcriber) or a qualitative interview transcript plus discussion guide and asks for the analysis, DG analysis, key themes, quotes or QC flags.
---

# HCP interview analysis workbook

Turns one in-depth interview (IDI) into a client-ready Excel workbook with 9 fixed sheets, in a fixed style, so every interview in a study looks the same and can be compared side by side.

Input is usually an **analysis package** (.md) made by the HCP Interview Transcriber. It has these sections:
`## INSTRUCTIONS FOR CLAUDE`, `## 1. STUDY CONTEXT`, `## 2. DISCUSSION GUIDE`, `## 3. TRANSCRIPT`, and sometimes `## 4. SUPPORTING NOTES`.
If the user gives a transcript and guide as separate files instead, treat them the same way.

## Workflow

1. **Read the package.** Run `python scripts/parse_package.py <package.md> turns.json`.
   It prints what the package contains (speakers, turn count, timestamps, whether notes exist) and writes the transcript as turns.
   Then read the whole package yourself: the guide, the transcript and any notes. The package's own INSTRUCTIONS section overrides anything here if they conflict.
2. **Work out the transcript type** from the parser output:
   - *Speaker-labelled* (for example "Alena Moderator" / "physician"): map each label to Interviewer or Respondent in `speaker_map`. The script builds the transcript sheet for you.
   - *Whisper / unlabelled* (no speakers): split the text into turns yourself and put them in `transcript_turns`, with speaker "Interviewer" or "Respondent" and the paragraph timestamp. Lightly clean the text only to fix misheard terms; never add words that weren't said.
3. **Analyse against the discussion guide** and write `analysis.json` following the schema below. Rules:
   - **One `dg_analysis` row per guide question, in guide order**, P1 and P2, using the guide's own IDs (A1, B3, C3…). If the moderator asked something that isn't in the guide, add it with "(added)" after the section ID. If a question wasn't asked, mark it "Not covered" and don't guess.
   - **Coverage** is exactly "Fully", "Partly" or "Not covered".
   - **Verbatims are the respondent's exact words**, in double quotes, with a `[mm:ss]` timestamp in front: `[10:22] "probably six receives TORI"`. Copy them character for character from the transcript (misspellings included) and put any correction in [brackets]. Never quote the interviewer as the respondent.
   - **Numbers:** report them as individual estimates, with the denominator. If the moderator suggested the number and the respondent only agreed, say so in the answer and raise a QC flag.
   - **Guide rules:** check the moderator against the guide's instructions (for example "never suggest a number" or "fixed denominator of 10"). Every breach goes in `qc_flags`.
   - **Supporting notes** (for example an AI call summary) are secondary. Base everything on the transcript, and add a QC flag for anything in the notes that the transcript doesn't support.
   - **Writing:** keep summaries short, specific and client-ready: drug names, patient types, numbers.
4. **Build the workbook.** Run `python scripts/build_workbook.py analysis.json <package.md> "<Respondent> - Interview Analysis.xlsx"`.
   The script applies the house style and then **checks every quoted verbatim against the transcript**. If it reports any `NOT FOUND` quotes, fix them in analysis.json (copy the exact words, or shorten the quote) and run it again. Don't deliver until it reports 0 missing.
5. **Deliver** the .xlsx, then a short executive summary in chat:
   - the top 5 takeaways as 5 bullets;
   - anything surprising or worth probing in later interviews;
   - any QC issues the reader must know about (for example moderator-suggested numbers).

## analysis.json schema

```json
{
  "title": "HCP 1 (Dr. Jennifer Wu) | Helsinn US R/M NPC qual IDI | 42:21",
  "respondent_profile": [["Specialty", "Not stated"], ["Practice setting", "..."]],
  "dg_analysis": [
    {"section": "A1", "question": "...", "answer": "...", "verbatim": "[02:25] \"...\"", "insight": "...", "coverage": "Fully"}
  ],
  "key_themes": [{"theme": "...", "description": "...", "evidence": "02:05, 10:22", "implication": "..."}],
  "unmet_needs": [{"item": "...", "type": "Barrier", "detail": "...", "verbatim": "[07:14] \"...\""}],
  "product_reactions": [{"attribute": "...", "reaction": "Negative", "reasoning": "...", "likelihood": "...", "verbatim": "[21:43] \"...\""}],
  "product_note": "Product X = blinded TPP shown at 19:04",
  "notable_quotes": [{"quote": "...", "timestamp": "10:22", "topic": "...", "why": "..."}],
  "speaker_map": {"Alena Moderator": "Interviewer", "physician": "Respondent"},
  "transcript_turns": [{"timestamp": "00:17", "speaker": "Interviewer", "text": "..."}],
  "corrections": [{"timestamp": "02:52", "as_transcribed": "cisgen", "corrected_to": "cis-gem (cisplatin + gemcitabine)", "confidence": "High"}],
  "qc_flags": [{"type": "Moderator anchoring", "timestamp": "26:25", "observation": "...", "handling": "..."}]
}
```

- `type` in `unmet_needs` is one of: Unmet need, Barrier, Driver, Driver (competitor).
- `reaction` in `product_reactions` is Positive, Neutral or Negative. If no product profile was shown, use one row with attribute "No product stimulus tested".
- Give either `speaker_map` (labelled transcripts) or `transcript_turns` (unlabelled ones). If both are given, `transcript_turns` wins.
- Aim for 10–15 `notable_quotes` and 5–8 `key_themes`.
- In `notable_quotes`, the `quote` field is the exact words with no quotation marks around them.

## The 9 sheets the script builds (don't rename them)

1. Respondent Profile
2. DG Analysis (Coverage coloured green, amber or red)
3. Key Themes
4. Unmet Needs & Barriers
5. Product Profile Reactions (Reaction coloured)
6. Notable Quotes
7. Speaker-labelled Transcript (Interviewer rows shaded)
8. Transcription Corrections
9. QC Flags

All sheets use Arial, a navy header row, wrapped text, frozen headers and a title line.
