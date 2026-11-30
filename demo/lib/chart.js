// Two small canvas plots, no dependencies.

export function drawSpectrum(canvas, before, after, sfreq, lineHz) {
  const { ctx, w, h } = setup(canvas);
  ctx.clearRect(0, 0, w, h);
  const n = before.length;
  const spec = (arr) => {
    const out = new Float64Array(n / 2);
    for (let k = 0; k < n / 2; k++) {
      let re = 0;
      let im = 0;
      const w0 = (-2 * Math.PI * k) / n;
      for (let i = 0; i < n; i++) {
        const a = w0 * i;
        re += arr[i] * Math.cos(a);
        im += arr[i] * Math.sin(a);
      }
      out[k] = 10 * Math.log10(re * re + im * im + 1e-30);
    }
    return out;
  };
  const a = spec(before);
  const b = spec(after);
  const fMax = Math.min(sfreq / 2, lineHz * 2.2);
  const kMax = Math.floor((fMax / sfreq) * n);
  let lo = Infinity;
  let hi = -Infinity;
  for (let k = 1; k < kMax; k++) {
    lo = Math.min(lo, a[k], b[k]);
    hi = Math.max(hi, a[k], b[k]);
  }
  const x = (k) => 40 + ((w - 50) * k) / kMax;
  const y = (v) => h - 25 - ((h - 45) * (v - lo)) / (hi - lo || 1);
  for (const [arr, color] of [[a, "#8a94a6"], [b, "#2f7d4f"]]) {
    ctx.beginPath();
    ctx.strokeStyle = color;
    ctx.lineWidth = arr === b ? 2 : 1;
    for (let k = 1; k < kMax; k++) {
      const px = x(k);
      const py = y(arr[k]);
      k === 1 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
    }
    ctx.stroke();
  }
  ctx.fillStyle = "#666";
  ctx.font = "12px system-ui";
  const lx = x(Math.round((lineHz / sfreq) * n));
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
  for (const [arr, color, width] of [[before, "#8a94a6", 1], [after, "#2f7d4f", 1.5]]) {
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
