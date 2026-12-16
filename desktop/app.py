import re
import tempfile
from pathlib import Path

import streamlit as st

import core

OUT_DIR = Path(__file__).parent / "outputs"
OUT_DIR.mkdir(exist_ok=True)

st.set_page_config(page_title="HCP Interview Transcriber", page_icon="🎙️", layout="wide")
st.title("🎙️ HCP Interview Transcriber")
st.caption("Free and offline: Whisper runs on this computer and the audio never leaves it. "
           "You get an Excel transcript plus a Claude package (prompt + DG + transcript) to upload to Claude for the analysis.")

MODELS = {
    "small.en: fast, good (recommended)": "small.en",
    "medium.en: slower, better with medical terms": "medium.en",
    "large-v3: slowest, best accuracy, any language": "large-v3",
    "base.en: very fast, rough draft only": "base.en",
}

with st.sidebar:
    st.header("Settings")
    model_label = st.selectbox("Whisper model", list(MODELS))
    st.caption("The first run of each model downloads it once (small ≈ 0.5 GB, medium ≈ 1.5 GB, large ≈ 3 GB).")
    key_terms = st.text_area("Key terms (optional)",
                             placeholder="e.g. daraxonrasib, KRAS G12C, FOLFIRINOX, gemcitabine, nab-paclitaxel, NCCN",
                             help="Drug, trial and disease names. Helps Whisper spell them correctly.")

col1, col2 = st.columns(2)
with col1:
    audios = st.file_uploader("1. Interview audio (one or more)",
                              type=["m4a", "mp3", "wav", "mp4", "aac", "ogg", "flac", "webm", "wma"],
                              accept_multiple_files=True)
    dg_file = st.file_uploader("2. Discussion guide (.docx / .pdf / .txt)", type=["docx", "pdf", "txt", "md"])
with col2:
    context = st.text_area("3. Study context (optional)", height=180,
                           placeholder="Client / product / indication / objectives, e.g.\n"
                                       "Product X, 2L metastatic PDAC, US oncologists.\n"
                                       "Objectives: current treatment flow, unmet needs, reaction to TPP, expected share.")

if "results" not in st.session_state:
    st.session_state.results = {}

if st.button("▶ Transcribe", type="primary", disabled=not audios):
    dg_text = core.read_document(dg_file.name, dg_file.getvalue()) if dg_file else ""
    model_name = MODELS[model_label]
    for up in audios:
        stem = Path(up.name).stem
        respondent = re.sub(r"^[0-9a-f]{8}-", "", stem).replace("_", " ")
        st.subheader(up.name)
        bar = st.progress(0.0, text="Loading model… (first run downloads it)")
        with tempfile.NamedTemporaryFile(suffix=Path(up.name).suffix, delete=False) as tmp:
            tmp.write(up.getvalue())
            tmp_path = tmp.name
        try:
            segments, info = core.transcribe(tmp_path, model_name, key_terms,
                                             progress=lambda f, t: bar.progress(f, text=t))
        except Exception as e:
            st.error(f"Transcription failed: {e}")
            continue
        finally:
            Path(tmp_path).unlink(missing_ok=True)
        bar.progress(1.0, text="Done")
        meta = dict(file=up.name, respondent=respondent, **info)
        xlsx = core.build_excel(meta, segments)
        pkg = core.build_package(meta, segments, dg_text, context, key_terms)
        (OUT_DIR / f"{stem} - Transcript.xlsx").write_bytes(xlsx)
        (OUT_DIR / f"{stem} - Claude package.md").write_text(pkg, encoding="utf-8")
        st.session_state.results[up.name] = dict(stem=stem, xlsx=xlsx, pkg=pkg, segments=segments)

for name, r in st.session_state.results.items():
    st.divider()
    st.markdown(f"### ✅ {name}")
    c1, c2 = st.columns(2)
    c1.download_button("⬇ Excel transcript", r["xlsx"], f"{r['stem']} - Transcript.xlsx",
                       mime="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                       key=f"x{name}")
    c2.download_button("⬇ Claude package (.md)", r["pkg"].encode("utf-8"), f"{r['stem']} - Claude package.md",
                       mime="text/markdown", key=f"p{name}")
    st.caption(f"Also saved in: {OUT_DIR}")
    with st.expander("Preview transcript"):
        for p in core.paragraphs(r["segments"])[:40]:
            st.markdown(f"`{core.ts(p['start'])}` {p['text']}")

if st.session_state.results:
    st.divider()
    st.markdown("### Next: get the analysis from Claude")
    st.markdown("Open a new chat on claude.ai, attach the **Claude package (.md)** file and paste this prompt "
                "(use the copy icon at the top right of the box):")
    st.code(core.SHORT_CHAT_PROMPT, language=None)
    with st.expander("Full analysis prompt (already inside the package file)"):
        st.code(core.PROMPT, language=None)
