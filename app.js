import { parseEdf, readRecords } from "./lib/edf.js";
import { notchRegression, notchRegressionGPU } from "./lib/notch.js";
import { initGPU, makeRunner } from "./lib/gpu.js";
import { drawSpectrum, drawSignal } from "./lib/chart.js";
import { apply, pickLang } from "./lib/i18n.js";

const el = (id) => document.getElementById(id);
const state = { meta: null, buffer: null, clean: null, sfreq: 0, line: 60, before: null };

let lang = pickLang();
apply(lang);
el("lang").textContent = lang.toUpperCase();
el("lang").onclick = () => {
  lang = lang === "ru" ? "en" : "ru";
  apply(lang);
  el("lang").textContent = lang.toUpperCase();
};

let gpu = null;
initGPU().then((g) => {
  gpu = g;
  el("device").textContent = g ? `GPU: ${g.adapter}` : "GPU: not available, CPU path";
});

let getBuffer = null;      // () => Promise<ArrayBuffer>, for a file or the sample
let sourceName = "";

el("sample").onclick = async () => {
  el("sample").disabled = true;
  setStatus("loading sample…");
  try {
    const response = await fetch("samples/demo.edf");
    if (!response.ok) throw new Error(`sample not found (${response.status})`);
    const buffer = await response.arrayBuffer();
    getBuffer = async () => buffer;
    sourceName = "demo.edf (sample)";
    el("fileName").textContent = `${sourceName} — 8 channels, 20 s, 250 Hz`;
    el("run").disabled = false;
    setStatus("");
  } catch (error) {
    setStatus(`error: ${error.message}`);
  } finally {
    el("sample").disabled = false;
  }
};

el("file").onchange = (event) => {
  const file = event.target.files[0];
  if (!file) return;
  getBuffer = () => file.arrayBuffer();
  sourceName = file.name;
  el("fileName").textContent = `${file.name} (${(file.size / 1e6).toFixed(1)} MB)`;
  el("run").disabled = false;
  l2("noFile");
};

function setStatus(text) {
  el("status").textContent = text;
}

function l2(key) {
  const map = { noFile: "noFile" };
  el("fileName").dataset.i18n = map[key] || key;
}

el("run").onclick = async () => {
  if (!getBuffer) return;
  el("run").disabled = true;
  const t0 = performance.now();
  try {
    const buffer = await getBuffer();
    const meta = parseEdf(buffer);
    state.meta = meta;
    state.buffer = buffer;
    state.sfreq = meta.samplingRate;
    setStatus(`${meta.nChannels} ch, ${meta.durationSeconds.toFixed(0)} s — reading…`);

    // read in chunks so the UI stays alive and the progress is honest
    const perChunk = Math.max(1, Math.round(60 / meta.recordSeconds));
    const chunks = [];
    for (let first = 0; first < meta.nRecords; first += perChunk) {
      const count = Math.min(perChunk, meta.nRecords - first);
      chunks.push(readRecords(buffer, meta, first, count));
      setStatus(`reading… ${Math.round((100 * (first + count)) / meta.nRecords)} %`);
      await new Promise((r) => setTimeout(r, 0));
    }
    const nTimes = chunks.reduce((a, c) => a + c[0].length, 0);
    const channels = chunks[0].map((_, c) => {
      const out = new Float32Array(nTimes);
      let pos = 0;
      for (const chunk of chunks) {
        out.set(chunk[c], pos);
        pos += chunk[c].length;
      }
      return out;
    });

    const line = detectLine(channels[0], meta.samplingRate);
    state.line = line;
    state.before = channels[0];
    setStatus(`computing… ${channels.length} channels, ${(nTimes / meta.samplingRate).toFixed(0)} s`);
    await new Promise((r) => setTimeout(r, 0));

    const c0 = performance.now();
    let clean;
    if (gpu) {
      const runner = makeRunner(gpu);
      clean = await notchRegressionGPU(channels, meta.samplingRate, line, runner, {});
    } else {
      clean = notchRegression(channels, meta.samplingRate, line, {});
    }
    const seconds = (performance.now() - c0) / 1000;
    state.clean = clean;

    const before = linePower(channels[0], meta.samplingRate, line);
    const after = linePower(clean[0], meta.samplingRate, line);
    el("sCh").textContent = channels.length;
    el("sSec").textContent = (nTimes / meta.samplingRate).toFixed(0);
    el("sBefore").textContent = before.toExponential(2);
    el("sAfter").textContent = after.toExponential(2);
    el("sRate").textContent = `${(nTimes / meta.samplingRate / seconds).toFixed(0)}× realtime`;
    const excerpt = Math.min(nTimes, Math.round(2 * meta.samplingRate));
    drawSpectrum(el("spectrum"), channels[0], clean[0], meta.samplingRate, line);
    drawSignal(el("signal"), channels[0].subarray(0, excerpt), clean[0].subarray(0, excerpt));
    el("results").hidden = false;
    setStatus(`done in ${seconds.toFixed(2)} s`);
  } catch (error) {
    setStatus(`error: ${error.message}`);
    console.error(error);
  } finally {
    el("run").disabled = false;
  }
};

el("download").onclick = () => {
  if (!state.clean) return;
  const n = state.clean[0].length;
  const out = new Float32Array(state.clean.length * n);
  state.clean.forEach((ch, c) => out.set(ch, c * n));
  const blob = new Blob([out.buffer], { type: "application/octet-stream" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${sourceName.replace(/[^\w.-]+/g, "_")}_clean.f32`;
  a.click();
  URL.revokeObjectURL(a.href);
};

function detectLine(signal, sfreq) {
  const power = (f) => {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * f) / sfreq;
    for (let i = 0; i < signal.length; i += 4) {
      re += signal[i] * Math.cos(w * i);
      im -= signal[i] * Math.sin(w * i);
    }
    return re * re + im * im;
  };
  return power(60) >= power(50) ? 60 : 50;
}

function linePower(signal, sfreq, f) {
  let re = 0;
  let im = 0;
  const w = (2 * Math.PI * f) / sfreq;
  for (let i = 0; i < signal.length; i++) {
    re += signal[i] * Math.cos(w * i);
    im -= signal[i] * Math.sin(w * i);
  }
  return (re * re + im * im) / (signal.length * signal.length);
}
