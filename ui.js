// Presentation helpers: drag-and-drop, file chips, model cards. No transcription logic here.
const $ = (id) => document.getElementById(id);

const fmtSize = (b) => (b > 1e9 ? (b / 1e9).toFixed(1) + " GB" : b > 1e6 ? (b / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(b / 1e3)) + " KB");
const ext = (n) => (n.split(".").pop() || "").slice(0, 4);
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function renderList(input, list, drop) {
  const files = [...input.files];
  list.innerHTML = files
    .map((f) => `<li><span class="fi">${esc(ext(f.name))}</span><span class="fn" title="${esc(f.name)}">${esc(f.name)}</span><span class="fs">${fmtSize(f.size)}</span></li>`)
    .join("");
  drop.classList.toggle("has-files", files.length > 0);
}

function wireDrop(dropId, inputId, listId, accept) {
  const drop = $(dropId), input = $(inputId), list = $(listId);
  input.addEventListener("change", () => renderList(input, list, drop));
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("over"); }));
  ["dragleave", "dragend"].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove("over")));
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    let files = [...(e.dataTransfer?.files || [])].filter(accept);
    if (!input.multiple) files = files.slice(0, 1);
    if (!files.length) return;
    const dt = new DataTransfer();
    files.forEach((f) => dt.items.add(f));
    input.files = dt.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
}

wireDrop("audioDrop", "audio", "audioList", (f) => f.type.startsWith("audio/") || f.type.startsWith("video/") || /\.(m4a|mp3|wav|aac|ogg|flac|webm|mp4|wma)$/i.test(f.name));
wireDrop("transcriptDrop", "transcript", "transcriptList", (f) => /\.(vtt|srt|docx|pdf|txt|md)$/i.test(f.name));
wireDrop("notesDrop", "notes", "notesList", (f) => /\.(docx|pdf|txt|md)$/i.test(f.name));
wireDrop("dgDrop", "dg", "dgList", (f) => /\.(docx|pdf|txt|md)$/i.test(f.name));

// Model cards -> hidden <select id="model"> that app.js reads
const select = $("model");
document.querySelectorAll('input[name="modelPick"]').forEach((r) =>
  r.addEventListener("change", () => { if (r.checked) select.value = r.value; })
);

// Mode switch: recording vs existing transcript
const mode = () => document.body.dataset.mode;
document.querySelectorAll(".mode-btn").forEach((b) =>
  b.addEventListener("click", () => {
    if (document.body.classList.contains("running")) return;
    document.body.dataset.mode = b.dataset.mode;
    document.querySelectorAll(".mode-btn").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    $("goLabel").textContent = b.dataset.mode === "transcript" ? "Create Claude package" : "Transcribe";
    updateHint();
    document.dispatchEvent(new Event("modechange"));
  })
);

// Hint next to the button
const hint = $("actionHint");
function updateHint() {
  const isT = mode() === "transcript";
  const n = (isT ? $("transcript") : $("audio")).files.length;
  const what = isT ? "transcript" : "recording";
  const guide = ($("dg").files.length ? " · guide attached" : " · no guide attached") + (isT && $("notes").files.length ? " · summary attached" : "");
  hint.textContent = n ? `${n} ${what}${n > 1 ? "s" : ""} ready${guide}` : `Add at least one ${what} to start.`;
}
["audio", "transcript", "dg", "notes"].forEach((id) => $(id).addEventListener("change", updateHint));
