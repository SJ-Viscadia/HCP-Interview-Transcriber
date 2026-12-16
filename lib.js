// Pure helpers shared by the page (and testable in Node).

export const PAUSE_FOR_NEW_PARAGRAPH = 1.5;

export function ts(seconds) {
  seconds = Math.round(seconds);
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  const p = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(s)}` : `${p(m)}:${p(s)}`;
}

export function paragraphs(segments) {
  const out = [];
  for (const seg of segments) {
    const last = out[out.length - 1];
    if (last && seg.start - last.end < PAUSE_FOR_NEW_PARAGRAPH) {
      last.text += " " + seg.text;
      last.end = seg.end;
    } else {
      out.push({ start: seg.start, end: seg.end, text: seg.text });
    }
  }
  return out;
}

/** Split audio into <=30 s blocks (one Whisper window each), cutting at the quietest point near each boundary.
 *  No overlap between blocks, so no text is duplicated when blocks are joined. */
export function planBlocks(audio, sr = 16000, blockSec = 26, searchSec = 3.5) {
  const blocks = [];
  const win = Math.floor(0.3 * sr);
  let start = 0;
  while (start < audio.length) {
    let target = start + blockSec * sr;
    if (start + 29.5 * sr >= audio.length) {
      blocks.push([start, audio.length]);
      break;
    }
    let best = target, bestE = Infinity;
    const lo = Math.max(start + 15 * sr, target - searchSec * sr);
    const hi = Math.min(audio.length - win, start + Math.floor(29.5 * sr) - win);
    for (let i = lo; i < hi; i += Math.floor(win / 2)) {
      let e = 0;
      for (let j = i; j < i + win; j += 8) e += audio[j] * audio[j];
      if (e < bestE) { bestE = e; best = i + Math.floor(win / 2); }
    }
    blocks.push([start, best]);
    start = best;
  }
  return blocks;
}

/** Collapse Whisper repetition loops: the same sentence 3+ times in a row is kept once. */
export function collapseRepeats(text) {
  const parts = text.match(/[^.!?]+[.!?]*\s*/g) || [text];
  const out = [];
  let run = 0;
  for (const p of parts) {
    const k = p.trim().toLowerCase();
    const prev = out.length ? out[out.length - 1].trim().toLowerCase() : null;
    if (k && k === prev) { run++; if (run >= 1) { out._dup = (out._dup || 0) + 1; continue; } }
    else run = 0;
    out.push(p);
  }
  // only drop repeats when a sentence occurred 3+ times in a row; otherwise keep original
  return out._dup >= 2 ? out.join("").trim() : text.trim();
}

/** Seconds of speech in audio[s:e], using 30 ms frames above an adaptive loudness threshold. */
export function speechProfile(audio, sr = 16000) {
  const hop = Math.floor(0.03 * sr), n = Math.floor(audio.length / hop);
  const rms = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    let e = 0;
    for (let i = f * hop; i < (f + 1) * hop; i += 2) e += audio[i] * audio[i];
    rms[f] = Math.sqrt(e / (hop / 2));
  }
  const sorted = Float32Array.from(rms).sort();
  const thr = Math.max(0.006, 0.15 * sorted[Math.floor(n * 0.95)]);
  return { hop, rms, thr };
}
export function speechSeconds(profile, s, e) {
  let c = 0;
  for (let f = Math.floor(s / profile.hop); f < Math.min(profile.rms.length, Math.floor(e / profile.hop)); f++) if (profile.rms[f] > profile.thr) c++;
  return (c * profile.hop) / 16000;
}
export const wordCount = (segs) => segs.reduce((a, x) => a + x.text.split(/\s+/).filter(Boolean).length, 0);

/** Whole-transcript cleanup: drop Whisper's silence hallucination "You", and keep only one of
 *  3+ identical consecutive segments (e.g. "Okay." x 21 while the respondent reads a slide). */
export function tidySegments(segs) {
  const out = [];
  for (let i = 0; i < segs.length; i++) {
    const t = segs[i].text.trim();
    if (/^you\.?$/i.test(t)) continue;
    let j = i;
    while (j + 1 < segs.length && segs[j + 1].text.trim().toLowerCase() === t.toLowerCase()) j++;
    if (j - i + 1 >= 3) { out.push({ ...segs[i], end: segs[j].end }); i = j; continue; }
    out.push(segs[i]);
  }
  return out;
}

/**
 * Turn VAD speech ranges (seconds) into Whisper windows of <=maxSec of speech only.
 * Silences between ranges are removed (replaced by a short gap), which is what stops
 * Whisper inventing "Okay. Okay." or "You" in quiet stretches. Each window keeps a map
 * from its own time back to the original recording time.
 */
export function buildSpeechWindows(audio, sr, ranges, { maxSec = 28, pad = 0.2, joinGap = 0.3, mergeGap = 0.3 } = {}) {
  const dur = audio.length / sr;
  // pad, clamp, merge close ranges
  const merged = [];
  for (const [s0, e0] of ranges) {
    const s = Math.max(0, s0 - pad), e = Math.min(dur, e0 + pad);
    const last = merged[merged.length - 1];
    if (last && s - last[1] < mergeGap) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  // split ranges longer than maxSec at their quietest points
  const pieces = [];
  for (const [s, e] of merged) {
    if (e - s <= maxSec) { pieces.push([s, e]); continue; }
    const a0 = Math.floor(s * sr), sub = audio.subarray(a0, Math.floor(e * sr));
    for (const [bs, be] of planBlocks(sub, sr)) pieces.push([(a0 + bs) / sr, (a0 + be) / sr]);
  }
  // pack pieces into windows
  const windows = [];
  let cur = [], curLen = 0;
  const flush = () => {
    if (!cur.length) return;
    const total = Math.round((curLen) * sr);
    const buf = new Float32Array(total);
    const map = [];
    let off = 0;
    cur.forEach(([s, e], i) => {
      if (i) off += joinGap;
      const a = audio.subarray(Math.floor(s * sr), Math.floor(e * sr));
      buf.set(a.subarray(0, Math.max(0, Math.min(a.length, total - Math.round(off * sr)))), Math.round(off * sr));
      map.push({ off, orig: s, len: e - s });
      off += e - s;
    });
    windows.push({ audio: buf, map, start: cur[0][0], end: cur[cur.length - 1][1], speech: cur.reduce((t, [s, e]) => t + e - s, 0) });
    cur = []; curLen = 0;
  };
  for (const p of pieces) {
    const len = p[1] - p[0], add = (cur.length ? joinGap : 0) + len;
    if (cur.length && curLen + add > maxSec) flush();
    curLen += (cur.length ? joinGap : 0) + len;
    cur.push(p);
  }
  flush();
  return windows;
}

/** Map a time inside a speech window back to the original recording time. */
export function mapTime(map, t) {
  let m = map[0];
  for (const x of map) { if (x.off <= t + 1e-6) m = x; else break; }
  return m.orig + Math.min(Math.max(t - m.off, 0), m.len);
}

/** Whisper chunks from one speech window -> segments on the original timeline. */
export function windowSegments(chunks, win) {
  const winLen = win.map.at(-1).off + win.map.at(-1).len;
  const segs = [];
  chunks.forEach((c, i) => {
    const text = collapseRepeats(c.text);
    if (!text) return;
    const s = c.start ?? 0;
    const next = chunks[i + 1];
    const e = c.end != null ? c.end : next?.start != null ? next.start : winLen;
    const start = mapTime(win.map, s);
    segs.push({ start, end: Math.max(mapTime(win.map, e), start), text });
  });
  return segs;
}

export function cleanSegments(chunks, offset, blockEnd) {
  const segs = [];
  chunks.forEach((c, i) => {
    const text = collapseRepeats(c.text);
    if (!text) return;
    const start = offset + (c.start ?? 0);
    const next = chunks[i + 1];
    const end = c.end != null ? offset + c.end : next?.start != null ? offset + next.start : blockEnd;
    segs.push({ start, end: Math.max(end, start), text });
  });
  return segs;
}

export const PROMPT = `You are a senior pharmaceutical primary market research analyst. Below is (1) the study context, (2) the discussion guide (DG), and (3) an automatic transcript of one in-depth interview (IDI) with a healthcare professional (HCP).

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

After the workbook, give me a short executive summary in chat: the top 5 takeaways in 5 bullets, plus anything surprising or worth probing in later interviews.`;

export const SHORT_CHAT_PROMPT =
  "I've attached an HCP interview analysis package (instructions, discussion guide and transcript). " +
  "Please follow the INSTRUCTIONS FOR CLAUDE section in the file exactly and give me the Excel workbook plus the executive summary.";

export function buildPackage(meta, segments, dgText = "", context = "", keyTerms = "") {
  const d = new Date().toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
  const L = [
    "# HCP Interview - Analysis Package", "",
    `- Interview file: ${meta.file}`,
    `- Respondent: ${meta.respondent || "Not specified"}`,
    `- Duration: ${ts(meta.duration)}`,
    `- Transcribed: ${d} with Whisper (${meta.model}, in-browser)`, "",
    "## INSTRUCTIONS FOR CLAUDE", "", PROMPT, "",
    "## 1. STUDY CONTEXT", "",
    context.trim() || "Not provided - infer the product, indication and objectives from the DG and transcript.", "",
  ];
  if (keyTerms.trim()) L.push(`Key terms (correct spellings): ${keyTerms.trim()}`, "");
  L.push("## 2. DISCUSSION GUIDE", "",
    dgText.trim() || "No discussion guide was attached. Structure the analysis by the topics the interview actually covered.",
    "", "## 3. TRANSCRIPT", "");
  for (const p of paragraphs(segments)) L.push(`[${ts(p.start)}] ${p.text}`, "");
  L.push("## END OF PACKAGE");
  return L.join("\n");
}

export async function buildExcel(ExcelJS, meta, segments) {
  const wb = new ExcelJS.Workbook();
  const font = { name: "Arial", size: 10 };
  const head = (ws, headers, widths) => {
    ws.columns = headers.map((h, i) => ({ header: h, width: widths[i] }));
    const r = ws.getRow(1);
    r.eachCell((c) => {
      c.font = { name: "Arial", bold: true, color: { argb: "FFFFFFFF" } };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3864" } };
    });
    ws.views = [{ state: "frozen", ySplit: 1 }];
  };
  const style = (ws) => ws.eachRow((row, n) => {
    if (n === 1) return;
    row.eachCell((c) => { c.font = font; c.alignment = { wrapText: true, vertical: "top" }; });
  });

  const s = wb.addWorksheet("Summary");
  s.columns = [{ width: 24 }, { width: 80 }];
  const words = segments.reduce((a, x) => a + x.text.split(/\s+/).filter(Boolean).length, 0);
  [
    ["Interview file", meta.file],
    ["Respondent", meta.respondent || ""],
    ["Duration", ts(meta.duration)],
    ["Words", words],
    ["Whisper model", `${meta.model} (${meta.device}, in-browser)`],
    ["Transcribed on", new Date().toLocaleString("en-GB")],
    ["Note", "Automatic transcript. Speaker labels are not detected - fill the Speaker column if needed, or let Claude infer them from the Claude package file. Check drug names and medical terms."],
  ].forEach((r) => s.addRow(r));
  s.eachRow((row) => {
    row.getCell(1).font = { ...font, bold: true };
    row.getCell(2).font = font;
    row.getCell(2).alignment = { wrapText: true, vertical: "top" };
  });

  const t = wb.addWorksheet("Transcript");
  head(t, ["#", "Start", "End", "Speaker", "Text"], [6, 10, 10, 14, 110]);
  paragraphs(segments).forEach((p, i) => t.addRow([i + 1, ts(p.start), ts(p.end), "", p.text]));
  style(t);

  const r = wb.addWorksheet("Segments (raw)");
  head(r, ["#", "Start (s)", "End (s)", "Text"], [6, 10, 10, 110]);
  segments.forEach((x, i) => r.addRow([i + 1, +x.start.toFixed(2), +x.end.toFixed(2), x.text]));
  style(r);

  return wb.xlsx.writeBuffer();
}
