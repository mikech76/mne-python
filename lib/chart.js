// Interactive line chart: wheel to zoom, drag to pan, double click to reset.
// Series are given as {y, start, step, color, width} so a 150k-sample signal
// does not need an x array.

function cssColor(name, fallback) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

// Magnitude spectrum in dB over the first 2^k samples.
export function spectrumDb(signal, maxN = 1 << 17) {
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
  const mag = new Float32Array(n / 2);
  for (let k = 0; k < n / 2; k++) {
    mag[k] = 10 * Math.log10(re[k] * re[k] + im[k] * im[k] + 1e-30);
  }
  return { mag, n };
}

export function createChart(canvas, { xUnit = "", yUnit = "", yDigits = null, yScale = 1 } = {}) {
  const ctx = canvas.getContext("2d");
  let series = [];
  let xmin = 0;
  let xmax = 1;
  let homeMin = 0;
  let homeMax = 1;
  let w = 0;
  let h = 0;
  let drag = null;

  function resize() {
    const dpr = window.devicePixelRatio || 1;
    const cw = canvas.clientWidth;
    const ch = canvas.clientHeight;
    // a hidden card reports 0: do not size the bitmap to 10 px and then let
    // CSS stretch it into a blur
    if (cw < 20 || ch < 20) return false;
    w = cw;
    h = ch;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return true;
  }

  // the card becomes visible after the run, so re-measure when it gets a size
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => {
      if (resize()) render();
    }).observe(canvas);
  }

  const indexAt = (s, x) => Math.round((x - s.start) / s.step);

  function yBounds() {
    let lo = Infinity;
    let hi = -Infinity;
    for (const s of series) {
      const i0 = Math.max(0, indexAt(s, xmin));
      const i1 = Math.min(s.y.length - 1, indexAt(s, xmax));
      const stride = Math.max(1, Math.floor((i1 - i0) / 5000));
      for (let i = i0; i <= i1; i += stride) {
        const v = s.y[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
    if (hi === lo) return [lo - 1, hi + 1];
    const pad = (hi - lo) * 0.08;
    return [lo - pad, hi + pad];
  }

  function fmtTick(v) {
    v *= yScale;
    if (v === 0) return "0";
    const a = Math.abs(v);
    if (a < 0.01 || a >= 10000) return v.toExponential(1);
    if (yDigits !== null) return v.toFixed(yDigits);
    if (a < 1) return v.toFixed(3);
    if (a < 100) return v.toFixed(2);
    return v.toFixed(0);
  }

  // narrow screens lose too much to the axis gutter
  const padLeft = () => (w < 480 ? 30 : 44);
  const padRight = () => (w < 480 ? 6 : 10);

  function drawSeries(s, X, Y, i0, i1) {
    const left = padLeft();
    const right = w - padRight();
    const cols = Math.max(2, Math.floor(right - left));
    const span = xmax - xmin;
    ctx.strokeStyle = s.color;
    ctx.lineWidth = s.width || 1;
    ctx.globalAlpha = s.alpha ?? 1;
    ctx.beginPath();
    let started = false;
    for (let c = 0; c < cols; c++) {
      const xa = xmin + (span * c) / cols;
      const xb = xmin + (span * (c + 1)) / cols;
      let a = indexAt(s, xa);
      let b = indexAt(s, xb);
      if (b < i0 || a > i1) continue;
      a = Math.max(i0, a);
      b = Math.min(i1, Math.max(a + 1, b));
      let lo = Infinity;
      let hi = -Infinity;
      for (let i = a; i < b; i++) {
        const v = s.y[i];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (lo === Infinity) continue;
      const px = X(xa);
      if (!started) {
        ctx.moveTo(px, Y(hi));
        started = true;
      }
      ctx.lineTo(px, Y(hi));
      if (hi !== lo) ctx.lineTo(px, Y(lo));
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }

  function render() {
    if (!resize() && !w) return;
    ctx.clearRect(0, 0, w, h);
    const [ylo, yhi] = yBounds();
    const left = padLeft();
    const right = w - padRight();
    const X = (x) => left + ((right - left) * (x - xmin)) / (xmax - xmin || 1);
    const Y = (y) => h - 22 - ((h - 34) * (y - ylo)) / (yhi - ylo || 1);

    // frame and ticks
    ctx.strokeStyle = cssColor("--line", "#d9dee6");
    ctx.lineWidth = 1;
    ctx.strokeRect(left, 8, right - left, h - 30);

    ctx.fillStyle = cssColor("--muted", "#666");
    ctx.font = "11px system-ui";
    if (yUnit) {
      ctx.textAlign = "left";
      ctx.fillText(yUnit, left + 2, 18);
    }
    ctx.textAlign = "right";
    for (let i = 0; i <= 4; i++) {
      const y = ylo + ((yhi - ylo) * i) / 4;
      const py = Y(y);
      ctx.fillText(fmtTick(y), left - 4, py + 3);
      ctx.strokeStyle = cssColor("--line", "#eee");
      ctx.beginPath();
      ctx.moveTo(left, py);
      ctx.lineTo(right, py);
      ctx.stroke();
    }
    ctx.textAlign = "center";
    for (let i = 0; i <= 4; i++) {
      const x = xmin + ((xmax - xmin) * i) / 4;
      const label = `${x.toFixed(Math.abs(xmax - xmin) < 10 ? 2 : 0)}${xUnit}`;
      const px = Math.min(right - 12, Math.max(left + 2, X(x)));
      ctx.fillText(label, px, h - 6);
    }

    for (const s of series) {
      const i0 = Math.max(0, indexAt(s, xmin));
      const i1 = Math.min(s.y.length - 1, indexAt(s, xmax));
      if (i1 > i0) drawSeries(s, X, Y, i0, i1);
    }
  }

  function clampRange(a, b) {
    const span = Math.max((homeMax - homeMin) / 500, b - a);
    let lo = a;
    let hi = a + span;
    if (lo < homeMin) { lo = homeMin; hi = homeMin + span; }
    if (hi > homeMax) { hi = homeMax; lo = homeMax - span; }
    xmin = lo;
    xmax = hi;
  }

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const frac = (event.clientX - rect.left - padLeft()) / Math.max(1, rect.width - padLeft() - padRight());
    const at = xmin + frac * (xmax - xmin);
    const factor = event.deltaY > 0 ? 1.25 : 0.8;
    const span = (xmax - xmin) * factor;
    clampRange(at - frac * span, at - frac * span + span);
    render();
  }, { passive: false });

  // touch: one finger pans, two fingers pinch to zoom. touch-action: none in
  // the stylesheet keeps the page from zooming instead.
  const pointers = new Map();
  let pinch = null;

  canvas.addEventListener("pointerdown", (event) => {
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      /* synthetic events have no capture */
    }
    if (pointers.size === 1) {
      drag = { x: event.clientX, min: xmin, max: xmax };
    } else if (pointers.size === 2) {
      drag = null;
      const [a, b] = [...pointers.values()];
      pinch = { dist: Math.abs(a.x - b.x), min: xmin, max: xmax, mid: (a.x + b.x) / 2 };
    }
  });

  canvas.addEventListener("pointermove", (event) => {
    if (pointers.has(event.pointerId)) {
      pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    }
    if (pinch && pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const dist = Math.max(10, Math.abs(a.x - b.x));
      const rect = canvas.getBoundingClientRect();
      const frac = Math.max(0, Math.min(1, (pinch.mid - rect.left - padLeft()) / Math.max(1, rect.width - padLeft() - padRight())));
      const at = pinch.min + frac * (pinch.max - pinch.min);
      const span = ((pinch.max - pinch.min) * pinch.dist) / dist;
      clampRange(at - frac * span, at - frac * span + span);
      render();
      return;
    }
    if (!drag) return;
    const rect = canvas.getBoundingClientRect();
    const shift = ((event.clientX - drag.x) / Math.max(1, rect.width - padLeft() - padRight())) * (drag.max - drag.min);
    clampRange(drag.min - shift, drag.max - shift);
    render();
  });

  const release = (event) => {
    pointers.delete(event.pointerId);
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 0) drag = null;
  };
  canvas.addEventListener("pointerup", release);
  canvas.addEventListener("pointercancel", release);
  canvas.addEventListener("dblclick", () => {
    xmin = homeMin;
    xmax = homeMax;
    render();
  });

  return {
    setSeries(next, domain) {
      series = next;
      if (domain) {
        [homeMin, homeMax] = domain;
        [xmin, xmax] = domain;
      }
      resize();
      render();
    },
    reset() {
      xmin = homeMin;
      xmax = homeMax;
      render();
    },
    render,
  };
}
