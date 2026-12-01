import { parseEdf, readRecords } from "./lib/edf.js";
import { notchRegression, notchRegressionGPU } from "./lib/notch.js";
import { initGPU, makeRunnerSuite } from "./lib/gpu.js";
import { createChart, spectrumDb } from "./lib/chart.js";
import { apply, pickLang } from "./lib/i18n.js";

const el = (id) => document.getElementById(id);
const state = { meta: null, clean: null, sfreq: 0, line: 60, before: null };
const MAX_SECONDS = 2 * 3600;

const spectrumChart = createChart(el("spectrum"), { xUnit: " Hz", yDigits: 0 });
const signalChart = createChart(el("signal"), { xUnit: " s", yScale: 1e6, yDigits: 0, yUnit: "µV" });

const cssColor = (name, fallback) => {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
};

// ?path=cpu|gpu forces the path; otherwise a short benchmark decides
const forced = new URLSearchParams(location.search).get("path");

const THEME_KEY = "demo-theme";
function pickTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  if (saved === "dark" || saved === "light") return saved;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem(THEME_KEY, theme);
  el("theme").textContent = theme === "dark" ? "☀" : "◐";
}
let theme = pickTheme();
applyTheme(theme);
el("theme").onclick = () => {
  theme = theme === "dark" ? "light" : "dark";
  applyTheme(theme);
  if (state.clean) redraw();
};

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
  const parts = [];
  if (navigator.hardwareConcurrency) parts.push(`CPU ${navigator.hardwareConcurrency} threads`);
  if (navigator.deviceMemory) parts.push(`${navigator.deviceMemory} GB RAM`);
  if (g && g.info) {
    const info = g.info;
    const gpuBits = [info.vendor, info.architecture, info.device, info.description]
      .filter(Boolean)
      .join(" ");
    if (gpuBits) parts.push(`GPU ${gpuBits}`);
  } else {
    parts.push("GPU not available");
  }
  el("device").textContent = parts.join(" · ");
  return g;
});

let getBuffer = null; // () => Promise<ArrayBuffer>, for a file or the sample
let sourceName = "";

let catalog = [];

function fmtBytes(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} kB`;
  return `${n} B`;
}

function sampleLabel(entry) {
  return `${entry.name} — ${entry.channels} ch · ${entry.seconds} s · ${entry.sfreq} Hz · ${fmtBytes(entry.bytes)}`;
}

fetch("samples/catalog.json")
  .then((response) => response.json())
  .then((list) => {
    catalog = list;
    const select = el("sampleSelect");
    select.innerHTML = "";
    for (const entry of list) {
      const option = document.createElement("option");
      option.value = entry.id;
      option.textContent = sampleLabel(entry);
      option.title = entry.source + " · " + entry.license;
      select.append(option);
    }
  })
  .catch(() => {
    el("sampleSelect").innerHTML = "<option value=''>catalog unavailable</option>";
  });

async function fetchWithProgress(url, label) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const total = Number(response.headers.get("content-length")) || 0;
  if (!response.body) return response.arrayBuffer();
  const reader = response.body.getReader();
  const chunks = [];
  let got = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    setStatus(total ? `${label}… ${Math.round((100 * got) / total)} %` : `${label}… ${fmtBytes(got)}`);
  }
  const out = new Uint8Array(got);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out.buffer;
}

async function useBuffer(buffer, label) {
  getBuffer = async () => buffer;
  sourceName = label;
  el("fileName").textContent = label;
  el("run").disabled = false;
  setStatus("");
}

el("sampleLoad").onclick = async () => {
  const entry = catalog.find((item) => item.id === el("sampleSelect").value);
  if (!entry) return;
  el("sampleLoad").disabled = true;
  try {
    const buffer = await fetchWithProgress(entry.url, "loading");
    await useBuffer(buffer, `${entry.name} — ${entry.channels} ch, ${entry.seconds} s, ${entry.sfreq} Hz`);
  } catch (error) {
    setStatus(`error: ${error.message}`);
  } finally {
    el("sampleLoad").disabled = false;
  }
};

el("urlLoad").onclick = async () => {
  const url = el("urlInput").value.trim();
  if (!url) return;
  el("urlLoad").disabled = true;
  try {
    const buffer = await fetchWithProgress(url, "loading");
    await useBuffer(buffer, url.split("/").pop() || "recording.edf");
  } catch (error) {
    setStatus(
      `error: ${error.message}. The server probably blocks cross-origin requests: ` +
        `download the file and choose it below, it is processed locally.`,
    );
    el("file").focus();
  } finally {
    el("urlLoad").disabled = false;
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
    const pct = (100 * stage.ms) / total;
    share.textContent = `${pct.toFixed(0)} %`;
    tr.style.setProperty("--share", `${pct.toFixed(1)}%`);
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

  // the benchmark itself costs time, so only run it when the file is long
  // enough for the difference to matter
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
    state.before = channels[0];

    setStatus(`choosing path…`);
    await new Promise((r) => setTimeout(r, 0));
    const tChoice = performance.now();
    const choice = await choosePath(channels, meta.samplingRate, line);
    const choiceMs = performance.now() - tChoice;
    if (choice.initMs) stages.push({ name: "device init (WebGPU)", ms: choice.initMs });
    stages.push({ name: "calibration", ms: choiceMs - (choice.initMs || 0) });
    el("path").textContent = `${choice.path.toUpperCase()} (${choice.why})`;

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
    el("results").hidden = false;
    mark = performance.now();
    renderCharts();
    const db = 10 * Math.log10(before / Math.max(after, 1e-300));
    const removed = 100 * (1 - after / Math.max(before, 1e-300));
    const weak = removed < 50;
    el("atten").textContent =
      `line power ${before.toExponential(2)} → ${after.toExponential(2)} · ` +
      `${db.toFixed(1)} dB · ${removed.toFixed(removed > 99.9 ? 2 : 1)} % removed` +
      (weak ? ` · little line noise found at ${line} Hz, so there is not much to remove` : "");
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

function renderCharts() {
  const meta = state.meta;
  if (!meta || !state.clean || !state.before) return;
  const sfreq = meta.samplingRate;
  const before = state.before;
  const after = state.clean[0];
  const cBefore = cssColor("--chart-before", "#8a94a6");
  const cAfter = cssColor("--chart-after", "#2f7d4f");

  // the heading says "2 seconds", so show the first two seconds by default
  const excerpt = Math.min(before.length, Math.round(2 * sfreq));
  signalChart.setSeries(
    [
      { y: before.subarray(0, excerpt), start: 0, step: 1 / sfreq, color: cBefore, width: 1, alpha: 0.7 },
      { y: after.subarray(0, excerpt), start: 0, step: 1 / sfreq, color: cAfter, width: 1.2 },
    ],
    [0, excerpt / sfreq],
  );

  const cRaw = cssColor("--chart-raw", "#b5651d");
  const a = spectrumDb(before);
  const b = spectrumDb(after);
  const fstep = sfreq / a.n;
  const fMax = Math.min(sfreq / 2, state.line * 2.2);
  const kMax = Math.max(2, Math.floor(fMax / sfreq * a.n));
  spectrumChart.setSeries(
    [
      { y: a.mag.subarray(1, kMax), start: fstep, step: fstep, color: cRaw, width: 1.2, alpha: 0.9 },
      { y: b.mag.subarray(1, kMax), start: fstep, step: fstep, color: cAfter, width: 1.4 },
    ],
    [fstep, fMax],
  );
}

function redraw() {
  renderCharts();
}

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
