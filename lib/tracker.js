// Port of the frequency tracker from mnextend (`_FrequencyTracker`): the line
// frequency is estimated in every window by demodulating the data at the
// nominal harmonics, summing over short blocks, and maximising the resulting
// trigonometric polynomial in the frequency deviation.

// scipy.fft.next_fast_len allows the primes 2, 3, 5, 7 and 11
export function nextFastLen(n) {
  const primes = [2, 3, 5, 7, 11];
  let best = Infinity;
  const walk = (value, i) => {
    if (value >= n && value < best) best = value;
    if (i >= primes.length || value * primes[i] >= best || value * primes[i] > 1e9) return;
    let v = value;
    for (;;) {
      walk(v, i + 1);
      if (v * primes[i] > 1e9) break;
      v *= primes[i];
    }
  };
  walk(1, 0);
  return best === Infinity ? n : best;
}

function hann(n) {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i + 1)) / (n + 1));
  return w;
}

// In-place radix-2 FFT of a complex array (re, im), length must be a power of two.
function fft2(re, im, inverse = false) {
  const n = re.length;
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
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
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
}

// Trig tables for the non power-of-two transform: computing sin/cos inside the
// double loop dominated the runtime.
function makeTables(n) {
  const cos = new Float64Array(n * n);
  const sin = new Float64Array(n * n);
  for (let k = 0; k < n; k++) {
    for (let t = 0; t < n; t++) {
      const ang = (2 * Math.PI * k * t) / n;
      cos[k * n + t] = Math.cos(ang);
      sin[k * n + t] = Math.sin(ang);
    }
  }
  return { cos, sin };
}

function dftWithTables(re, im, tables, inverse) {
  const n = re.length;
  const outRe = new Float64Array(n);
  const outIm = new Float64Array(n);
  const sign = inverse ? -1 : 1;
  for (let k = 0; k < n; k++) {
    let sr = 0;
    let si = 0;
    const base = k * n;
    for (let t = 0; t < n; t++) {
      const c = tables.cos[base + t];
      const s = sign * tables.sin[base + t];
      sr += re[t] * c - im[t] * s;
      si += re[t] * s + im[t] * c;
    }
    outRe[k] = sr;
    outIm[k] = si;
  }
  re.set(outRe);
  im.set(outIm);
}

export function createTracker({ sfreq, windowSamples, lineHz, harmonics, tolerance }) {
  const nFreq = harmonics;
  const frequencies = Array.from({ length: nFreq }, (_, i) => (i + 1) * lineHz);
  const maxMult = harmonics;

  let block = Math.floor(sfreq / (8 * maxMult * tolerance));
  block = Math.max(1, Math.min(block, Math.floor(windowSamples / 64)));
  const nBlocks = Math.floor(windowSamples / block);
  const used = nBlocks * block;
  const nFft = nextFastLen(2 * nBlocks - 1);

  // demodulator: [cos(2π f t), sin(2π f t)] for t in a block, f in frequencies
  const demod = new Float64Array(block * 2 * nFreq);
  for (let f = 0; f < nFreq; f++) {
    const w = (2 * Math.PI * frequencies[f]) / sfreq;
    for (let t = 0; t < block; t++) {
      demod[f * block + t] = Math.cos(w * t);
      demod[(nFreq + f) * block + t] = Math.sin(w * t);
    }
  }

  // block phases: taper * exp(-2πi * block_time * f)
  const taper = hann(nBlocks);
  const phaseRe = new Float64Array(nBlocks * nFreq);
  const phaseIm = new Float64Array(nBlocks * nFreq);
  for (let f = 0; f < nFreq; f++) {
    for (let b = 0; b < nBlocks; b++) {
      const ang = (-2 * Math.PI * ((b * block) / sfreq) * frequencies[f]);
      phaseRe[b * nFreq + f] = taper[b] * Math.cos(ang);
      phaseIm[b * nFreq + f] = taper[b] * Math.sin(ang);
    }
  }

  const nGrid = 4 * nBlocks * maxMult;
  const scale = (2 * Math.PI * block) / sfreq;
  const tables = makeTables(nFft);
  const fftAny = (re, im, inverse) => {
    if ((nFft & (nFft - 1)) === 0) fft2(re, im, inverse);
    else dftWithTables(re, im, tables, inverse);
  };

  // autocorrelation coefficients, one per (lag, harmonic)
  const coeffRe = [];
  const coeffIm = [];
  for (let lag = 1; lag < nBlocks; lag++) {
    coeffRe.push(new Float64Array(nFreq));
    coeffIm.push(new Float64Array(nFreq));
  }

  let zeroLag = 0;

  // scratch buffers, reused for every window
  const powerRe = new Float64Array(nFft * nFreq);
  const powerIm = new Float64Array(nFft * nFreq);
  const sumRe = new Float64Array(nBlocks * nFreq);
  const sumIm = new Float64Array(nBlocks * nFreq);
  const fftRe = new Float64Array(nFft);
  const fftIm = new Float64Array(nFft);
  const polyRe = new Float64Array(nGrid);
  const polyIm = new Float64Array(nGrid);

  function estimate(channels, start) {
    zeroLag = 0;
    powerRe.fill(0);
    powerIm.fill(0);

    for (const channel of channels) {
      // demean the window, then demodulate each block
      let mu = 0;
      for (let i = 0; i < used; i++) mu += channel[start + i];
      mu /= used;
      sumRe.fill(0);
      sumIm.fill(0);
      for (let b = 0; b < nBlocks; b++) {
        const base = start + b * block;
        for (let f = 0; f < nFreq; f++) {
          let cr = 0;
          let ci = 0;
          for (let t = 0; t < block; t++) {
            const v = channel[base + t] - mu;
            cr += v * demod[f * block + t];
            ci += v * demod[(nFreq + f) * block + t];
          }
          // (cr - i ci) * phase
          const pr = phaseRe[b * nFreq + f];
          const pi = phaseIm[b * nFreq + f];
          sumRe[b * nFreq + f] = cr * pr + ci * pi;
          sumIm[b * nFreq + f] = ci * pr - cr * pi;
        }
      }
      for (let f = 0; f < nFreq; f++) {
        for (let b = 0; b < nBlocks; b++) {
          fftRe[b] = sumRe[b * nFreq + f];
          fftIm[b] = sumIm[b * nFreq + f];
        }
        for (let b = nBlocks; b < nFft; b++) {
          fftRe[b] = 0;
          fftIm[b] = 0;
        }
        fftAny(fftRe, fftIm, false);
        for (let k = 0; k < nFft; k++) {
          powerRe[k * nFreq + f] += fftRe[k] * fftRe[k] + fftIm[k] * fftIm[k];
        }
      }
    }

    // autocorrelation: inverse transform over the block axis
    for (let f = 0; f < nFreq; f++) {
      for (let k = 0; k < nFft; k++) {
        fftRe[k] = powerRe[k * nFreq + f];
        fftIm[k] = powerIm[k * nFreq + f];
      }
      fftAny(fftRe, fftIm, true);
      for (let lag = 1; lag < nBlocks; lag++) {
        coeffRe[lag - 1][f] = fftRe[lag] / nFft;
        // the inverse transform here runs with the opposite sign convention
        // to numpy's ifft, so the coefficients are conjugated
        coeffIm[lag - 1][f] = -fftIm[lag] / nFft;
      }
      if (f === 0) zeroLag = 0;
      zeroLag += fftRe[0] / nFft;
    }

    if (!Number.isFinite(zeroLag) || zeroLag <= 0) return frequencies.slice();

    // polynomial over the deviation grid, evaluated with one DFT
    polyRe.fill(0);
    polyIm.fill(0);
    for (let lag = 1; lag < nBlocks; lag++) {
      for (let f = 0; f < nFreq; f++) {
        const idx = ((f + 1) * lag) % nGrid;
        polyRe[idx] += coeffRe[lag - 1][f];
        polyIm[idx] += coeffIm[lag - 1][f];
      }
    }
    fftAny(polyRe, polyIm, false);
    const step = (2 * Math.PI) / (nGrid * scale);
    const nSide = Math.floor(tolerance / step);
    let bestIndex = 0;
    let bestVal = -Infinity;
    for (let i = -nSide; i <= nSide; i++) {
      const idx = ((i % nGrid) + nGrid) % nGrid;
      const v = 2 * polyRe[idx] + zeroLag;
      if (v > bestVal) {
        bestVal = v;
        bestIndex = i;
      }
    }
    const bestDelta = bestIndex * step;

    const powerAt = (delta) => {
      let re = zeroLag;
      for (let lag = 1; lag < nBlocks; lag++) {
        for (let f = 0; f < nFreq; f++) {
          const ang = -scale * delta * (f + 1) * lag;
          const c = Math.cos(ang);
          const s = Math.sin(ang);
          re += 2 * (coeffRe[lag - 1][f] * c - coeffIm[lag - 1][f] * s);
        }
      }
      return re;
    };

    // bounded golden-section search around the grid pick
    let lo = Math.max(-tolerance, bestDelta - step);
    let hi = Math.min(tolerance, bestDelta + step);
    const phi = (Math.sqrt(5) - 1) / 2;
    let c = hi - phi * (hi - lo);
    let d = lo + phi * (hi - lo);
    let fc = powerAt(c);
    let fd = powerAt(d);
    for (let iter = 0; iter < 60 && hi - lo > 1e-4 * step; iter++) {
      if (fc > fd) {
        hi = d;
        d = c;
        fd = fc;
        c = hi - phi * (hi - lo);
        fc = powerAt(c);
      } else {
        lo = c;
        c = d;
        fc = fd;
        d = lo + phi * (hi - lo);
        fd = powerAt(d);
      }
    }
    const delta = (lo + hi) / 2;
    return frequencies.map((f) => f + (f / lineHz) * delta);
  }

  function debugWindow(channels, start) {
    estimate(channels, start);
    return { zeroLag, coeffRe: coeffRe.slice(0, 2), coeffIm: coeffIm.slice(0, 2) };
  }

  return { estimate, block, nBlocks, nFft, nGrid, debugWindow };
}
