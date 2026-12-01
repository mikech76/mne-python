// URL hash parameters, shared by every demo built on this shell.
//
//   #file=<url>&line=50&window=5&overlap=0.5&tolerance=0.1&harmonics=2
//   &mode=f64|f32|gpu&autostart=1&lang=ru&theme=dark
//
// The hash is used on purpose: it never reaches the server, so a shared link
// does not leak the recording URL into access logs.

export function parseHash(hash = location.hash) {
  const raw = String(hash || "").replace(/^#/, "");
  const params = new URLSearchParams(raw);
  const out = {};
  for (const [key, value] of params) out[key.toLowerCase()] = value;
  return out;
}

function positive(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export function demoConfig(params) {
  const config = {
    file: null,
    autostart: params.autostart === "1" || params.autostart === "true",
    mode: null,
    lang: null,
    theme: null,
    options: {},
  };

  if (params.file) {
    try {
      const url = new URL(params.file, location.href);
      // only real network locations; no javascript: or data: URLs from a link
      if (["http:", "https:"].includes(url.protocol)) config.file = url.href;
    } catch {
      config.file = null;
    }
  }

  if (params.line) config.options.line = positive(params.line, null);
  if (params.window) config.options.windowLength = positive(params.window, null);
  if (params.overlap !== undefined) {
    const value = Number(params.overlap);
    if (Number.isFinite(value) && value >= 0 && value < 1) config.options.overlap = value;
  }
  if (params.tolerance !== undefined) {
    const value = Number(params.tolerance);
    if (Number.isFinite(value) && value >= 0) config.options.tolerance = value;
  }
  if (params.harmonics) {
    const value = Math.round(Number(params.harmonics));
    if (Number.isFinite(value) && value >= 1) config.options.harmonics = value;
  }
  if (["f64", "f32", "gpu"].includes(params.mode)) config.mode = params.mode;
  if (["ru", "en"].includes(params.lang)) config.lang = params.lang;
  if (["dark", "light"].includes(params.theme)) config.theme = params.theme;

  return config;
}

export function buildHash(config) {
  const params = new URLSearchParams();
  if (config.file) params.set("file", config.file);
  if (config.options?.line) params.set("line", String(config.options.line));
  if (config.options?.windowLength) params.set("window", String(config.options.windowLength));
  if (config.options?.overlap !== undefined) params.set("overlap", String(config.options.overlap));
  if (config.options?.tolerance !== undefined) params.set("tolerance", String(config.options.tolerance));
  if (config.options?.harmonics) params.set("harmonics", String(config.options.harmonics));
  if (config.mode) params.set("mode", config.mode);
  if (config.autostart) params.set("autostart", "1");
  return `#${params.toString()}`;
}
