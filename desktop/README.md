# HCP Interview Transcriber (free, runs offline)

Upload an interview recording and get:
1. **Excel transcript**: timestamped paragraphs, a blank Speaker column, raw segments.
2. **Claude package (.md)**: analysis prompt + discussion guide + transcript in one file. Attach it to a claude.ai chat to get the full analysis Excel.

## One-time setup
1. Install **Python 3.10-3.12** from python.org. On Windows, tick **"Add Python to PATH"** during install.
2. Unzip this folder somewhere, e.g. Documents\hcp-transcriber.

## Run it
- **Windows:** double-click `Start (Windows).bat`
- **Mac:** double-click `Start (Mac).command`. The first time, right-click > Open.

The first run installs packages (a few minutes). The browser then opens at http://localhost:8501.
The first transcription downloads the Whisper model once, from huggingface.co. After that it works offline.

## Use it
1. Choose the audio file(s), the discussion guide (.docx/.pdf/.txt) and, optionally, the study context and key drug/disease terms.
2. Click **Transcribe**. Rough CPU speed for a 45-minute interview: small.en ~10-20 min, medium.en ~30-60 min.
3. Download the Excel transcript and the Claude package. Copies are also saved in the `outputs` folder.
4. On claude.ai, start a new chat, attach the package .md file and paste the short prompt the app shows.
   Claude returns an analysis workbook (DG analysis, themes, unmet needs, product reactions, quotes,
   speaker-labelled transcript, term corrections) plus an executive summary.

## Notes
- Speaker labels aren't detected automatically. Claude infers Interviewer vs Respondent in the analysis step.
- Check your client/compliance rules before uploading interview content to any external tool, Claude included.
