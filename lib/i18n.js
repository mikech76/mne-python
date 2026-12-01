export const strings = {
  ru: {
    title: "Удаление сетевой наводки в браузере",
    sub: "Тот же метод, что в патче для MNE: локальная регрессия синусоид, окна 5 с с перекрытием 50 %.",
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
    signal: "Сигнал, 2 секунды",
    before: "до",
    after: "после",
    download: "Скачать очищенный (float32)",
    noFile: "Файл не выбран",
    error: "Ошибка",
    note: "Всё считается локально: файл не покидает браузер.",
  },
  en: {
    title: "Line-noise removal in the browser",
    sub: "The same method as the MNE patch: local sinusoid regression, 5 s windows with 50 % overlap.",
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
