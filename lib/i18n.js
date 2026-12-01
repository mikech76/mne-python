export const strings = {
  ru: {
    pageTitle: "Удаление сетевой наводки из ЭЭГ — демо NumFast",
    title: "Удаление сетевой наводки из ЭЭГ в браузере",
    sub: "Запись ЭЭГ ловит наводку от электросети на 50 или 60 Гц и её гармоники. Обычный режекторный фильтр убирает её вместе с частью соседней активности мозга; здесь используется регрессионный подход: в каждом окне 5 с оценивается частота линии, она и гармоники вычитаются, остальное остаётся. Считается в браузере, файл никуда не уходит.",
    unofficial: "Неофициальное демо регрессионного метода из",
    and: "и",
    discussion: "Обсуждение:",
    deviceLabel: "устройство",
    pathLabel: "путь",
    pathTitle: "выбранный путь вычислений и точность",
    legend: "оранжевая линия — до, зелёная — после",
    hint: "колесо — зум, перетаскивание — прокрутка, двойной клик — сброс",
    samplesAria: "примеры записей",
    load: "Загрузить",
    loadUrl: "Загрузить по ссылке",
    loading: "Загрузка",
    loaded: "Загружено",
    noFile: "Файл не выбран",
    run: "Обработать",
    download: "Скачать очищенный (float32)",
    spectrum: "Спектр (выбранный канал)",
    signal: "Сигнал, 2 секунды",
    before: "до",
    after: "после",
    channels: "каналов",
    seconds: "секунд записи",
    lineBefore: "наводка до",
    lineAfter: "наводка после",
    speed: "скорость",
    profile: "профилировщик",
    stage: "стадия",
    ms: "мс",
    share: "доля",
    total: "всего",
    note: "Всё считается локально: файл не покидает браузер.",
    footer: "Неофициальное демо. Тот же метод, что в mne#14392 и mnextend#22. Собрано на инструментах NumFast.",
    reading: "Читаю записи",
    choosingPath: "Выбираю путь",
    computing: "Считаю",
    done: "Готово за {s} с ({path})",
    error: "Ошибка",
    reasonForced: "принудительно",
    reasonNoGpu: "нет WebGPU",
    reasonShort: "короткая запись",
    reasonProbe: "замер: {cpu} мс на CPU против {gpu} мс на GPU",
    cpuThreads: "CPU {n} потоков",
    ram: "ОЗУ {n} ГБ",
    gpu: "GPU {name}",
    gpuNone: "GPU недоступен",
    atten: "мощность наводки {before} → {after} · {db} дБ · удалено {pct} %",
    attenWeak: " · наводки на {line} Гц почти нет, убирать нечего",
    catalogUnavailable: "каталог недоступен",
    modeExact: "CPU float64 — как в Python",
    modeFast: "CPU float32 — быстрее, меньше памяти",
    modeGpu: "GPU float32 — быстрее всего, WebGPU",
    modeLegend: "точность и устройство",
    modeLegend: "precision and device",
    modeHint: "float64 повторяет библиотеку mnextend; float32 экономит память и отличается на ~1e-7; GPU быстрее, но оценивает частоту по сетке, поэтому с библиотекой совпадает хуже",
    reasonExact: "float64, как в Python",
    reasonFast: "float32",
    reasonGpu: "WebGPU float32",
    looksNotEeg: " · результат громче входа: похоже, это не ЭЭГ с наводкой, а сигнал с паузами; на таких данных регрессия может добавлять артефакты",
    stageReadFile: "чтение файла",
    stageParseHeader: "разбор заголовка",
    stageDecode: "декодирование записей",
    stageCalibration: "калибровка",
    stageDeviceInit: "инициализация WebGPU",
    stageCpuFilter: "фильтр на CPU",
    stageCharts: "графики",
    stageNormalise: "нормировка",
    stageGpuMeans: "среднее и окно",
    stageGpuScan41: "скан частоты, 41 точка",
    stageGpuScan11: "скан частоты, 11 точек",
    stageGpuScanFine: "скан частоты, уточнение",
    stageGpuBasis: "базис и упаковка",
    stageGpuProject: "проекция и выгрузка",
    stageGpuOverlap: "перекрытие и сумма",
  },
  en: {
    pageTitle: "EEG line-noise removal — NumFast demo",
    title: "Line-noise removal for EEG, in the browser",
    sub: "EEG recordings pick up the mains frequency, 50 or 60 Hz, and its harmonics. A notch filter removes them but also takes part of the nearby brain activity; this demo uses the regression approach instead: in every 5 s window it estimates the line frequency, subtracts it and its harmonics, and keeps the rest. Runs in the browser, the file never leaves your computer.",
    unofficial: "Unofficial demo of the regression method from",
    and: "and",
    discussion: "Discussion:",
    deviceLabel: "device",
    pathLabel: "path",
    pathTitle: "chosen compute path and precision",
    legend: "orange line: before, green line: after",
    hint: "wheel to zoom, drag to pan, double click to reset",
    samplesAria: "sample recordings",
    load: "Load",
    loadUrl: "Load URL",
    loading: "Loading",
    loaded: "Loaded",
    noFile: "No file selected",
    run: "Run",
    download: "Download cleaned (float32)",
    spectrum: "Spectrum (selected channel)",
    signal: "Signal, 2 seconds",
    before: "before",
    after: "after",
    channels: "channels",
    seconds: "seconds of data",
    lineBefore: "line before",
    lineAfter: "line after",
    speed: "rate",
    profile: "profile",
    stage: "stage",
    ms: "ms",
    share: "share",
    total: "total",
    note: "Everything runs locally: the file never leaves the browser.",
    footer: "Unofficial demo. Same maths as mne#14392 and mnextend#22. Built with NumFast tooling.",
    reading: "Reading records",
    choosingPath: "Choosing a path",
    computing: "Computing",
    done: "Done in {s} s ({path})",
    error: "Error",
    reasonForced: "forced",
    reasonNoGpu: "no WebGPU",
    reasonShort: "short file",
    reasonProbe: "probe: {cpu} ms on CPU vs {gpu} ms on GPU",
    cpuThreads: "CPU {n} threads",
    ram: "{n} GB RAM",
    gpu: "GPU {name}",
    gpuNone: "GPU not available",
    atten: "line power {before} → {after} · {db} dB · {pct} % removed",
    attenWeak: " · little line noise found at {line} Hz, so there is not much to remove",
    catalogUnavailable: "catalog unavailable",
    modeExact: "CPU float64 — same as Python",
    modeFast: "CPU float32 — faster, less memory",
    modeGpu: "GPU float32 — fastest, WebGPU",
    modeHint: "float64 reproduces mnextend; float32 saves memory and differs by about 1e-7; the GPU path is faster but estimates the frequency on a grid, so it matches the library less closely",
    reasonExact: "float64, same as Python",
    reasonFast: "float32",
    reasonGpu: "WebGPU float32",
    looksNotEeg: " · the result is louder than the input: this does not look like EEG with mains noise, and on signals with silent stretches the regression can add artefacts",
    stageReadFile: "read file",
    stageParseHeader: "parse header",
    stageDecode: "decode records",
    stageCalibration: "calibration",
    stageDeviceInit: "WebGPU init",
    stageCpuFilter: "CPU filter",
    stageCharts: "charts",
    stageNormalise: "normalise",
    stageGpuMeans: "means and taper",
    stageGpuScan41: "frequency scan, 41 points",
    stageGpuScan11: "frequency scan, 11 points",
    stageGpuScanFine: "frequency scan, refinement",
    stageGpuBasis: "basis and packing",
    stageGpuProject: "projection and read back",
    stageGpuOverlap: "overlap-add",
  },
};

export function pickLang() {
  const saved = localStorage.getItem("lang");
  if (saved === "ru" || saved === "en") return saved;
  return (navigator.language || "en").startsWith("ru") ? "ru" : "en";
}

export function translate(lang, key, vars) {
  let text = strings[lang][key] ?? strings.en[key] ?? key;
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

export function apply(lang) {
  localStorage.setItem("lang", lang);
  document.documentElement.lang = lang;
  document.title = strings[lang].pageTitle;
  for (const node of document.querySelectorAll("[data-i18n]")) {
    const key = node.dataset.i18n;
    node.textContent = strings[lang][key] ?? key;
  }
  for (const node of document.querySelectorAll("[data-i18n-aria-label]")) {
    const key = node.dataset.i18nAriaLabel;
    node.setAttribute("aria-label", strings[lang][key] ?? key);
  }
  for (const node of document.querySelectorAll("[data-i18n-placeholder]")) {
    const key = node.dataset.i18nPlaceholder;
    node.placeholder = strings[lang][key] ?? key;
  }
  document.documentElement.dataset.lang = lang;
}
