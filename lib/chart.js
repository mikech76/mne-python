// Two small canvas plots, no dependencies.

// Iterative radix-2 FFT over the first 2^k samples, magnitude in dB.
// The naive DFT this replaced was O(n^2): on a ten-minute, 32-channel file it
// locked the page for hours, which looked like the filter hanging.
function spectrumDb(signal, maxN = 1 << 17) {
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
    const half = len >> 1;
    for (let i = 0; i < n; i += len) {
      let cr = 1;
      let ci = 0;
      for (let j = 0; j < half; j++) {
        const ar = re[i + j];
        const ai = im[i + j];
        const br = re[i + j + half] * cr - im[i + j + half] * ci;
        const bi = re[i + j + half] * ci + im[i + j + half] * cr;
        re[i + j] = ar + br;
        im[i + j] = ai + bi;
        re[i + j + half] = ar - br;
        im[i + j + half] = ai - bi;
        const ncr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = ncr;
      }
    }
  }
  const out = new Float64Array(n / 2);
  for (let k = 0; k < n / 2; k++) {
    out[k] = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-30);
  }
  return { mag: out, n };
}

function cssColor(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

export function drawSpectrum(canvas, before, after, sfreq, lineHz) {
  const { ctx, w, h } = setup(canvas);
  ctx.clearRect(0, 0, w, h);

  const a = spectrumDb(before);
  const b = spectrumDb(after);
  const nfft = a.n;
  const fMax = Math.min(sfreq / 2, lineHz * 2.2);
  const kMax = Math.floor((fMax / sfreq) * nfft);

  // one point per pixel column, keeping the peak of each bucket
  const cols = Math.max(2, Math.floor(w - 50));
  const step = Math.max(1, Math.floor(kMax / cols));
  const na = [];
  const nb = [];
  for (let k = 1; k < kMax; k += step) {
    let pa = -Infinity;
    let pb = -Infinity;
    for (let j = k; j < Math.min(k + step, kMax); j++) {
      pa = Math.max(pa, a.mag[j]);
      pb = Math.max(pb, b.mag[j]);
    }
    na.push(pa);
    nb.push(pb);
  }

  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < na.length; i++) {
    lo = Math.min(lo, na[i], nb[i]);
    hi = Math.max(hi, na[i], nb[i]);
  }
  const x = (i) => 40 + ((w - 50) * i) / Math.max(1, na.length - 1);
  const y = (v) => h - 25 - ((h - 45) * (v - lo)) / (hi - lo || 1);

  const cBefore = cssColor("--chart-before", "#8a94a6");
  const cAfter = cssColor("--chart-after", "#2f7d4f");
  for (const [arr, color, width] of [[na, cBefore, 1], [nb, cAfter, 2]]) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    for (let i = 0; i < arr.length; i++) {
      i === 0 ? ctx.moveTo(x(i), y(arr[i])) : ctx.lineTo(x(i), y(arr[i]));
    }
    ctx.stroke();
  }

  ctx.fillStyle = cssColor("--muted", "#666");
  ctx.font = "12px system-ui";
  const lx = 40 + ((w - 50) * Math.round((lineHz / sfreq) * nfft)) / kMax;
  ctx.fillRect(lx, 10, 1, h - 35);
  ctx.fillText(`${lineHz} Hz`, lx + 4, 18);
  ctx.fillText("0", 20, h - 10);
  ctx.fillText(`${fMax.toFixed(0)} Hz`, w - 55, h - 10);
}

export function drawSignal(canvas, before, after) {
  const { ctx, w, h } = setup(canvas);
  ctx.clearRect(0, 0, w, h);
  const n = Math.min(before.length, after.length);
  let lo = Infinity;
  let hi = -Infinity;
  for (let i = 0; i < n; i++) {
    lo = Math.min(lo, before[i], after[i]);
    hi = Math.max(hi, before[i], after[i]);
  }
  const y = (v) => h / 2 - ((h - 20) * (v - lo)) / (hi - lo || 1) + 10;
  const cBefore = cssColor("--chart-before", "#8a94a6");
  const cAfter = cssColor("--chart-after", "#2f7d4f");
  for (const [arr, color, width] of [[before, cBefore, 1], [after, cAfter, 1.5]]) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    for (let i = 0; i < n; i++) {
      const px = 10 + ((w - 20) * i) / (n - 1);
      i === 0 ? ctx.moveTo(px, y(arr[i])) : ctx.lineTo(px, y(arr[i]));
    }
    ctx.stroke();
  }
}

function setup(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}
