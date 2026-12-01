#!/usr/bin/env node
// Console runner for the same code the browser demo uses.
//
//   node tools/notch_cli.mjs input.edf [options]
//   cat input.edf | node tools/notch_cli.mjs - [options]
//
// Options:
//   --line 50|60         line frequency (default: detect 50 or 60)
//   --window 5           window length in seconds
//   --overlap 0.5        overlap between windows
//   --tolerance 0.1      how far the line may drift, Hz
//   --harmonics N        number of harmonics (default: all below Nyquist)
//   --device cpu|gpu     run on the CPU or through WebGPU in a headless browser
//   --precision f64|f32  float64 matches mnextend, float32 is lighter
//   --json out.json      write statistics
//   --out cleaned.f32    write cleaned samples, channel-major float32
//   --plot out.svg       write a picture: signal before/after and spectrum
//   --seconds 2          how much signal to draw
//   --raw --sfreq 250 --channels 8   read raw float32 instead of EDF
//
// Exit code 1 if the filter leaves more line power than it removes.

import { readFileSync, writeFileSync, existsSync, statSync } from "node:fs";
import { parseEdf, readRecords } from "../docs/lib/edf.js";
import { notchRegression, harmonicCount } from "../docs/lib/notch.js";

const args = process.argv.slice(2);
if (!args.length) {
  console.error(readFileSync(new URL(import.meta.url)).toString().split("\n").slice(1, 20).join("\n"));
  process.exit(2);
}

const input = args[0];
const opt = {
  line: 0, window: 5.0, overlap: 0.5, tolerance: 0.1, harmonics: 0, seconds: 2,
  precision: "f64", device: "cpu",
};
const files = { json: null, out: null, plot: null };
let raw = false;
let sfreq = 250;
let nChannels = 1;

for (let i = 1; i < args.length; i++) {
  const a = args[i];
  const next = () => args[++i];
  if (a === "--line") opt.line = Number(next());
  else if (a === "--window") opt.window = Number(next());
  else if (a === "--overlap") opt.overlap = Number(next());
  else if (a === "--tolerance") opt.tolerance = Number(next());
  else if (a === "--harmonics") opt.harmonics = Number(next());
  else if (a === "--seconds") opt.seconds = Number(next());
  else if (a === "--precision") opt.precision = next();
  else if (a === "--device") opt.device = next();
  else if (a === "--json") files.json = next();
  else if (a === "--out") files.out = next();
  else if (a === "--plot") files.plot = next();
  else if (a === "--raw") raw = true;
  else if (a === "--sfreq") sfreq = Number(next());
  else if (a === "--channels") nChannels = Number(next());
  else {
    console.error(`unknown option: ${a}`);
    process.exit(2);
  }
}

function loadInput() {
  const buffer = input === "-" ? readFileSync(0) : readFileSync(input);
  const ab = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  if (raw) {
    const data = new Float32Array(ab);
    const nTimes = Math.floor(data.length / nChannels);
    const channels = Array.from({ length: nChannels }, (_, c) => data.subarray(c * nTimes, (c + 1) * nTimes));
    return { channels, sfreq, label: input };
  }
  const meta = parseEdf(ab);
  const channels = readRecords(ab, meta, 0, meta.nRecords);
  return { channels, sfreq: meta.samplingRate, label: meta.labels?.[0] ?? input };
}

function linePower(signal, fs, f) {
  let re = 0;
  let im = 0;
  const w = (2 * Math.PI * f) / fs;
  for (let i = 0; i < signal.length; i++) {
    re += signal[i] * Math.cos(w * i);
    im -= signal[i] * Math.sin(w * i);
  }
  return (re * re + im * im) / (signal.length * signal.length);
}

function detectLine(channels, fs) {
  const power = (f) => {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * f) / fs;
    const sig = channels[0];
    for (let i = 0; i < sig.length; i += 4) {
      re += sig[i] * Math.cos(w * i);
      im -= sig[i] * Math.sin(w * i);
    }
    return re * re + im * im;
  };
  return power(60) >= power(50) ? 60 : 50;
}

function spectrum(signal, fs, maxN = 1 << 16) {
  const n = 1 << Math.floor(Math.log2(Math.max(2, Math.min(signal.length, maxN))));
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  re.set(signal.subarray(0, n));
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const ar = re[i + j];
        const ai = im[i + j];
        const br = re[i + j + len / 2] * cr - im[i + j + len / 2] * ci;
        const bi = re[i + j + len / 2] * ci + im[i + j + len / 2] * cr;
        re[i + j] = ar + br;
        im[i + j] = ai + bi;
        re[i + j + len / 2] = ar - br;
        im[i + j + len / 2] = ai - bi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
  const mag = new Float32Array(n / 2);
  for (let k = 0; k < n / 2; k++) mag[k] = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-30);
  return { mag, n };
}

function svgPlot(before, after, fs, line, seconds) {
  const w = 900;
  const h = 520;
  const n = Math.min(before.length, Math.round(seconds * fs));
  const bounds = (a) => {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < n; i++) {
      lo = Math.min(lo, a[i]);
      hi = Math.max(hi, a[i]);
    }
    return [lo, hi];
  };
  const [lo, hi] = bounds(before);
  const path = (a) => {
    let d = "";
    for (let i = 0; i < n; i++) {
      const x = 50 + (760 * i) / Math.max(1, n - 1);
      const y = 230 - (190 * (a[i] - lo)) / (hi - lo || 1);
      d += `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
    }
    return d;
  };

  const a = spectrum(before, fs);
  const b = spectrum(after, fs);
  const fMax = Math.min(fs / 2, line * 2.2);
  const kMax = Math.floor((fMax / fs) * a.n);
  let sLo = Infinity;
  let sHi = -Infinity;
  for (let k = 1; k < kMax; k++) {
    sLo = Math.min(sLo, a.mag[k], b.mag[k]);
    sHi = Math.max(sHi, a.mag[k], b.mag[k]);
  }
  const specPath = (mag) => {
    let d = "";
    for (let k = 1; k < kMax; k++) {
      const x = 50 + (760 * (k - 1)) / Math.max(1, kMax - 2);
      const y = 500 - (190 * (mag[k] - sLo)) / (sHi - sLo || 1);
      d += `${k > 1 ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
    }
    return d;
  };

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<rect width="100%" height="100%" fill="#ffffff"/>
<text x="50" y="24" font-family="system-ui" font-size="14" fill="#333">signal, first ${seconds} s</text>
<path d="${path(before)}" fill="none" stroke="#b5651d" stroke-width="1" opacity="0.8"/>
<path d="${path(after)}" fill="none" stroke="#2f7d4f" stroke-width="1.2"/>
<text x="50" y="290" font-family="system-ui" font-size="14" fill="#333">spectrum, 0..${fMax.toFixed(0)} Hz</text>
<path d="${specPath(a.mag)}" fill="none" stroke="#b5651d" stroke-width="1" opacity="0.8"/>
<path d="${specPath(b.mag)}" fill="none" stroke="#2f7d4f" stroke-width="1.2"/>
<text x="50" y="514" font-family="system-ui" font-size="12" fill="#666">orange: before, green: after</text>
</svg>
`;
}

const { channels, sfreq: fs } = loadInput();
const line = opt.line || detectLine(channels, fs);
const nHarm = opt.harmonics || harmonicCount(fs, line);

async function runOnGpu(channels, fs, line, nHarm) {
  const { createServer } = await import("node:http");
  const { mkdtempSync, writeFileSync, readFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join, extname } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const { chromium } = await import("playwright");

  const docsRoot = fileURLToPath(new URL("../", import.meta.url));
  const tmp = mkdtempSync(join(tmpdir(), "notch-gpu-"));
  const nTimes = channels[0].length;
  const flat = new Float32Array(channels.length * nTimes);
  channels.forEach((ch, c) => flat.set(ch, c * nTimes));
  writeFileSync(join(tmp, "job.bin"), Buffer.from(flat.buffer));
  writeFileSync(
    join(tmp, "job.json"),
    JSON.stringify({
      channels: channels.length,
      samples: nTimes,
      sfreq: fs,
      line,
      dataUrl: "/job/job.bin",
      options: {
        windowLength: opt.window,
        overlap: opt.overlap,
        tolerance: opt.tolerance,
        harmonics: nHarm,
        batchSize: 64,
      },
    }),
  );

  let result = null;
  let seconds = 0;
  let adapter = "gpu";
  const server = createServer((req, res) => {
    const url = decodeURIComponent((req.url || "/").split("?")[0]);
    if (req.method === "POST" && url === "/result") {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        writeFileSync(join(tmp, "result.bin"), body);
        seconds = Number(req.headers["x-seconds"] || 0);
        adapter = String(req.headers["x-device"] || "gpu");
        res.writeHead(200);
        res.end("ok");
      });
      return;
    }
    if (url.startsWith("/job/")) {
      const file = join(tmp, url.slice(5));
      if (existsSync(file)) {
        res.writeHead(200, { "content-type": "application/octet-stream" });
        res.end(readFileSync(file));
        return;
      }
    }
    const rel = url.replace(/^\/+/, "");
    let file = join(docsRoot, rel || "index.html");
    if (!existsSync(file) || !statSync(file).isFile()) file = join(docsRoot, "index.html");
    const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
    res.writeHead(200, { "content-type": types[extname(file)] || "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;

  const browser = await chromium.launch({
    channel: "msedge",
    headless: true,
    args: ["--enable-unsafe-webgpu", "--enable-features=Vulkan", "--use-angle=d3d11"],
  });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${port}/gpu_worker.html?job=/job/job.json`);
    await page.waitForFunction(() => window.__done === true || window.__error, { timeout: 600000 });
    const error = await page.evaluate(() => window.__error || null);
    if (error) throw new Error(error);
    const buf = readFileSync(join(tmp, "result.bin"));
    result = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  } finally {
    await browser.close();
    server.close();
  }

  const clean = channels.map((_, c) => result.subarray(c * nTimes, (c + 1) * nTimes));
  return { clean, seconds, adapter };
}

let clean;
let seconds;
let device = opt.device;
if (opt.device === "gpu") {
  const gpuRun = await runOnGpu(channels, fs, line, nHarm);
  clean = gpuRun.clean;
  seconds = gpuRun.seconds;
  device = `gpu (${gpuRun.adapter})`;
} else {
  const t0 = performance.now();
  clean = notchRegression(channels, fs, line, {
    windowLength: opt.window,
    overlap: opt.overlap,
    tolerance: opt.tolerance,
    harmonics: nHarm,
    precision: opt.precision,
  });
  seconds = (performance.now() - t0) / 1000;
}

const perChannel = channels.map((ch, c) => {
  const before = linePower(ch, fs, line);
  const after = linePower(clean[c], fs, line);
  return { channel: c, before, after, db: 10 * Math.log10(before / Math.max(after, 1e-300)) };
});
const meanBefore = perChannel.reduce((s, p) => s + p.before, 0) / perChannel.length;
const meanAfter = perChannel.reduce((s, p) => s + p.after, 0) / perChannel.length;
const summary = {
  engine: "js",
  channels: channels.length,
  samples: channels[0].length,
  sfreq: fs,
  line,
  harmonics: nHarm,
  window: opt.window,
  overlap: opt.overlap,
  seconds: Number(seconds.toFixed(3)),
  realtime: Number((channels[0].length / fs / seconds).toFixed(0)),
  before: meanBefore,
  after: meanAfter,
  db: 10 * Math.log10(meanBefore / Math.max(meanAfter, 1e-300)),
  perChannel,
};

if (files.out) {
  const n = channels[0].length;
  const flat = new Float32Array(channels.length * n);
  clean.forEach((ch, c) => flat.set(ch, c * n));
  writeFileSync(files.out, Buffer.from(flat.buffer));
}
if (files.json) writeFileSync(files.json, JSON.stringify(summary, null, 2));
if (files.plot) writeFileSync(files.plot, svgPlot(channels[0], clean[0], fs, line, opt.seconds));

console.log(JSON.stringify({ ...summary, perChannel: undefined }, null, 2));
process.exit(meanAfter < meanBefore ? 0 : 1);
