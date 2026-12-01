import { parseEdf, readRecords } from "./lib/edf.js";
import { notchRegressionChunked, notchRegressionGPU } from "./lib/notch.js";
import { initGPU, makeRunnerSuite } from "./lib/gpu.js";
import { createChart, spectrumDb } from "./lib/chart.js";
import { apply, pickLang, translate } from "./lib/i18n.js";
import { parseHash, demoConfig, buildHash } from "./lib/urlparams.js";

const el = (id) => document.getElementById(id);
const MAX_SECONDS = 2 * 3600;

// ?path=cpu|gpu forces the path; #file=...&line=50&mode=gpu&autostart=1 is the
// shareable form (see lib/urlparams.js)
const forced = new URLSearchParams(location.search).get("path");
const urlConfig = demoConfig(parseHash());

const state = {
  meta: null,
  clean: null,
  sfreq: 0,
  line: 60,
  before: null,
  stages: [],
  status: null,
  atten: null,
  options: {},
  fileUrl: null,
  device: null,
  pathInfo: null,
};

const spectrumChart = createChart(el("spectrum"), { xUnit: " Hz", yDigits: 0 });
const signalChart = createChart(el("signal"), { xUnit: " s", yScale: 1e6, yDigits: 0, yUnit: "µV" });

const cssColor = (name, fallback) => {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
};



const MODE_KEY = "demo-mode";
let mode = urlConfig.mode || localStorage.getItem(MODE_KEY) || "f64";

let lang = urlConfig.lang || pickLang();
const t = (key, vars) => translate(lang, key, vars);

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
let theme = urlConfig.theme || pickTheme();
applyTheme(theme);
el("theme").onclick = () => {
  theme = theme === "dark" ? "light" : "dark";
  applyTheme(theme);
  if (state.clean) renderCharts();
};

function syncModeSelect() {
  for (const input of document.querySelectorAll('input[name="mode"]')) {
    input.checked = input.value === mode;
    const label = input.closest("label");
    if (label) label.classList.toggle("checked", input.checked);
  }
}

function renderStatic() {
  syncModeSelect();
  apply(lang);
  el("lang").textContent = lang.toUpperCase();
  renderDevice();
  renderPath();
  renderStatus();
  renderAtten();
  renderProfile();
}

el("lang").onclick = () => {
  lang = lang === "ru" ? "en" : "ru";
  renderStatic();
};

el("mode").addEventListener("change", (event) => {
  if (event.target.name !== "mode") return;
  mode = event.target.value;
  localStorage.setItem(MODE_KEY, mode);
  syncModeSelect();
});

let gpu = null;
const gpuReady = initGPU().then((g) => {
  gpu = g;
  state.device = {
    threads: navigator.hardwareConcurrency || 0,
    ram: navigator.deviceMemory || 0,
    gpu: g && g.info
      ? [g.info.vendor, g.info.architecture, g.info.device, g.info.description]
          .filter(Boolean)
          .join(" ")
      : "",
    hasGpu: Boolean(g),
  };
  renderDevice();
  return g;
});

function renderDevice() {
  if (!state.device) return;
  const { threads, ram, gpu: gpuName, hasGpu } = state.device;
  const parts = [];
  if (threads) parts.push(t("cpuThreads", { n: threads }));
  if (ram) parts.push(t("ram", { n: ram }));
  parts.push(hasGpu ? t("gpu", { name: gpuName || "WebGPU" }) : t("gpuNone"));
  el("device").textContent = parts.join(" · ");
  el("device").hidden = false;
}

function renderPath() {
  if (!state.pathInfo) return;
  const { path, reason, cpu, gpu: gpuMs, precision } = state.pathInfo;
  const why = reason === "probe" ? t("reasonProbe", { cpu, gpu: gpuMs }) : t(reason);
  el("path").textContent = `${path.toUpperCase()}${precision ? " " + precision : ""} (${why})`;
  el("path").title = t("pathTitle");
  el("path").hidden = false;
}

function renderStatus() {
  if (!state.status) return;
  const { key, vars } = state.status;
  el("status").textContent = t(key, vars);
}

function setStatus(key, vars) {
  state.status = { key, vars };
  renderStatus();
}

function renderAtten() {
  if (!state.atten) return;
  const { before, after, db, pct, weak, line, louder } = state.atten;
  el("atten").textContent =
    t("atten", { before: before.toExponential(2), after: after.toExponential(2), db: db.toFixed(1), pct: pct.toFixed(pct > 99.9 ? 2 : 1) }) +
    (weak ? t("attenWeak", { line }) : "") +
    (louder ? t("looksNotEeg") : "");
}

// catalog
let catalog = [];

function fmtBytes(n) {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${Math.round(n / 1e3)} kB`;
  return `${n} B`;
}

function sampleLabel(entry) {
  return `${entry.name} — ${entry.channels} ch · ${entry.seconds} s · ${entry.sfreq} Hz · ${fmtBytes(entry.bytes)}`;
}

function fillCatalog() {
  const select = el("sampleSelect");
  select.innerHTML = "";
  for (const entry of catalog) {
    const option = document.createElement("option");
    option.value = entry.id;
    option.textContent = sampleLabel(entry);
    option.title = `${entry.source} · ${entry.license}`;
    select.append(option);
  }
}

fetch("samples/catalog.json")
  .then((response) => response.json())
  .then((list) => {
    catalog = list;
    fillCatalog();
  })
  .catch(() => {
    el("sampleSelect").innerHTML = `<option value="">${t("catalogUnavailable")}</option>`;
  });

let getBuffer = null;
let sourceName = "";

async function fetchWithProgress(url, labelKey) {
  if (isNarrow()) el("status").scrollIntoView({ block: "nearest" });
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
    setStatus("loading");
    el("status").textContent = total
      ? `${t("loading")}… ${Math.round((100 * got) / total)} %`
      : `${t("loading")}… ${fmtBytes(got)}`;
  }
  const out = new Uint8Array(got);
  let pos = 0;
  for (const chunk of chunks) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out.buffer;
}

const isNarrow = () => window.matchMedia("(max-width: 700px)").matches;

// only values that differ from the defaults end up in the share link
function currentOptions() {
  const options = {};
  const line = Number(el("optLine").value);
  if (Number.isFinite(line) && line > 0) options.line = line;
  const windowLength = Number(el("optWindow").value);
  if (Number.isFinite(windowLength) && windowLength > 0 && windowLength !== 5) {
    options.windowLength = windowLength;
  }
  const overlap = Number(el("optOverlap").value);
  if (Number.isFinite(overlap) && overlap >= 0 && overlap < 1 && overlap !== 0.5) {
    options.overlap = overlap;
  }
  const tolerance = Number(el("optTolerance").value);
  if (Number.isFinite(tolerance) && tolerance >= 0 && tolerance !== 0.1) {
    options.tolerance = tolerance;
  }
  return options;
}

function applyUrlOptions() {
  if (urlConfig.options.line) el("optLine").value = urlConfig.options.line;
  if (urlConfig.options.windowLength) el("optWindow").value = urlConfig.options.windowLength;
  if (urlConfig.options.overlap !== undefined) el("optOverlap").value = urlConfig.options.overlap;
  if (urlConfig.options.tolerance !== undefined) el("optTolerance").value = urlConfig.options.tolerance;
}

async function useBuffer(buffer, label, fileUrl = null) {
  getBuffer = async () => buffer;
  sourceName = label;
  state.fileUrl = fileUrl;
  el("fileName").textContent = label;
  el("run").disabled = false;
  setStatus("loaded");
  // on a phone the run button is below the fold: bring it into view
  if (isNarrow()) {
    el("run").scrollIntoView({ behavior: "smooth", block: "center" });
  }
}

el("sampleLoad").onclick = async () => {
  const entry = catalog.find((item) => item.id === el("sampleSelect").value);
  if (!entry) return;
  el("sampleLoad").disabled = true;
  el("run").disabled = true;
  try {
    const buffer = await fetchWithProgress(entry.url, "loading");
    await useBuffer(
      buffer,
      `${entry.name} — ${entry.channels} ch, ${entry.seconds} s, ${entry.sfreq} Hz`,
      entry.url,
    );
  } catch (error) {
    el("status").textContent = `${t("error")}: ${error.message}`;
  } finally {
    el("sampleLoad").disabled = false;
  }
};

async function loadFromUrl(url, autostart = false) {
  el("urlLoad").disabled = true;
  el("run").disabled = true;
  try {
    const buffer = await fetchWithProgress(url, "loading");
    await useBuffer(buffer, url.split("/").pop() || "recording.edf", url);
    if (autostart) await runPipeline();
  } catch (error) {
    el("status").textContent =
      `${t("error")}: ${error.message}. ` +
      (lang === "ru"
        ? "Сервер, скорее всего, запрещает кросс-доменные запросы: скачайте файл и выберите его ниже, он обработается локально."
        : "The server probably blocks cross-origin requests: download the file and choose it below, it is processed locally.");
    el("file").focus();
  } finally {
    el("urlLoad").disabled = false;
  }
}

el("urlLoad").onclick = () => {
  const url = el("urlInput").value.trim();
  if (url) loadFromUrl(url);
};

el("file").onchange = (event) => {
  const file = event.target.files[0];
  if (!file) return;
  getBuffer = () => file.arrayBuffer();
  sourceName = file.name;
  state.fileUrl = null;
  el("fileName").textContent = `${file.name} (${(file.size / 1e6).toFixed(1)} MB)`;
  el("run").disabled = false;
  setStatus("loaded");
  if (isNarrow()) el("run").scrollIntoView({ behavior: "smooth", block: "center" });
};

async function readChannels(buffer, meta) {
  const perChunk = Math.max(1, Math.round(60 / meta.recordSeconds));
  const chunks = [];
  for (let first = 0; first < meta.nRecords; first += perChunk) {
    const count = Math.min(perChunk, meta.nRecords - first);
    chunks.push(readRecords(buffer, meta, first, count));
    el("status").textContent = `${t("reading")}… ${Math.round((100 * (first + count)) / meta.nRecords)} %`;
    await new Promise((r) => setTimeout(r, 0));
  }
  const nTimes = chunks.reduce((a, c) => a + c[0].length, 0);
  return chunks[0].map((_, c) => {
    const out = new Float32Array(nTimes);
    let pos = 0;
    for (const chunk of chunks) {
      out.set(chunk[c], pos);
      pos += chunk[c].length;
    }
    return out;
  });
}

async function choosePath(channels, sfreq, line) {
  if (mode === "f64") return { path: "cpu", precision: "f64", reason: "reasonExact", initMs: 0 };
  if (mode === "f32") return { path: "cpu", precision: "f32", reason: "reasonFast", initMs: 0 };
  if (forced === "cpu") return { path: "cpu", precision: "f64", reason: "reasonForced", initMs: 0 };

  // an explicit GPU choice wins over the short-file shortcut
  const duration = channels[0].length / sfreq;
  const tInit = performance.now();
  await gpuReady;
  const initMs = performance.now() - tInit;
  if (!gpu) {
    const reason = duration < 120 ? "reasonShort" : "reasonNoGpu";
    return { path: "cpu", precision: "f32", reason, initMs };
  }
  return { path: "gpu", precision: "f32", reason: "reasonGpu", initMs };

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
    reason: "probe",
    cpu: Math.round(cpuMs),
    gpu: Math.round(gpuMs),
    initMs,
  };
}

async function runPipeline() {
  if (!getBuffer) return;
  state.options = currentOptions();
  el("run").disabled = true;
  state.stages = [];
  let mark = performance.now();
  const lap = (key) => {
    const now = performance.now();
    state.stages.push({ key, ms: now - mark });
    mark = now;
  };
  try {
    const buffer = await getBuffer();
    lap("stageReadFile");
    const meta = parseEdf(buffer);
    lap("stageParseHeader");
    state.meta = meta;
    state.sfreq = meta.samplingRate;
    if (meta.durationSeconds > MAX_SECONDS) {
      throw new Error(
        `recording is ${(meta.durationSeconds / 3600).toFixed(1)} h, this demo handles up to ${MAX_SECONDS / 3600} h`,
      );
    }
    el("status").textContent = `${meta.nChannels} ch, ${meta.durationSeconds.toFixed(0)} s — ${t("reading")}…`;

    const channels = await readChannels(buffer, meta);
    lap("stageDecode");
    const nTimes = channels[0].length;
    const line = state.options.line || detectLine(channels[0], meta.samplingRate);
    state.line = line;
    state.before = channels[0];

    setStatus("choosingPath");
    await new Promise((r) => setTimeout(r, 0));
    const tChoice = performance.now();
    const choice = await choosePath(channels, meta.samplingRate, line);
    const choiceMs = performance.now() - tChoice;
    state.pathInfo = { path: choice.path, reason: choice.reason, cpu: choice.cpu, gpu: choice.gpu, precision: choice.precision };
    renderPath();
    if (choice.initMs) state.stages.push({ key: "stageDeviceInit", ms: choice.initMs });
    state.stages.push({ key: "stageCalibration", ms: Math.max(0, choiceMs - (choice.initMs || 0)) });
    mark = performance.now();

    setStatus("computing");
    el("status").textContent = `${t("computing")}… 0 %`;
    await new Promise((r) => setTimeout(r, 0));
    const t0 = performance.now();
    let clean;
    const onProgress = (p) => {
      el("status").textContent = `${t("computing")}… ${Math.round(p * 100)} %`;
    };
    const onStage = (key, ms) => state.stages.push({ key, ms });
    if (choice.path === "gpu") {
      clean = await notchRegressionGPU(channels, meta.samplingRate, line, makeRunnerSuite(gpu), {
        onProgress,
        onStage,
        windowLength: state.options.windowLength,
        overlap: state.options.overlap,
        tolerance: state.options.tolerance,
        harmonics: state.options.harmonics,
        yield: () => new Promise((r) => setTimeout(r, 0)),
      });
    } else {
      clean = await notchRegressionChunked(channels, meta.samplingRate, line, {
        onProgress,
        precision: choice.precision,
        windowLength: state.options.windowLength,
        overlap: state.options.overlap,
        tolerance: state.options.tolerance,
        harmonics: state.options.harmonics,
      });
      lap("stageCpuFilter");
    }
    const seconds = (performance.now() - t0) / 1000;
    state.clean = clean;

    const before = linePower(channels[0], meta.samplingRate, line);
    const after = linePower(clean[0], meta.samplingRate, line);
    const db = 10 * Math.log10(before / Math.max(after, 1e-300));
    const pct = 100 * (1 - after / Math.max(before, 1e-300));
    // a median is the right probe here: artefacts on stim-channel files show up
    // as energy in the silent stretches, which leaves the rms and the maximum
    // almost unchanged
    const medianAbs = (a) => {
      const step = Math.max(1, Math.floor(a.length / 5000));
      const v = [];
      for (let i = 0; i < a.length; i += step) v.push(Math.abs(a[i]));
      v.sort((x, y) => x - y);
      return v[Math.floor(v.length / 2)] || 0;
    };
    const louder = medianAbs(clean[0]) > medianAbs(channels[0]) * 1.5;
    state.atten = { before, after, db, pct, weak: pct < 50, line, louder };
    renderAtten();

    el("sCh").textContent = channels.length;
    el("sSec").textContent = (nTimes / meta.samplingRate).toFixed(0);
    el("sBefore").textContent = before.toExponential(2);
    el("sAfter").textContent = after.toExponential(2);
    el("sRate").textContent = `${(nTimes / meta.samplingRate / seconds).toFixed(0)}× realtime`;

    el("results").hidden = false;
    mark = performance.now();
    renderCharts();
    lap("stageCharts");
    renderProfile();
    setStatus("done", { s: seconds.toFixed(2), path: choice.path });
    el("profileBox").hidden = false;
  } catch (error) {
    el("status").textContent = `${t("error")}: ${error.message}`;
    console.error(error);
  } finally {
    el("run").disabled = false;
  }
}

el("run").onclick = runPipeline;

function shareUrl() {
  if (!state.fileUrl) return null;
  const hash = buildHash({
    file: state.fileUrl,
    options: state.options,
    mode,
    autostart: true,
  });
  return `${location.origin}${location.pathname}${hash}`;
}

el("share").onclick = async () => {
  const url = shareUrl();
  if (!url) {
    setStatus("shareLocal");
    return;
  }
  // copy first: the link is then safe even if the share sheet is cancelled,
  // and on a desktop there is usually no sheet at all
  let copied = false;
  try {
    await navigator.clipboard.writeText(url);
    copied = true;
  } catch {
    /* clipboard may be blocked: the prompt below is the fallback */
  }
  if (typeof navigator.share === "function") {
    try {
      await navigator.share({ title: document.title, url });
    } catch {
      /* cancelled: the clipboard already has the link */
    }
  }
  if (copied) {
    setStatus("shareCopied");
  } else {
    window.prompt(t("sharePrompt"), url);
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

function renderProfile() {
  const body = el("profile");
  body.innerHTML = "";
  if (!state.stages.length) return;
  const merged = [];
  const index = new Map();
  for (const stage of state.stages) {
    if (index.has(stage.key)) {
      merged[index.get(stage.key)].ms += stage.ms;
    } else {
      index.set(stage.key, merged.length);
      merged.push({ key: stage.key, ms: stage.ms });
    }
  }
  const total = merged.reduce((a, s) => a + s.ms, 0);
  for (const stage of merged) {
    const tr = document.createElement("tr");
    const name = document.createElement("td");
    name.textContent = t(stage.key);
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
  tr.innerHTML = `<td>${t("total")}</td><td>${total.toFixed(1)}</td><td>100 %</td>`;
  body.append(tr);
  el("profileNote").textContent = `${state.pathInfo ? state.pathInfo.path : ""}, ${state.meta ? state.meta.nChannels : ""} ch`;
}

function renderCharts() {
  const meta = state.meta;
  if (!meta || !state.clean || !state.before) return;
  const sfreq = meta.samplingRate;
  const before = state.before;
  const after = state.clean[0];
  const cBefore = cssColor("--chart-before", "#8a94a6");
  const cAfter = cssColor("--chart-after", "#2f7d4f");
  const cRaw = cssColor("--chart-raw", "#b5651d");

  const excerpt = Math.min(before.length, Math.round(2 * sfreq));
  signalChart.setSeries(
    [
      { y: before.subarray(0, excerpt), start: 0, step: 1 / sfreq, color: cBefore, width: 1, alpha: 0.7 },
      { y: after.subarray(0, excerpt), start: 0, step: 1 / sfreq, color: cAfter, width: 1.2 },
    ],
    [0, excerpt / sfreq],
  );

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

renderStatic();
applyUrlOptions();

if (urlConfig.file) {
  el("urlInput").value = urlConfig.file;
  loadFromUrl(urlConfig.file, urlConfig.autostart);
}
