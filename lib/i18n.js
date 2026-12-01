export const strings = {
  ru: {
    title: "Удаление сетевой наводки из ЭЭГ в браузере",
    sub: "Запись ЭЭГ ловит наводку от электросети на 50 или 60 Гц и её гармоники. Обычный режекторный фильтр убирает её вместе с частью соседней активности мозга; здесь используется регрессионный подход: в каждом окне 5 с оценивается частота линии, она и гармоники вычитаются, остальное остаётся. Считается в браузере, файл никуда не уходит.",
    pick: "Выберите файл EDF",
    load: "Загрузить",
    loadUrl: "Загрузить по ссылке",
    loading: "Загрузка",
    sample: "Взять пример записи",
    run: "Обработать",
    device: "Устройство",
    gpu: "GPU",
    cpu: "CPU",
    progress: "Чтение",
    reading: "Читаю записи",
    computing: "Считаю",
    done: "Готово",
    channels: "каналов",
    seconds: "секунд записи",
    lineBefore: "наводка до",
    lineAfter: "наводка после",
    speed: "скорость",
    spectrum: "Спектр (выбранный канал)",
    legend: "оранжевая линия — до, зелёная — после",
    signal: "Сигнал, 2 секунды",
    before: "до",
    after: "после",
    download: "Скачать очищенный (float32)",
    noFile: "Файл не выбран",
    error: "Ошибка",
    note: "Всё считается локально: файл не покидает браузер.",
  },
  en: {
    title: "Line-noise removal for EEG, in the browser",
    sub: "EEG recordings pick up the mains frequency, 50 or 60 Hz, and its harmonics. A notch filter removes them but also takes part of the nearby brain activity; this demo uses the regression approach instead: in every 5 s window it estimates the line frequency, subtracts it and its harmonics, and keeps the rest. Runs in the browser, the file never leaves your computer.",
    pick: "Choose an EDF file",
    load: "Load",
    loadUrl: "Load URL",
    loading: "Loading",
    sample: "Try the sample recording",
    run: "Run",
    device: "Device",
    gpu: "GPU",
    cpu: "CPU",
    progress: "Reading",
    reading: "Reading records",
    computing: "Computing",
    done: "Done",
    channels: "channels",
    seconds: "seconds of data",
    lineBefore: "line before",
    lineAfter: "line after",
    speed: "rate",
    spectrum: "Spectrum (selected channel)",
    legend: "orange line: before, green line: after",
    signal: "Signal, 2 seconds",
    before: "before",
    after: "after",
    download: "Download cleaned (float32)",
    noFile: "No file selected",
    error: "Error",
    note: "Everything runs locally: the file never leaves the browser.",
  },
};

export function pickLang() {
  const saved = localStorage.getItem("lang");
  if (saved === "ru" || saved === "en") return saved;
  return (navigator.language || "en").startsWith("ru") ? "ru" : "en";
}

export function apply(lang) {
  localStorage.setItem("lang", lang);
  document.documentElement.lang = lang;
  for (const node of document.querySelectorAll("[data-i18n]")) {
    const key = node.dataset.i18n;
    node.textContent = strings[lang][key] ?? key;
  }
  document.documentElement.dataset.lang = lang;
}
