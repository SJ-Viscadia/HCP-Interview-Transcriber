# HCP Interview Transcriber

Turns recorded HCP interviews into an **Excel transcript** and a **Claude package** (analysis prompt + discussion guide + transcript). Attach the package to a claude.ai chat to get a full analysis workbook: DG analysis, themes, unmet needs, product reactions, quotes, a speaker-labelled transcript and QC flags.

Two versions:

| | Web (this folder) | Desktop (`desktop/`) |
|---|---|---|
| Runs | In the browser, deployed on Vercel | On your PC (Python + Streamlit) |
| Whisper | Transformers.js (WebGPU / WASM) + Silero VAD | faster-whisper (CPU) + Silero VAD |
| Audio leaves the computer? | No | No |
| Cost | Free | Free |

## Web version: deploy on Vercel
1. vercel.com > Add New > Project > import this repo.
2. Framework preset: **Other**. Leave the build command empty and the output directory as the repo root.
3. Deploy. `.vercelignore` keeps `desktop/` out of the site.

Use Chrome or Edge on a laptop or desktop. The first run downloads the Whisper model (a few hundred MB, from huggingface.co) and the browser caches it. Keep the tab open while it runs.

Files: `index.html` (page), `app.js` (logic), `worker.js` (Whisper), `lib.js` (Excel, Claude package, analysis `PROMPT`).

## Desktop version
See `desktop/README.md`. Double-click `Start (Windows).bat` or `Start (Mac).command`.

## Changing the analysis prompt
Edit `PROMPT` in `lib.js` (web) and in `desktop/core.py` (desktop), then redeploy or restart.
