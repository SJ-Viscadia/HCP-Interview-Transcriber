// Runs Whisper in the browser (WebGPU when available, otherwise WebAssembly).
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.2";

env.allowLocalModels = false;

let asr = null;
let loadedKey = null;

async function hasWebGPU() {
  try {
    if (!self.navigator?.gpu) return false;
    return !!(await self.navigator.gpu.requestAdapter());
  } catch {
    return false;
  }
}

async function load(model) {
  const gpu = await hasWebGPU();
  const key = `${model}|${gpu}`;
  if (asr && loadedKey === key) return { device: gpu ? "webgpu" : "wasm" };
  const progress_callback = (p) => {
    if (p.status === "progress" && p.total) {
      self.postMessage({ type: "download", file: p.file, loaded: p.loaded, total: p.total });
    }
  };
  const attempts = gpu
    ? [
        { device: "webgpu", dtype: { encoder_model: "fp32", decoder_model_merged: "q4" } },
        { device: "webgpu", dtype: "fp32" },
        { device: "wasm", dtype: "q8" },
      ]
    : [{ device: "wasm", dtype: "q8" }];
  let lastErr;
  for (const opts of attempts) {
    try {
      asr = await pipeline("automatic-speech-recognition", model, { ...opts, progress_callback });
      loadedKey = key;
      return { device: opts.device };
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

self.onmessage = async (e) => {
  const msg = e.data;
  try {
    if (msg.type === "load") {
      const info = await load(msg.model);
      self.postMessage({ type: "loaded", ...info });
    } else if (msg.type === "transcribe") {
      // Each block is <=30 s (one Whisper window), so no chunk/stride merging is needed.
      const opts = { return_timestamps: msg.timestamps !== false };
      // Multilingual models (e.g. large-v3-turbo): force English instead of auto-detecting.
      if (!loadedKey.split("|")[0].endsWith(".en")) Object.assign(opts, { language: "english", task: "transcribe" });
      const out = await asr(msg.audio, opts);
      const chunks = (out.chunks || [{ timestamp: [0, null], text: out.text || "" }]).map((c) => ({
        start: c.timestamp?.[0] ?? 0,
        end: c.timestamp?.[1] ?? null,
        text: (c.text || "").trim(),
      }));
      self.postMessage({ type: "result", id: msg.id, chunks, text: out.text });
    }
  } catch (err) {
    self.postMessage({ type: "error", id: msg.id, message: String(err?.message || err) });
  }
};
