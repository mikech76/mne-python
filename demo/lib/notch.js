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

export function estimateFreq(meanIn, sfreq, nominal, tolerance = 0.1) {
  const n = meanIn.length;
  // the reference (and mnextend) taper the mean before estimating the frequency
  const mean = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    mean[i] = meanIn[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n));
  }
  const steps = 41;
  let bestDelta = 0;
  let bestPower = -1;
  for (let s = 0; s < steps; s++) {
    const delta = -tolerance + (2 * tolerance * s) / (steps - 1);
    let power = 0;
    for (const k of HARMONICS) {
      const w = (2 * Math.PI * (nominal + delta) * k) / sfreq;
      let re = 0;
      let im = 0;
      for (let i = 0; i < n; i++) {
        const a = w * i;
        re += mean[i] * Math.cos(a);
        im -= mean[i] * Math.sin(a);
      }
      power += re * re + im * im;
    }
    if (power > bestPower) {
      bestPower = power;
      bestDelta = delta;
    }
  }
  let freq = nominal + bestDelta;
  for (let iter = 0; iter < 3; iter++) {
    const cols = basis(n, sfreq, freq);
    const inv = invert(gram(cols));
    const coef = coefFrom(inv, project(cols, mean));
    let num = 0;
    let den = 0;
    for (let i = 0; i < n; i++) {
      let g = 0;
      let j = 1;
      for (const k of HARMONICS) {
        const a = ((2 * Math.PI * k * freq) / sfreq) * i;
        g += ((k * 2 * Math.PI * i) / sfreq) * (-coef[j] * Math.sin(a) + coef[j + 1] * Math.cos(a));
        j += 2;
      }
      let fit = 0;
      for (let a = 0; a < cols.length; a++) fit += coef[a] * cols[a][i];
      num += (mean[i] - fit) * g;
      den += g * g;
    }
    if (den <= 0) break;
    const step = Math.max(-0.25 * tolerance, Math.min(0.25 * tolerance, num / den));
    freq += step;
    if (Math.abs(step) < 1e-7) break;
  }
  return freq;
}

export function notchRegression(channels, sfreq, lineHz, options = {}) {
  const windowLength = options.windowLength ?? 5.0;
  const overlap = options.overlap ?? 0.5;
  const tolerance = options.tolerance ?? 0.1;
  const nCh = channels.length;
  const nTimes = channels[0].length;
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

  const clean = channels.map(() => new Float32Array(nTimes));
  for (const start of starts) {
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
  }
  for (let c = 0; c < nCh; c++) {
    const out = clean[c];
    for (let i = 0; i < nTimes; i++) out[i] /= weights[i] || 1;
  }
  return clean;
}

// Same algorithm, but the per-channel fit of each window runs on the GPU.
// `runWindow` comes from gpu.js and returns a Float32Array of cleaned samples.
export async function notchRegressionGPU(channels, sfreq, lineHz, runWindow, options = {}) {
  const windowLength = options.windowLength ?? 5.0;
  const overlap = options.overlap ?? 0.5;
  const tolerance = options.tolerance ?? 0.1;
  const nCh = channels.length;
  const nTimes = channels[0].length;
  const nWin = Math.max(2, Math.min(Math.round(windowLength * sfreq), nTimes));
  const hop = Math.max(1, Math.round(nWin * (1 - overlap)));
  const starts = [];
  for (let s = 0; s + nWin <= nTimes; s += hop) starts.push(s);
  if (starts.length && starts[starts.length - 1] !== nTimes - nWin && nTimes > nWin) starts.push(nTimes - nWin);

  const taper = new Float32Array(nWin);
  for (let i = 0; i < nWin; i++) taper[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / nWin);
  const weights = new Float32Array(nTimes);
  for (const s of starts) for (let i = 0; i < nWin; i++) weights[s + i] += taper[i];

  const clean = channels.map(() => new Float32Array(nTimes));
  for (const start of starts) {
    const mean = detrendedMean(channels, start, nWin);
    const freq = estimateFreq(mean, sfreq, lineHz, tolerance);
    const cols = basis(nWin, sfreq, freq);
    const inv = invert(gram(cols));
    const flatBasis = new Float32Array(cols.length * nWin);
    cols.forEach((c, a) => flatBasis.set(c, a * nWin));
    const flatGram = new Float32Array(cols.length * cols.length);
    inv.forEach((row, a) => flatGram.set(row, a * cols.length));
    const data = new Float32Array(nCh * nWin);
    for (let c = 0; c < nCh; c++) for (let i = 0; i < nWin; i++) data[c * nWin + i] = channels[c][start + i];
    const res = await runWindow({
      basis: flatBasis, gramInv: flatGram, data, taper, nWin, nCh,
    });
    for (let c = 0; c < nCh; c++) for (let i = 0; i < nWin; i++) clean[c][start + i] += res[c * nWin + i];
  }
  for (let c = 0; c < nCh; c++) for (let i = 0; i < nTimes; i++) clean[c][i] /= weights[i] || 1;
  return clean;
}
