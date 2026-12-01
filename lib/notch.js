// Line-noise removal by local least-squares regression, following the
// reference implementation in mnextend (`remove_line_noise`):
//
//   * every positive integer harmonic below Nyquist is fitted, not just the
//     first two;
//   * the sinusoids are fitted jointly with an offset, and the offset is not
//     subtracted;
//   * the window is a symmetric Hann taper, overlap-add is divided by the sum
//     of the tapers;
//   * the line frequency is estimated in every window by maximising the power
//     at the fundamental and its harmonics.

import { createTracker } from "./tracker.js";

export function harmonicCount(sfreq, lineHz) {
  const nyquist = sfreq / 2;
  return Math.max(1, Math.floor((nyquist - 1e-9) / lineHz));
}

// Symmetric Hann, the same shape numpy.hanning(n + 2)[1:-1] gives.
export function hann(n, A = Float64Array) {
  const w = new A(n);
  for (let i = 0; i < n; i++) {
    w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (n + 1));
  }
  return w;
}

// Basis matrix [1, cos(k w t), sin(k w t) ...] as columns of length n.
export function basisColumns(n, sfreq, lineHz, nHarm, A = Float64Array) {
  const cols = [new A(n).fill(1)];
  for (let k = 1; k <= nHarm; k++) {
    const w = (2 * Math.PI * k * lineHz) / sfreq;
    const c = new A(n);
    const s = new A(n);
    for (let i = 0; i < n; i++) {
      c[i] = Math.cos(w * i);
      s[i] = Math.sin(w * i);
    }
    cols.push(c, s);
  }
  return cols;
}

// Solve a small dense system with partial pivoting.
export function solve(a, b) {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r;
    [m[col], m[piv]] = [m[piv], m[col]];
    const d = m[col][col] || 1e-30;
    for (let c = col; c <= n; c++) m[col][c] /= d;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = m[r][col];
      if (!f) continue;
      for (let c = col; c <= n; c++) m[r][c] -= f * m[col][c];
    }
  }
  return m.map((row) => row[n]);
}

export function gramMatrix(cols) {
  const k = cols.length;
  const g = Array.from({ length: k }, () => new Float64Array(k));
  for (let a = 0; a < k; a++) {
    for (let b = a; b < k; b++) {
      let acc = 0;
      const ca = cols[a];
      const cb = cols[b];
      for (let i = 0; i < ca.length; i++) acc += ca[i] * cb[i];
      g[a][b] = g[b][a] = acc;
    }
  }
  return g;
}

export function invert(m) {
  const k = m.length;
  return Array.from({ length: k }, (_, i) =>
    solve(m.map((r) => [...r]), Array.from({ length: k }, (_, j) => (i === j ? 1 : 0))),
  );
}

// Power at every harmonic of a candidate frequency, summed over the samples.
export function harmonicPower(mean, sfreq, freq, nHarm) {
  let power = 0;
  for (let k = 1; k <= nHarm; k++) {
    const w = (2 * Math.PI * k * freq) / sfreq;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    let c = 1;
    let s = 0;
    let re = 0;
    let im = 0;
    for (let i = 0; i < mean.length; i++) {
      re += mean[i] * c;
      im -= mean[i] * s;
      const nc = c * cw - s * sw;
      s = s * cw + c * sw;
      c = nc;
    }
    power += re * re + im * im;
  }
  return power;
}

// Coarse grid plus a ternary search, the same objective mnextend maximises.
export function estimateFreq(mean, sfreq, nominal, tolerance, nHarm, steps = 41) {
  if (tolerance <= 0) return nominal;
  const n = mean.length;
  // demean: large offsets would otherwise leak into the estimate
  let mu = 0;
  for (let i = 0; i < n; i++) mu += mean[i];
  mu /= n;
  const centred = new Float32Array(n);
  for (let i = 0; i < n; i++) centred[i] = mean[i] - mu;

  let best = nominal;
  let bestPower = -1;
  const span = 2 * tolerance;
  for (let s = 0; s < steps; s++) {
    const f = nominal - tolerance + (span * s) / (steps - 1);
    const p = harmonicPower(centred, sfreq, f, nHarm);
    if (p > bestPower) {
      bestPower = p;
      best = f;
    }
  }

  let lo = Math.max(nominal - tolerance, best - span / (steps - 1));
  let hi = Math.min(nominal + tolerance, best + span / (steps - 1));
  for (let iter = 0; iter < 40 && hi - lo > 1e-7; iter++) {
    const m1 = lo + (hi - lo) / 3;
    const m2 = hi - (hi - lo) / 3;
    if (harmonicPower(centred, sfreq, m1, nHarm) < harmonicPower(centred, sfreq, m2, nHarm)) {
      lo = m1;
    } else {
      hi = m2;
    }
  }
  return (lo + hi) / 2;
}

export function planWindows(nTimes, sfreq, windowLength, overlap) {
  const nWin = Math.max(2, Math.min(Math.round(windowLength * sfreq), nTimes));
  const hop = Math.max(1, Math.round(nWin * (1 - overlap)));
  const starts = [];
  if (nTimes <= nWin) {
    starts.push(0);
  } else {
    for (let s = 0; s + nWin <= nTimes; s += hop) starts.push(s);
    const last = nTimes - nWin;
    if (starts[starts.length - 1] !== last) starts.push(last);
  }
  const taper = hann(nWin);
  const weights = new Float32Array(nTimes);
  for (const s of starts) for (let i = 0; i < nWin; i++) weights[s + i] += taper[i];
  return { nWin, hop, starts, taper, weights };
}

function channelMean(channels, start, n, A = Float64Array) {
  const mean = new A(n);
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    for (let i = 0; i < n; i++) mean[i] += ch[start + i];
  }
  for (let i = 0; i < n; i++) mean[i] /= channels.length;
  return mean;
}

function normalize(clean, weights, nCh, nTimes) {
  for (let c = 0; c < nCh; c++) {
    const out = clean[c];
    for (let i = 0; i < nTimes; i++) out[i] /= weights[i] || 1;
  }
}

// Least-squares fit of the sinusoids (offset included in the model but not
// subtracted) for one window and one channel.
function fitChannel(cols, invG, y, start, n, ArrayType = Float64Array) {
  const m = cols.length;
  const rhs = new Float64Array(m);
  for (let a = 0; a < m; a++) {
    const ca = cols[a];
    let acc = 0;
    for (let i = 0; i < n; i++) acc += ca[i] * y[start + i];
    rhs[a] = acc;
  }
  const coef = new Float64Array(m);
  for (let a = 0; a < m; a++) {
    let acc = 0;
    for (let b = 0; b < m; b++) acc += invG[a][b] * rhs[b];
    coef[a] = acc;
  }
  // subtract everything except the offset (column 0)
  const out = new ArrayType(n);
  for (let i = 0; i < n; i++) {
    let fit = 0;
    for (let a = 1; a < m; a++) fit += coef[a] * cols[a][i];
    out[i] = y[start + i] - fit;
  }
  return out;
}

function createCpuSession(channels, sfreq, lineHz, options) {
  const windowLength = options.windowLength ?? 5.0;
  const overlap = options.overlap ?? 0.5;
  const tolerance = options.tolerance ?? 0.1;
  const nCh = channels.length;
  const nTimes = channels[0].length;
  const nHarm = options.harmonics ?? harmonicCount(sfreq, lineHz);
  const ArrayType = options.precision === "f32" ? Float32Array : Float64Array;
  const { nWin, starts, taper, weights } = planWindows(nTimes, sfreq, windowLength, overlap);
  const tracker = tolerance > 0
    ? createTracker({ sfreq, windowSamples: nWin, lineHz, harmonics: nHarm, tolerance })
    : null;

  // status and stim channels carry raw integers; mnextend estimates the line on
  // the data channels only, so do the same here
  const estimateChannels = channels.filter((ch) => {
    let peak = 0;
    for (let i = 0; i < ch.length; i += 7) peak = Math.max(peak, Math.abs(ch[i]));
    return peak < 1e-3;
  });
  const estimationSource = estimateChannels.length ? estimateChannels : channels;

  const clean = channels.map(() => new ArrayType(nTimes));

  function step(from, to) {
    for (let wi = from; wi < to; wi++) {
      const start = starts[wi];
      let freq = lineHz;
      if (tracker) freq = tracker.estimate(estimationSource, start)[0];
      const cols = basisColumns(nWin, sfreq, freq, nHarm, ArrayType);
      const invG = invert(gramMatrix(cols));
      for (let c = 0; c < nCh; c++) {
        const residual = fitChannel(cols, invG, channels[c], start, nWin, ArrayType);
        const out = clean[c];
        for (let i = 0; i < nWin; i++) out[start + i] += residual[i] * taper[i];
      }
    }
  }

  return {
    total: starts.length,
    step,
    finish() {
      normalize(clean, weights, nCh, nTimes);
      return clean;
    },
  };
}

export function notchRegression(channels, sfreq, lineHz, options = {}) {
  const session = createCpuSession(channels, sfreq, lineHz, options);
  session.step(0, session.total);
  if (options.onProgress) options.onProgress(1);
  return session.finish();
}

// Same maths, but the work is split into chunks with a real pause between
// them, so the progress bar moves and the page stays responsive.
export async function notchRegressionChunked(channels, sfreq, lineHz, options = {}) {
  const session = createCpuSession(channels, sfreq, lineHz, options);
  const chunk = Math.max(1, options.chunk ?? 8);
  for (let first = 0; first < session.total; first += chunk) {
    session.step(first, Math.min(first + chunk, session.total));
    if (options.onProgress) options.onProgress(Math.min(1, (first + chunk) / session.total));
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return session.finish();
}

// Same algorithm, but the per-channel fit of a batch of windows runs in one
// GPU dispatch. `runner` provides runBatch and estimateBatch (see gpu.js).
export async function notchRegressionGPU(channels, sfreq, lineHz, runner, options = {}) {
  const windowLength = options.windowLength ?? 5.0;
  const overlap = options.overlap ?? 0.5;
  const tolerance = options.tolerance ?? 0.1;
  const nCh = channels.length;
  const nTimes = channels[0].length;
  const nHarm = options.harmonics ?? harmonicCount(sfreq, lineHz);
  const { nWin, starts, taper, weights } = planWindows(nTimes, sfreq, windowLength, overlap);
  const m = 1 + 2 * nHarm;
  const batchSize = Math.max(1, options.batchSize ?? 64);
  const stage = options.onStage || (() => {});
  let tick = performance.now();
  const mark = (key) => {
    const now = performance.now();
    stage(key, now - tick);
    tick = now;
  };

  const clean = channels.map(() => new Float32Array(nTimes));
  // the GPU buffers are float32; the CPU taper is float64
  const taper32 = Float32Array.from(taper);

  for (let first = 0; first < starts.length; first += batchSize) {
    const batch = starts.slice(first, first + batchSize);
    const nB = batch.length;

    tick = performance.now();
    const tapered = new Float32Array(nB * nWin);
    batch.forEach((start, w) => {
      const mean = channelMean(channels, start, nWin);
      // the estimator demeans anyway; taper only for the GPU scan is not needed
      tapered.set(mean, w * nWin);
    });
    mark("stageGpuMeans");

    let freqs;
    if (runner.estimateBatch) {
      const coarse = new Float32Array(41);
      for (let s = 0; s < 41; s++) coarse[s] = -tolerance + (2 * tolerance * s) / 40;
      const step1 = (2 * tolerance) / 40;
      const fine = new Float32Array(11);
      for (let s = 0; s < 11; s++) fine[s] = -step1 + (2 * step1 * s) / 10;
      const step2 = (2 * step1) / 10;
      const finer = new Float32Array(11);
      for (let s = 0; s < 11; s++) finer[s] = -step2 + (2 * step2 * s) / 10;

      const best = async (deltas, nominal) => {
        const powers = await runner.estimateBatch({
          tapered, nWin, nBatch: nB, deltas, nominal, sfreq, harmonics: nHarm,
        });
        const out = new Float32Array(nB);
        for (let w = 0; w < nB; w++) {
          let pick = 0;
          let top = -1;
          for (let d = 0; d < deltas.length; d++) {
            const v = powers[w * deltas.length + d];
            if (v > top) { top = v; pick = d; }
          }
          out[w] = (typeof nominal === "number" ? nominal : nominal[w]) + deltas[pick];
        }
        return out;
      };

      const f1 = await best(coarse, lineHz);
      mark("stageGpuScan41");
      const f2 = await best(fine, f1);
      mark("stageGpuScan11");
      freqs = await best(finer, f2);
      mark("stageGpuScanFine");
    } else {
      freqs = batch.map((start) => estimateFreq(channelMean(channels, start, nWin), sfreq, lineHz, tolerance, nHarm));
    }

    tick = performance.now();
    const basisPack = new Float32Array(nB * m * nWin);
    const gramPack = new Float32Array(nB * m * m);
    const dataPack = new Float32Array(nB * nCh * nWin);

    batch.forEach((start, w) => {
      const cols = basisColumns(nWin, sfreq, freqs[w], nHarm);
      const inv = invert(gramMatrix(cols));
      const bb = w * m * nWin;
      cols.forEach((col, a) => basisPack.set(col, bb + a * nWin));
      const gb = w * m * m;
      inv.forEach((row, a) => gramPack.set(row, gb + a * m));
      for (let c = 0; c < nCh; c++) {
        const off = (w * nCh + c) * nWin;
        const src = channels[c];
        for (let i = 0; i < nWin; i++) dataPack[off + i] = src[start + i];
      }
    });
    mark("stageGpuBasis");

    const res = await runner.runBatch({
      basis: basisPack, gramInv: gramPack, data: dataPack, taper: taper32, nWin, nCh, nBatch: nB, m,
    });
    mark("stageGpuProject");

    batch.forEach((start, w) => {
      for (let c = 0; c < nCh; c++) {
        const off = (w * nCh + c) * nWin;
        const out = clean[c];
        for (let i = 0; i < nWin; i++) out[start + i] += res[off + i];
      }
    });
    mark("stageGpuOverlap");

    if (options.onProgress) options.onProgress(Math.min(1, (first + nB) / starts.length));
    if (options.yield) await options.yield();
  }

  tick = performance.now();
  normalize(clean, weights, nCh, nTimes);
  mark("stageNormalise");
  return clean;
}
