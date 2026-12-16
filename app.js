import { ts, paragraphs, planBlocks, buildSpeechWindows, windowSegments, tidySegments, wordCount, buildPackage, buildExcel, PROMPT, SHORT_CHAT_PROMPT, parseTranscript, buildTranscriptPackage, buildTranscriptExcel, promptFor } from "./lib.js";

const $ = (id) => document.getElementById(id);
const SR = 16000;
let running = false;

$("shortPrompt").textContent = SHORT_CHAT_PROMPT;
$("fullPrompt").textContent = PROMPT;
$("copyPrompt").onclick = async () => {
  await navigator.clipboard.writeText(SHORT_CHAT_PROMPT);
  $("copied").style.display = "inline-flex";
  setTimeout(() => ($("copied").style.display = "none"), 1500);
};

// ---------- browser capability badge
(async () => {
  let gpu = false;
  try { gpu = !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch {}
  const b = $("device");
  b.textContent = gpu ? "GPU ready" : "CPU mode · slower";
  b.title = gpu ? "WebGPU available: Whisper runs on your graphics card." : "No WebGPU in this browser: Whisper runs on the CPU. Chrome or Edge on a laptop with a GPU is much faster.";
  b.className = "badge " + (gpu ? "ok" : "warn");
})();

const inTranscriptMode = () => document.body.dataset.mode === "transcript";
const refreshGo = () => {
  const files = inTranscriptMode() ? $("transcript").files : $("audio").files;
  $("go").disabled = running || !files.length;
};
["audio", "transcript"].forEach((id) => $(id).addEventListener("change", refreshGo));
document.addEventListener("modechange", refreshGo);

// ---------- worker plumbing
const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
let pending = new Map(), nextId = 1, loadWaiter = null;
const downloads = {};
worker.onmessage = (e) => {
  const m = e.data;
  if (m.type === "download") {
    downloads[m.file] = m;
    const loaded = Object.values(downloads).reduce((a, d) => a + d.loaded, 0);
    const total = Object.values(downloads).reduce((a, d) => a + d.total, 0);
    setProgress(loaded / total, `Downloading model (first time only): ${(loaded / 1e6).toFixed(0)} / ${(total / 1e6).toFixed(0)} MB`);
  } else if (m.type === "loaded") {
    loadWaiter?.resolve(m);
  } else if (m.type === "result") {
    pending.get(m.id)?.resolve(m);
    pending.delete(m.id);
  } else if (m.type === "error") {
    if (m.id && pending.has(m.id)) { pending.get(m.id).reject(new Error(m.message)); pending.delete(m.id); }
    else loadWaiter?.reject(new Error(m.message));
  }
};
const loadModel = (model) => new Promise((resolve, reject) => {
  loadWaiter = { resolve, reject };
  worker.postMessage({ type: "load", model });
});
const transcribeBlock = (audio, timestamps = true) => new Promise((resolve, reject) => {
  const id = nextId++;
  pending.set(id, { resolve, reject });
  worker.postMessage({ type: "transcribe", id, audio, timestamps }, [audio.buffer]);
});

// ---------- UI helpers
function setProgress(frac, detail) {
  const p = Math.round(Math.min(Math.max(frac, 0), 1) * 100);
  $("barFill").style.width = `${p}%`;
  if ($("pct")) $("pct").textContent = `${p}%`;
  if (detail !== undefined) $("detail").textContent = detail;
}
const step = (t, stage) => {
  $("stepLabel").textContent = t;
  if (stage) document.body.dataset.stage = String(stage);
};

// ---------- file readers
async function readDG(file) {
  if (!file) return "";
  const name = file.name.toLowerCase();
  const buf = await file.arrayBuffer();
  if (name.endsWith(".docx")) {
    const r = await window.mammoth.extractRawText({ arrayBuffer: buf });
    return r.value.replace(/\n{3,}/g, "\n\n");
  }
  if (name.endsWith(".pdf")) {
    const pdfjs = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs");
    pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";
    const doc = await pdfjs.getDocument({ data: buf }).promise;
    const pages = [];
    for (let i = 1; i <= doc.numPages; i++) {
      const c = await (await doc.getPage(i)).getTextContent();
      pages.push(c.items.map((x) => x.str + (x.hasEOL ? "\n" : " ")).join(""));
    }
    return pages.join("\n");
  }
  return new TextDecoder().decode(buf);
}

async function decodeAudio(file) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: SR });
  try {
    const buf = await ctx.decodeAudioData(await file.arrayBuffer());
    if (buf.numberOfChannels === 1) return buf.getChannelData(0).slice();
    const a = buf.getChannelData(0), b = buf.getChannelData(1);
    const out = new Float32Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = (a[i] + b[i]) / 2;
    return out;
  } catch (e) {
    throw new Error(`Could not read "${file.name}". The file may be incomplete or in an unsupported format. Try converting it to .mp3 or .wav. (${e.message || e})`);
  } finally {
    ctx.close();
  }
}

// ---------- voice activity detection (Silero VAD, ~2 MB, runs in the browser)
const ORT_DIST = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.22.0/dist/";
const VAD_DIST = "https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.31/dist/";
async function detectSpeech(audio, onProgress) {
  try {
    if (!window.vad?.NonRealTimeVAD) throw new Error("VAD library not loaded");
    const v = await window.vad.NonRealTimeVAD.new({
      modelURL: VAD_DIST + "silero_vad_legacy.onnx",
      ortConfig: (ort) => { ort.env.wasm.wasmPaths = ORT_DIST; },
      positiveSpeechThreshold: 0.4, negativeSpeechThreshold: 0.3,
      preSpeechPadMs: 300, redemptionMs: 600, minSpeechMs: 250,
    });
    const ranges = [];
    for await (const { start, end } of v.run(audio, SR)) {
      ranges.push([start / 1000, end / 1000]);
      onProgress?.(end / 1000);
    }
    return ranges;
  } catch (e) {
    console.warn("Voice detection unavailable, transcribing the full audio instead:", e);
    return null;
  }
}

function download(name, blob, alt) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.className = "dl" + (alt ? " alt" : "");
  a.innerHTML = `<svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true"><path d="M10 3v10m0 0-4-4m4 4 4-4M4 16h12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>${alt ? "Claude package (.md)" : "Excel transcript"}`;
  return a;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" }[c]));

// ---------- main
$("go").onclick = async () => {
  if (inTranscriptMode()) return runTranscriptMode();
  $("fullPrompt").textContent = PROMPT;
  const files = [...$("audio").files];
  if (!files.length) return;
  running = true;
  $("go").disabled = true;
  document.body.classList.remove("finished", "failed");
  document.body.classList.add("running");
  $("status").scrollIntoView({ behavior: "smooth", block: "center" });
  $("error").textContent = "";
  const guard = (e) => { e.preventDefault(); e.returnValue = ""; };
  window.addEventListener("beforeunload", guard);
  let wake = null;
  try { wake = await navigator.wakeLock?.request("screen"); } catch {}

  try {
    const model = $("model").value;
    const modelShort = model.split("/").pop().replace("whisper-", "");
    step("Reading discussion guide…", 1);
    const dgText = await readDG($("dg").files[0]);

    step("Loading Whisper model…", 1);
    setProgress(0, "");
    const { device } = await loadModel(model);

    for (const [fi, file] of files.entries()) {
      const label = files.length > 1 ? ` (${fi + 1}/${files.length})` : "";
      step(`Decoding audio${label}: ${file.name}`, 1);
      setProgress(0, "");
      const audio = await decodeAudio(file);
      const duration = audio.length / SR;
      step(`Finding speech${label}: ${file.name}`, 2);
      const ranges = await detectSpeech(audio, (t) => setProgress(t / duration, `Scanned ${ts(t)} of ${ts(duration)}`));
      const windows = ranges
        ? buildSpeechWindows(audio, SR, ranges)
        : planBlocks(audio, SR).map(([s, e]) => ({ audio: audio.slice(s, e), map: [{ off: 0, orig: s / SR, len: (e - s) / SR }], start: s / SR, end: e / SR, speech: (e - s) / SR }));
      const speechMin = windows.reduce((t, w) => t + w.speech, 0) / 60;
      let segments = [];
      let retried = 0;
      const rates = []; // words per second of speech, per window (normal speech ~2.5-4)
      const t0 = performance.now();
      step(`Transcribing${label}: ${file.name} on ${device === "webgpu" ? "GPU" : "CPU"}` + (ranges ? ` · ${speechMin.toFixed(0)} min of speech found` : ""), 3);
      for (const win of windows) {
        const res = await transcribeBlock(win.audio.slice());
        let segs = windowSegments(res.chunks, win);
        // Safety net: if Whisper returned far too little text for the speech in this window,
        // re-run it without timestamps and keep whichever result has more words.
        const sorted = [...rates].sort((x, y) => x - y);
        const typical = sorted.length >= 5 ? sorted[Math.floor(sorted.length / 2)] : 2.5;
        if (win.speech > 4 && wordCount(segs) < 0.6 * typical * win.speech) {
          const alt = await transcribeBlock(win.audio.slice(), false);
          const altSegs = windowSegments([{ start: 0, end: null, text: alt.text || "" }], win);
          if (wordCount(altSegs) > 1.3 * wordCount(segs)) { segs = altSegs; retried++; }
        }
        if (win.speech > 4) rates.push(wordCount(segs) / win.speech);
        segments.push(...segs);
        const done = win.end, el = (performance.now() - t0) / 1000;
        const eta = (el / done) * (duration - done);
        setProgress(done / duration, `Transcribed ${ts(done)} of ${ts(duration)} · about ${Math.ceil(eta / 60)} min left`);
      }

      segments = tidySegments(segments);
      if (retried) console.info(`Re-transcribed ${retried} block(s) that came back too short.`);
      const stem = file.name.replace(/\.[^.]+$/, "");
      const meta = { file: file.name, respondent: stem.replace(/^[0-9a-f]{8}-/, "").replace(/_/g, " "), duration, model: modelShort, device };
      const xlsx = await buildExcel(window.ExcelJS, meta, segments);
      const pkg = buildPackage(meta, segments, dgText, $("context").value, $("terms").value);

      const div = document.createElement("div");
      div.className = "result";
      const words = segments.reduce((n, x) => n + x.text.split(/\s+/).filter(Boolean).length, 0);
      div.innerHTML = `<h3>${esc(file.name)} <span class="badge ok">${ts(duration)}</span><span class="badge">${words.toLocaleString()} words</span></h3><div class="dls"></div>`;
      div.querySelector(".dls").append(
        download(`${stem} - Transcript.xlsx`, new Blob([xlsx], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })),
        download(`${stem} - Claude package.md`, new Blob([pkg], { type: "text/markdown" }), true),
      );
      const det = document.createElement("details");
      det.innerHTML = `<summary>Preview transcript</summary><div class="preview">${paragraphs(segments).slice(0, 40)
        .map((p) => `<p><code>${ts(p.start)}</code>${esc(p.text)}</p>`).join("")}</div>`;
      div.append(det);
      $("results").append(div);
      $("resultsCard").style.display = "block";
      $("nextCard").style.display = "block";
    }
    step("All done. Your files are ready below.", 4);
    setProgress(1, `${files.length} recording${files.length > 1 ? "s" : ""} transcribed`);
    document.body.classList.add("finished");
    $("resultsCard").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    console.error(err);
    $("error").textContent = "Error: " + (err.message || err);
    document.body.classList.add("failed");
  } finally {
    running = false;
    document.body.classList.remove("running");
    refreshGo();
    window.removeEventListener("beforeunload", guard);
    wake?.release?.();
  }
};


// ---------- transcript mode: no transcription, just build the Claude package
function addResult(title, badges, links, previewHtml) {
  const div = document.createElement("div");
  div.className = "result";
  div.innerHTML = `<h3>${esc(title)} ${badges}</h3><div class="dls"></div>`;
  div.querySelector(".dls").append(...links);
  if (previewHtml) {
    const det = document.createElement("details");
    det.innerHTML = `<summary>Preview transcript</summary><div class="preview">${previewHtml}</div>`;
    div.append(det);
  }
  $("results").append(div);
  $("resultsCard").style.display = "block";
  $("nextCard").style.display = "block";
}

async function readTranscriptFile(file) {
  if (/\.(docx|pdf)$/i.test(file.name)) return readDG(file); // same readers as the guide
  return new TextDecoder().decode(await file.arrayBuffer());
}

async function runTranscriptMode() {
  const files = [...$("transcript").files];
  if (!files.length) return;
  running = true;
  refreshGo();
  document.body.classList.remove("finished", "failed");
  document.body.classList.add("running");
  $("error").textContent = "";
  $("status").scrollIntoView({ behavior: "smooth", block: "center" });
  try {
    step("Reading discussion guide…", 1);
    setProgress(0.1, "");
    const dgText = await readDG($("dg").files[0]);
    // Read and classify everything dropped in the transcript box
    const items = [];
    for (const [i, file] of files.entries()) {
      step(`Reading transcript${files.length > 1 ? ` (${i + 1}/${files.length})` : ""}: ${file.name}`, 1);
      const text = await readTranscriptFile(file);
      if (!text.trim()) throw new Error(`"${file.name}" has no readable text.`);
      items.push({ file, text, parsed: parseTranscript(file.name, text) });
      setProgress(0.1 + 0.5 * ((i + 1) / files.length), "");
    }
    // A short file with no speakers or timestamps next to a real transcript is a summary, not a transcript
    const isSummary = (x) => !x.parsed.turns && !x.parsed.hasSpeakers && !x.parsed.hasTimes && x.text.split(/\s+/).length < 2000;
    let transcripts = items.filter((x) => !isSummary(x));
    let autoNotes = items.filter(isSummary);
    if (!transcripts.length) { transcripts = items; autoNotes = []; }
    let notes = null;
    if ($("notes").files[0]) notes = { file: $("notes").files[0].name, text: await readTranscriptFile($("notes").files[0]) };
    else if (autoNotes.length && transcripts.length === 1) notes = { file: autoNotes.map((x) => x.file.name).join(", "), text: autoNotes.map((x) => x.text).join("\n\n") };
    else transcripts = items; // can't tell which summary belongs to which transcript: treat all as transcripts

    for (const [i, { file, parsed }] of transcripts.entries()) {
      const stem = file.name.replace(/\.[^.]+$/, "");
      const meta = { file: file.name, respondent: stem.replace(/^[0-9a-f]{8}-/, "").replace(/_/g, " ") };
      const pkg = buildTranscriptPackage(meta, parsed, dgText, $("context").value, $("terms").value, notes);
      const links = [download(`${stem} - Claude package.md`, new Blob([pkg], { type: "text/markdown" }), true)];
      if (parsed.turns) {
        const xlsx = await buildTranscriptExcel(window.ExcelJS, meta, parsed);
        links.unshift(download(`${stem} - Transcript.xlsx`, new Blob([xlsx], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })));
      }
      const words = (parsed.turns ? parsed.turns.map((t) => t.text).join(" ") : parsed.text).split(/\s+/).filter(Boolean).length;
      const speakers = parsed.turns ? [...new Set(parsed.turns.map((t) => t.speaker).filter(Boolean))] : [];
      const tip = [
        speakers.length ? `Speakers: ${speakers.join(", ")}` : parsed.hasSpeakers ? "Speaker labels found" : "No speaker labels",
        parsed.hasTimes ? "timestamps kept" : "no timestamps",
        notes ? `summary added: ${notes.file}` : "",
      ].filter(Boolean).join(" · ");
      const flags = `<span class="badge ok">Transcript</span><span class="badge">${words.toLocaleString()} words</span>` +
        (parsed.turns ? `<span class="badge">${parsed.turns.length} turns</span>` : "") +
        `<button class="info info-inline" type="button" aria-label="File details" data-tip="${esc(tip)}"><i>i</i></button>`;
      const preview = parsed.turns
        ? parsed.turns.slice(0, 30).map((t) => `<p><code>${ts(t.start)}</code>${t.speaker ? `<b>${esc(t.speaker)}:</b> ` : ""}${esc(t.text)}</p>`).join("")
        : parsed.text.split(/\n+/).slice(0, 30).map((l) => `<p>${esc(l)}</p>`).join("");
      addResult(file.name, flags, links, preview);
      setProgress(0.6 + 0.4 * ((i + 1) / transcripts.length), "");
    }
    $("fullPrompt").textContent = promptFor({ file: "your transcript", hasTimes: true, hasSpeakers: true });
    step("All done. Your Claude package is ready below.", 4);
    setProgress(1, `${transcripts.length} transcript${transcripts.length > 1 ? "s" : ""} packaged${notes ? " with summary" : ""}, no transcription needed`);
    document.body.classList.add("finished");
    $("resultsCard").scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (err) {
    console.error(err);
    $("error").textContent = "Error: " + (err.message || err);
    document.body.classList.add("failed");
  } finally {
    running = false;
    document.body.classList.remove("running");
    refreshGo();
  }
}
