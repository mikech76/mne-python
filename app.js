import { parseEdf, readRecords } from "./lib/edf.js";
import { notchRegression, notchRegressionGPU } from "./lib/notch.js";
import { initGPU, makeRunnerSuite } from "./lib/gpu.js";
import { drawSpectrum, drawSignal } from "./lib/chart.js";
import { apply, pickLang } from "./lib/i18n.js";

const el = (id) => document.getElementById(id);
const state = { meta: null, clean: null, sfreq: 0, line: 60 };
const MAX_SECONDS = 2 * 3600;

// ?path=cpu|gpu forces the path; otherwise a short benchmark decides
const forced = new URLSearchParams(location.search).get("path");

let lang = pickLang();
apply(lang);
el("lang").textContent = lang.toUpperCase();
el("lang").onclick = () => {
  lang = lang === "ru" ? "en" : "ru";
  apply(lang);
  el("lang").textContent = lang.toUpperCase();
};

let gpu = null;
// the adapter request is async: wait for it before choosing a path, otherwise
// a click right after load sees "no gpu" and silently uses the CPU
const gpuReady = initGPU().then((g) => {
  gpu = g;
  el("device").textContent = g ? `GPU: ${g.adapter}` : "GPU: not available";
  return g;
});

let getBuffer = null; // () => Promise<ArrayBuffer>, for a file or the sample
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
};

function setStatus(text) {
  el("status").textContent = text;
}

function renderProfile(stages, note) {
  const body = el("profile");
  body.innerHTML = "";
  // batches repeat the same stages; show one row per stage name
  const merged = [];
  const index = new Map();
  for (const stage of stages) {
    if (index.has(stage.name)) {
      merged[index.get(stage.name)].ms += stage.ms;
    } else {
      index.set(stage.name, merged.length);
      merged.push({ name: stage.name, ms: stage.ms });
    }
  }
  const total = merged.reduce((a, s) => a + s.ms, 0);
  for (const stage of merged) {
    const tr = document.createElement("tr");
    const name = document.createElement("td");
    name.textContent = stage.name;
    const ms = document.createElement("td");
    ms.textContent = stage.ms.toFixed(1);
    const share = document.createElement("td");
    share.textContent = `${((100 * stage.ms) / total).toFixed(0)} %`;
    tr.append(name, ms, share);
    body.append(tr);
  }
  const tr = document.createElement("tr");
  tr.className = "sum";
  tr.innerHTML = `<td>total</td><td>${total.toFixed(1)}</td><td>100 %</td>`;
  body.append(tr);
  el("profileNote").textContent = note;
  el("profileBox").hidden = false;
}

async function readChannels(buffer, meta) {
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
  return channels;
}

// Short benchmark on the first minute of the real data: the same windows are
// processed on both paths and the faster one is used for the whole file.
async function choosePath(channels, sfreq, line) {
  if (forced === "cpu") return { path: "cpu", why: "forced", initMs: 0 };

  // short files are faster on the CPU and should not wait for the adapter
  const duration = channels[0].length / sfreq;
  if (duration < 120) return { path: "cpu", why: "short file", initMs: 0 };

  const tInit = performance.now();
  await gpuReady;
  const initMs = performance.now() - tInit;
  if (!gpu) return { path: "cpu", why: "no gpu", initMs };
  if (forced === "gpu") return { path: "gpu", why: "forced", initMs };

  // a short file is faster on the CPU anyway: the benchmark would cost more
  // than the work it is trying to save
  const duration = channels[0].length / sfreq;
  if (duration < 120) return { path: "cpu", why: "short file", initMs };
  const probe = Math.min(channels[0].length, Math.round(sfreq * 120));

  const slice = channels.map((ch) => ch.subarray(0, probe));
  const t0 = performance.now();
  notchRegression(slice, sfreq, line, {});
  const cpuMs = performance.now() - t0;

  const t1 = performance.now();
  await notchRegressionGPU(slice, sfreq, line, makeRunnerSuite(gpu), {});
  const gpuMs = performance.now() - t1;

  return {
    path: gpuMs < cpuMs ? "gpu" : "cpu",
    why: `probe ${Math.round(cpuMs)} ms cpu vs ${Math.round(gpuMs)} ms gpu`,
    initMs,
  };
}

el("run").onclick = async () => {
  if (!getBuffer) return;
  el("run").disabled = true;
  const stages = [];
  const onStage = (name, ms) => stages.push({ name, ms });
  let mark = performance.now();
  const lap = (name) => {
    const now = performance.now();
    stages.push({ name, ms: now - mark });
    mark = now;
  };
  try {
    const buffer = await getBuffer();
    lap("read file");
    const meta = parseEdf(buffer);
    lap("parse header");
    state.meta = meta;
    state.sfreq = meta.samplingRate;
    if (meta.durationSeconds > MAX_SECONDS) {
      throw new Error(
        `recording is ${(meta.durationSeconds / 3600).toFixed(1)} h, this demo handles up to ${MAX_SECONDS / 3600} h`,
      );
    }
    setStatus(`${meta.nChannels} ch, ${meta.durationSeconds.toFixed(0)} s — reading…`);

    const channels = await readChannels(buffer, meta);
    lap("decode records");
    const nTimes = channels[0].length;
    const line = detectLine(channels[0], meta.samplingRate);
    state.line = line;

    setStatus(`choosing path…`);
    await new Promise((r) => setTimeout(r, 0));
    const tChoice = performance.now();
    const choice = await choosePath(channels, meta.samplingRate, line);
    const choiceMs = performance.now() - tChoice;
    if (choice.initMs) stages.push({ name: "device init (WebGPU)", ms: choice.initMs });
    stages.push({ name: "calibration", ms: choiceMs - (choice.initMs || 0) });
    el("device").textContent = `${choice.path.toUpperCase()} (${choice.why})`;

    setStatus(`computing… 0 %`);
    await new Promise((r) => setTimeout(r, 0));
    const t0 = performance.now();
    let clean;
    const onProgress = (p) => setStatus(`computing… ${Math.round(p * 100)} %`);
    mark = performance.now();
    if (choice.path === "gpu") {
      clean = await notchRegressionGPU(channels, meta.samplingRate, line, makeRunnerSuite(gpu), {
        onProgress,
        onStage,
        yield: () => new Promise((r) => setTimeout(r, 0)),
      });
    } else {
      clean = notchRegression(channels, meta.samplingRate, line, { onProgress });
      lap("cpu: filter");
    }
    const seconds = (performance.now() - t0) / 1000;
    state.clean = clean;

    const before = linePower(channels[0], meta.samplingRate, line);
    const after = linePower(clean[0], meta.samplingRate, line);
    el("sCh").textContent = channels.length;
    el("sSec").textContent = (nTimes / meta.samplingRate).toFixed(0);
    el("sBefore").textContent = before.toExponential(2);
    el("sAfter").textContent = after.toExponential(2);
    el("sRate").textContent = `${(nTimes / meta.samplingRate / seconds).toFixed(0)}× realtime`;
    const excerpt = Math.min(nTimes, Math.round(2 * meta.samplingRate));
    mark = performance.now();
    drawSpectrum(el("spectrum"), channels[0], clean[0], meta.samplingRate, line);
    drawSignal(el("signal"), channels[0].subarray(0, excerpt), clean[0].subarray(0, excerpt));
    lap("charts");
    renderProfile(stages, `${choice.path}, ${(nTimes / meta.samplingRate).toFixed(1)} MB input`);
    el("results").hidden = false;
    setStatus(`done in ${seconds.toFixed(2)} s (${choice.path})`);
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
