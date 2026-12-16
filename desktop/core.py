"""Core logic: transcription, discussion-guide reading, Excel + Claude package builders."""
import io
import datetime as dt
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill, Border, Side

PAUSE_FOR_NEW_PARAGRAPH = 1.5  # seconds of silence that starts a new paragraph


# ---------------------------------------------------------------- helpers
def ts(seconds: float) -> str:
    seconds = int(round(seconds))
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    return f"{h:d}:{m:02d}:{s:02d}" if h else f"{m:02d}:{s:02d}"


def paragraphs(segments):
    """Merge Whisper segments into paragraphs, splitting on pauses (often speaker changes)."""
    out = []
    for seg in segments:
        if out and seg["start"] - out[-1]["end"] < PAUSE_FOR_NEW_PARAGRAPH:
            out[-1]["text"] += " " + seg["text"]
            out[-1]["end"] = seg["end"]
        else:
            out.append(dict(start=seg["start"], end=seg["end"], text=seg["text"]))
    return out


# ---------------------------------------------------------------- transcription
_MODEL_CACHE = {}


def load_model(name: str):
    from faster_whisper import WhisperModel  # imported lazily so the rest is testable
    if name not in _MODEL_CACHE:
        _MODEL_CACHE[name] = WhisperModel(name, device="cpu", compute_type="int8")
    return _MODEL_CACHE[name]


def decode_audio(path, sr=16000):
    """Decode any audio/video file to 16 kHz mono float32 (works with every PyAV version)."""
    import av
    import numpy as np
    resampler = av.AudioResampler(format="s16", layout="mono", rate=sr)
    chunks = []
    with av.open(str(path)) as container:
        stream = container.streams.audio[0]
        for packet in container.demux(stream):
            try:
                frames = packet.decode()
            except av.error.InvalidDataError:
                continue  # skip a damaged packet instead of failing the whole file
            for frame in frames:
                for f in resampler.resample(frame):
                    chunks.append(f.to_ndarray().reshape(-1))
        for f in resampler.resample(None):
            chunks.append(f.to_ndarray().reshape(-1))
    return np.concatenate(chunks).astype(np.float32) / 32768.0


def transcribe(audio_path, model_name="small.en", key_terms="", progress=None):
    """Returns (segments, info_dict). progress(fraction, text) is called as it goes."""
    model = load_model(model_name)
    initial_prompt = None
    if key_terms.strip():
        initial_prompt = ("Interview between a market researcher and a physician. Terms: "
                          + key_terms.strip())
    lang = "en" if model_name.endswith(".en") else None
    if progress:
        progress(0.0, "Reading audio...")
    audio = decode_audio(audio_path)
    seg_iter, info = model.transcribe(
        audio, language=lang, beam_size=5, vad_filter=True,
        initial_prompt=initial_prompt, condition_on_previous_text=True,
    )
    segments = []
    for s in seg_iter:
        text = s.text.strip()
        if text:
            segments.append(dict(start=s.start, end=s.end, text=text))
        if progress and info.duration:
            progress(min(s.end / info.duration, 1.0), f"Transcribed {ts(s.end)} of {ts(info.duration)}")
    return segments, dict(duration=info.duration, language=info.language, model=model_name)


# ---------------------------------------------------------------- discussion guide
def read_document(name: str, data: bytes) -> str:
    ext = Path(name).suffix.lower()
    if ext == ".docx":
        # Walk every paragraph in body order, including text inside tables, content
        # controls and tracked insertions (python-docx's .paragraphs/.text skip these).
        import docx
        from docx.oxml.ns import qn
        body = docx.Document(io.BytesIO(data)).element.body
        lines = []
        for p in body.iter(qn("w:p")):
            txt = "".join(t.text or "" for t in p.iter(qn("w:t"))).strip()
            if txt:
                lines.append(txt)
        return "\n".join(lines)
    if ext == ".pdf":
        from pypdf import PdfReader
        r = PdfReader(io.BytesIO(data))
        return "\n".join((p.extract_text() or "") for p in r.pages)
    return data.decode("utf-8", errors="replace")


# ---------------------------------------------------------------- Excel
HEAD_FILL = PatternFill("solid", fgColor="1F3864")
HEAD_FONT = Font(bold=True, color="FFFFFF")
THIN = Border(bottom=Side(style="thin", color="D9D9D9"))
WRAP = Alignment(wrap_text=True, vertical="top")


def _header(ws, headers, widths):
    ws.append(headers)
    for i, (cell, w) in enumerate(zip(ws[1], widths), start=1):
        cell.fill, cell.font = HEAD_FILL, HEAD_FONT
        cell.alignment = Alignment(vertical="center")
        ws.column_dimensions[cell.column_letter].width = w
    ws.freeze_panes = "A2"


def build_excel(meta, segments) -> bytes:
    wb = Workbook()

    ws = wb.active
    ws.title = "Summary"
    ws.column_dimensions["A"].width = 24
    ws.column_dimensions["B"].width = 70
    rows = [
        ("Interview file", meta["file"]),
        ("Respondent", meta.get("respondent") or ""),
        ("Duration", ts(meta["duration"])),
        ("Words", sum(len(s["text"].split()) for s in segments)),
        ("Whisper model", meta["model"]),
        ("Transcribed on", dt.datetime.now().strftime("%d-%b-%Y %H:%M")),
        ("Note", "Automatic transcript. Speaker labels are not detected - fill the Speaker "
                 "column if needed, or let Claude infer them from the Claude package file. "
                 "Check drug names and medical terms."),
    ]
    for k, v in rows:
        ws.append([k, v])
    for r in ws.iter_rows():
        r[0].font = Font(bold=True)
        r[1].alignment = WRAP

    ws = wb.create_sheet("Transcript")
    _header(ws, ["#", "Start", "End", "Speaker", "Text"], [6, 10, 10, 14, 110])
    for i, p in enumerate(paragraphs(segments), start=1):
        ws.append([i, ts(p["start"]), ts(p["end"]), "", p["text"]])
    for row in ws.iter_rows(min_row=2):
        for c in row:
            c.alignment, c.border = WRAP, THIN

    ws = wb.create_sheet("Segments (raw)")
    _header(ws, ["#", "Start (s)", "End (s)", "Text"], [6, 10, 10, 110])
    for i, s in enumerate(segments, start=1):
        ws.append([i, round(s["start"], 2), round(s["end"], 2), s["text"]])
    for row in ws.iter_rows(min_row=2):
        row[3].alignment = WRAP

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


# ---------------------------------------------------------------- Claude package
PROMPT = """You are a senior pharmaceutical primary market research analyst. Below is (1) the study context, (2) the discussion guide (DG), and (3) an automatic transcript of one in-depth interview (IDI) with a healthcare professional (HCP).

About the transcript:
- It was made by Whisper speech-to-text. It has timestamps but NO speaker labels. Work out who is the Interviewer (moderator) and who is the Respondent (HCP) from context. A paragraph can contain both speakers.
- Drug names, trial names and medical terms may be misheard. Correct them where the context makes the intended term clear (use the key terms and the DG), and list every correction you made.

Your task: analyse the interview against the discussion guide and give me a downloadable Excel workbook (.xlsx) with these sheets:

1. "Respondent Profile": specialty, practice setting, years in practice, patient volume, and any other screener-type facts the HCP mentions (write "Not stated" where absent).
2. "DG Analysis": one row per DG question, in DG order. Columns: DG Section | DG Question | Respondent's Answer (concise summary in your own words) | Supporting Verbatim (exact words, with [mm:ss] timestamp) | Insight / Implication | Coverage (Fully / Partly / Not covered). If a question was not asked or not answered, mark "Not covered" and do not guess.
3. "Key Themes": the 5-8 most important themes. Columns: Theme | Description | Evidence (timestamps) | Implication for the client.
4. "Unmet Needs & Barriers": Item | Type (Unmet need / Barrier / Driver) | Detail | Verbatim [mm:ss].
5. "Product / Profile Reactions" (if a product profile, TPP or stimulus was tested): Attribute | Reaction (Positive / Neutral / Negative) | Reasoning | Stated likelihood of use or share, if given | Verbatim [mm:ss]. If none was tested, write "No product stimulus tested".
6. "Notable Quotes": the 10-15 most report-ready verbatims. Columns: Quote | Timestamp | Topic | Why it matters.
7. "Speaker-labelled Transcript": the full transcript split into turns. Columns: Timestamp | Speaker (Interviewer / Respondent) | Text (with corrected terms).
8. "Transcription Corrections": Timestamp | As transcribed | Corrected to | Confidence.
9. "QC Flags": moderator leading questions or numbers suggested by the moderator (check against the DG's moderator instructions), respondent contradictions, ambiguous figures, and DG coverage gaps. Columns: Type | Timestamp | Observation | Handling.

Rules:
- Use only what is in the transcript. Never invent facts, numbers or quotes. Verbatims must be the respondent's actual words, not the interviewer's.
- Keep summaries short and specific (numbers, drug names, patient types), written for a client-facing deliverable.
- Where the respondent is uncertain or contradicts themselves, say so.

If the hcp-interview-analysis skill is available, use it to build and check the workbook (it fixes the sheet layout and verifies every quote against the transcript).

After the workbook, give me a short executive summary in chat: the top 5 takeaways in 5 bullets, plus anything surprising or worth probing in later interviews."""


def build_package(meta, segments, dg_text="", context="", key_terms="") -> str:
    lines = ["# HCP Interview - Analysis Package", "",
             f"- Interview file: {meta['file']}",
             f"- Respondent: {meta.get('respondent') or 'Not specified'}",
             f"- Duration: {ts(meta['duration'])}",
             f"- Transcribed: {dt.datetime.now():%d-%b-%Y} with Whisper ({meta['model']})", "",
             "## INSTRUCTIONS FOR CLAUDE", "", PROMPT, "",
             "## 1. STUDY CONTEXT", "",
             context.strip() or "Not provided - infer the product, indication and objectives from the DG and transcript.", ""]
    if key_terms.strip():
        lines += [f"Key terms (correct spellings): {key_terms.strip()}", ""]
    lines += ["## 2. DISCUSSION GUIDE", "",
              dg_text.strip() or "No discussion guide was attached. Structure the analysis by the topics the interview actually covered.",
              "", "## 3. TRANSCRIPT", ""]
    for p in paragraphs(segments):
        lines.append(f"[{ts(p['start'])}] {p['text']}")
        lines.append("")
    lines.append("## END OF PACKAGE")
    return "\n".join(lines)


SHORT_CHAT_PROMPT = ("I've attached an HCP interview analysis package (instructions, discussion guide "
                     "and transcript). Please follow the INSTRUCTIONS FOR CLAUDE section in the file "
                     "exactly (use the hcp-interview-analysis skill if you have it) and give me the Excel "
                     "workbook plus the executive summary.")
