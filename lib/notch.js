// Line-noise removal by local least-squares regression (same maths as the MNE
// patch): per window, fit offset + cos/sin at the line frequency and its
// harmonics across all channels, subtract the fitted sinusoids, overlap-add.

export const HARMONICS = [1, 2];

export function basis(n, sfreq, freq) {
  const cols = [new Float32Array(n).fill(1)];
  for (const k of HARMONICS) {
    const w = (2 * Math.PI * k * freq) / sfreq;
    const c = new Float32Array(n);
    const s = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      c[i] = Math.cos(w * i);
      s[i] = Math.sin(w * i);
    }
    cols.push(c, s);
  }
  return cols;
}

export function gram(cols) {
  const k = cols.length;
  const a = Array.from({ length: k }, () => new Float64Array(k));
  for (let x = 0; x < k; x++) {
    for (let y = x; y < k; y++) {
      let acc = 0;
      const cx = cols[x];
      const cy = cols[y];
      for (let i = 0; i < cx.length; i++) acc += cx[i] * cy[i];
      a[x][y] = a[y][x] = acc;
    }
  }
  return a;
}

function solve(a, b) {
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

function project(cols, y) {
  const k = cols.length;
  const aty = new Float64Array(k);
  for (let a = 0; a < k; a++) {
    const ca = cols[a];
    let acc = 0;
    for (let i = 0; i < ca.length; i++) acc += ca[i] * y[i];
    aty[a] = acc;
  }
  return aty;
}

function coefFrom(gramInv, aty) {
  const k = aty.length;
  const out = new Float64Array(k);
  for (let a = 0; a < k; a++) {
    let acc = 0;
    for (let b = 0; b < k; b++) acc += gramInv[a][b] * aty[b];
    out[a] = acc;
  }
  return out;
}

export function invert(a) {
  const k = a.length;
  return Array.from({ length: k }, (_, i) =>
    solve(a.map((r) => [...r]), Array.from({ length: k }, (_, j) => (i === j ? 1 : 0))),
  );
}

export function detrendedMean(channels, start, n) {
  const mean = new Float32Array(n);
  for (let c = 0; c < channels.length; c++) {
    const ch = channels[c];
    for (let i = 0; i < n; i++) mean[i] += ch[start + i];
  }
  let mu = 0;
  for (let i = 0; i < n; i++) mu += mean[i];
  mu /= n;
  for (let i = 0; i < n; i++) mean[i] = mean[i] / channels.length - mu;
  return mean;
}

export function scanDeltas(tolerance, steps = 41) {
  const out = new Float32Array(steps);
  for (let s = 0; s < steps; s++) out[s] = -tolerance + (2 * tolerance * s) / (steps - 1);
  return out;
}

export function taperMean(meanIn) {
  const n = meanIn.length;
  const mean = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mean[i] = meanIn[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  }
  return mean;
}

export function powerAt(mean, sfreq, freq) {
  const n = mean.length;
  let power = 0;
  for (const k of HARMONICS) {
    const w = (2 * Math.PI * freq * k) / sfreq;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    let c = 1;
    let s = 0;
    let re = 0;
    let im = 0;
    for (let i = 0; i < n; i++) {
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

// Newton-style refinement of the coarse pick; three steps were enough on every
// recording we compared against mnextend.
export function refineFreq(mean, freqIn, sfreq, tolerance = 0.1) {
  let freq = freqIn;
  for (let iter = 0; iter < 3; iter++) {
    const cols = basis(mean.length, sfreq, freq);
    const inv = invert(gram(cols));
    const coef = coefFrom(inv, project(cols, mean));
    let num = 0;
    let den = 0;
    // the derivative needs cos/sin at the same grid; rotate a phasor per
    // harmonic instead of calling trigonometry on every sample
    const cw = HARMONICS.map((k) => Math.cos((2 * Math.PI * k * freq) / sfreq));
    const sw = HARMONICS.map((k) => Math.sin((2 * Math.PI * k * freq) / sfreq));
    const c = HARMONICS.map(() => 1);
    const sn = HARMONICS.map(() => 0);
    for (let i = 0; i < mean.length; i++) {
      let g = 0;
      for (let h = 0; h < HARMONICS.length; h++) {
        const k = HARMONICS[h];
        g += ((k * 2 * Math.PI * i) / sfreq) * (-coef[1 + 2 * h] * sn[h] + coef[2 + 2 * h] * c[h]);
      }
      let fit = 0;
      for (let a = 0; a < cols.length; a++) fit += coef[a] * cols[a][i];
      num += (mean[i] - fit) * g;
      den += g * g;
      for (let h = 0; h < HARMONICS.length; h++) {
        const nc = c[h] * cw[h] - sn[h] * sw[h];
        sn[h] = sn[h] * cw[h] + c[h] * sw[h];
        c[h] = nc;
      }
    }
    if (den <= 0) break;
    const step = Math.max(-0.25 * tolerance, Math.min(0.25 * tolerance, num / den));
    freq += step;
    if (Math.abs(step) < 1e-7) break;
  }
  return freq;
}

export function estimateFreq(meanIn, sfreq, nominal, tolerance = 0.1) {
  const mean = taperMean(meanIn);
  const deltas = scanDeltas(tolerance);
  let bestDelta = deltas[0];
  let bestPower = -1;
  for (const delta of deltas) {
    const power = powerAt(mean, sfreq, nominal + delta);
    if (power > bestPower) {
      bestPower = power;
      bestDelta = delta;
    }
  }
  return refineFreq(mean, nominal + bestDelta, sfreq, tolerance);
}

export function planWindows(nTimes, sfreq, windowLength, overlap) {
  const nWin = Math.max(2, Math.min(Math.round(windowLength * sfreq), nTimes));
  const hop = Math.max(1, Math.round(nWin * (1 - overlap)));
  const starts = [];
  for (let s = 0; s + nWin <= nTimes; s += hop) starts.push(s);
  if (starts.length && starts[starts.length - 1] !== nTimes - nWin && nTimes > nWin) {
    starts.push(nTimes - nWin);
  }
  const taper = new Float32Array(nWin);
  for (let i = 0; i < nWin; i++) taper[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nWin);
  const weights = new Float32Array(nTimes);
  for (const s of starts) for (let i = 0; i < nWin; i++) weights[s + i] += taper[i];
  return { nWin, hop, starts, taper, weights };
}

function normalize(clean, weights, nCh, nTimes) {
  for (let c = 0; c < nCh; c++) {
    const out = clean[c];
    for (let i = 0; i < nTimes; i++) out[i] /= weights[i] || 1;
  }
}

export function notchRegression(channels, sfreq, lineHz, options = {}) {
  const windowLength = options.windowLength ?? 5.0;
  const overlap = options.overlap ?? 0.5;
  const tolerance = options.tolerance ?? 0.1;
  const nCh = channels.length;
  const nTimes = channels[0].length;
  const { nWin, starts, taper, weights } = planWindows(nTimes, sfreq, windowLength, overlap);
  const reportEvery = Math.max(1, Math.floor(starts.length / 50));

  const clean = channels.map(() => new Float32Array(nTimes));
  starts.forEach((start, wi) => {
    const mean = detrendedMean(channels, start, nWin);
    const freq = estimateFreq(mean, sfreq, lineHz, tolerance);
    const cols = basis(nWin, sfreq, freq);
    const inv = invert(gram(cols));
    for (let c = 0; c < nCh; c++) {
      const src = channels[c];
      const seg = new Float32Array(nWin);
      for (let i = 0; i < nWin; i++) seg[i] = src[start + i];
      const coef = coefFrom(inv, project(cols, seg));
      coef[0] = 0; // the offset is fitted but never subtracted
      const out = clean[c];
      for (let i = 0; i < nWin; i++) {
        let fit = 0;
        for (let a = 0; a < cols.length; a++) fit += coef[a] * cols[a][i];
        out[start + i] += (seg[i] - fit) * taper[i];
      }
    }
    if (options.onProgress && wi % reportEvery === 0) {
      options.onProgress(wi / starts.length);
    }
  });

  normalize(clean, weights, nCh, nTimes);
  if (options.onProgress) options.onProgress(1);
  return clean;
}

// Same algorithm, but the per-channel fit of a batch of windows runs in one
// GPU dispatch. `runBatch` comes from gpu.js and returns the cleaned samples
// of the whole batch, laid out as (window, channel, sample).
export async function notchRegressionGPU(channels, sfreq, lineHz, runner, options = {}) {
  const windowLength = options.windowLength ?? 5.0;
  const overlap = options.overlap ?? 0.5;
  const tolerance = options.tolerance ?? 0.1;
  const nCh = channels.length;
  const nTimes = channels[0].length;
  const { nWin, starts, taper, weights } = planWindows(nTimes, sfreq, windowLength, overlap);
  const k = 1 + 2 * HARMONICS.length;
  const batchSize = Math.max(1, options.batchSize ?? 64);
  const deltas = scanDeltas(tolerance);

  const clean = channels.map(() => new Float32Array(nTimes));
  const stage = options.onStage || (() => {});
  let tick = performance.now();
  const mark = (name) => {
    const now = performance.now();
    stage(name, now - tick);
    tick = now;
  };

  for (let first = 0; first < starts.length; first += batchSize) {
    const batch = starts.slice(first, first + batchSize);
    const nB = batch.length;

    tick = performance.now();
    const tapered = new Float32Array(nB * nWin);
    batch.forEach((start, w) => {
      tapered.set(taperMean(detrendedMean(channels, start, nWin)), w * nWin);
    });
    mark("gpu: means and taper");

    let freqs;
    if (runner.estimateBatch) {
      // Hierarchical scan on the GPU: three parallel passes instead of the
      // serial Newton refinement, so no per-window host loop is involved.
      const coarse = scanDeltas(tolerance);
      const step1 = (2 * tolerance) / (coarse.length - 1);
      const fine = scanDeltas(step1, 11);
      const step2 = (2 * step1) / (fine.length - 1);
      const finer = scanDeltas(step2, 11);

      const best = async (deltas, nominal, offset) => {
        const powers = await runner.estimateBatch({
          tapered, nWin, nBatch: nB, deltas, nominal, sfreq, harmonics: HARMONICS,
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
      mark("gpu: scan, 41 deltas");
      const f2 = await best(fine, f1);
      mark("gpu: scan, 11 deltas");
      freqs = await best(finer, f2);
      mark("gpu: scan, 11 deltas (fine)");
    } else {
      // no GPU scan available: full CPU estimator per window
      freqs = batch.map((start) => estimateFreq(detrendedMean(channels, start, nWin), sfreq, lineHz, tolerance));
    }

    tick = performance.now();
    const basisPack = new Float32Array(nB * k * nWin);
    const gramPack = new Float32Array(nB * k * k);
    const dataPack = new Float32Array(nB * nCh * nWin);

    batch.forEach((start, w) => {
      const cols = basis(nWin, sfreq, freqs[w]);
      const inv = invert(gram(cols));
      const bb = w * k * nWin;
      cols.forEach((col, a) => basisPack.set(col, bb + a * nWin));
      const gb = w * k * k;
      inv.forEach((row, a) => gramPack.set(row, gb + a * k));
      for (let c = 0; c < nCh; c++) {
        const off = (w * nCh + c) * nWin;
        const src = channels[c];
        for (let i = 0; i < nWin; i++) dataPack[off + i] = src[start + i];
      }
    });

    mark("gpu: basis, pack");
    const res = await runner.runBatch({
      basis: basisPack, gramInv: gramPack, data: dataPack, taper, nWin, nCh, nBatch: nB,
    });
    mark("gpu: project and read back");

    batch.forEach((start, w) => {
      for (let c = 0; c < nCh; c++) {
        const off = (w * nCh + c) * nWin;
        const out = clean[c];
        for (let i = 0; i < nWin; i++) out[start + i] += res[off + i];
      }
    });

    mark("gpu: overlap-add");

    if (options.onProgress) options.onProgress(Math.min(1, (first + nB) / starts.length));
    if (options.yield) await options.yield();
  }

  tick = performance.now();
  normalize(clean, weights, nCh, nTimes);
  mark("normalise");
  return clean;
}
