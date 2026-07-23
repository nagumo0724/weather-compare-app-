"use strict";

const els = {
  form: document.getElementById("search-form"),
  input: document.getElementById("place-input"),
  btn: document.getElementById("search-btn"),
  clearBtn: document.getElementById("clear-input"),
  candidates: document.getElementById("candidates"),
  status: document.getElementById("status"),
  results: document.getElementById("results"),
  owmKey: document.getElementById("owm-key"),
  fileHint: document.getElementById("file-protocol-hint"),
  toolbar: document.getElementById("toolbar"),
  viewToggle: document.getElementById("view-toggle"),
  navPrev: document.getElementById("nav-prev"),
  navNext: document.getElementById("nav-next"),
  navLabel: document.getElementById("date-nav-label"),
};

els.input.addEventListener("input", () => {
  els.clearBtn.classList.toggle("hidden", els.input.value.length === 0);
});
els.clearBtn.addEventListener("click", () => {
  els.input.value = "";
  els.clearBtn.classList.add("hidden");
  els.candidates.classList.add("hidden");
  els.input.setAttribute("aria-expanded", "false");
  els.input.focus();
});

if (location.protocol === "file:") {
  els.fileHint.classList.remove("hidden");
}

const OWM_KEY_STORAGE = "weatherCompare.owmKey";
els.owmKey.value = localStorage.getItem(OWM_KEY_STORAGE) || "";
els.owmKey.addEventListener("change", () => {
  localStorage.setItem(OWM_KEY_STORAGE, els.owmKey.value.trim());
});

let jmaAreaCache = null;
let currentView = "daily";
let lastOpenMeteoData = null;
let lastOwmData = null;

// 検索のたびに増分するトークン。非同期処理の完了時にこれと照合し、
// 新しい検索で上書きされた古い検索結果を書き込まないようにする。
let requestToken = 0;

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

const DAILY_PAGE_SIZE = 6;
let dayOffset = 0; // in days, steps of DAILY_PAGE_SIZE (daily view)
let hourOffset = 0; // in days, steps of 1 day = 24h (hourly view)

const viewButtons = els.viewToggle.querySelectorAll(".view-btn");
viewButtons.forEach((btn) => {
  btn.addEventListener("click", () => {
    if (btn.dataset.view === currentView) return;
    currentView = btn.dataset.view;
    viewButtons.forEach((b) => {
      b.classList.toggle("active", b === btn);
      b.setAttribute("aria-pressed", String(b === btn));
    });
    renderOpenMeteoView();
    renderOwmView();
  });
});

els.navPrev.addEventListener("click", () => {
  if (currentView === "daily") dayOffset = Math.max(0, dayOffset - DAILY_PAGE_SIZE);
  else hourOffset = Math.max(0, hourOffset - 1);
  renderOpenMeteoView();
  renderOwmView();
});

els.navNext.addEventListener("click", () => {
  if (currentView === "daily") dayOffset += DAILY_PAGE_SIZE;
  else hourOffset += 1;
  renderOpenMeteoView();
  renderOwmView();
});

const WEATHER_CODE_MAP = {
  0: ["☀️", "快晴"], 1: ["🌤️", "晴れ"], 2: ["⛅", "薄曇り"], 3: ["☁️", "曇り"],
  45: ["🌫️", "霧"], 48: ["🌫️", "霧氷"],
  51: ["🌦️", "小雨(霧雨)"], 53: ["🌦️", "霧雨"], 55: ["🌧️", "強い霧雨"],
  56: ["🌧️", "着氷性霧雨"], 57: ["🌧️", "強い着氷性霧雨"],
  61: ["🌧️", "小雨"], 63: ["🌧️", "雨"], 65: ["🌧️", "強い雨"],
  66: ["🌧️", "着氷性の雨"], 67: ["🌧️", "強い着氷性の雨"],
  71: ["🌨️", "小雪"], 73: ["🌨️", "雪"], 75: ["❄️", "大雪"], 77: ["❄️", "霧雪"],
  80: ["🌦️", "にわか雨"], 81: ["🌧️", "強いにわか雨"], 82: ["⛈️", "非常に強いにわか雨"],
  85: ["🌨️", "にわか雪"], 86: ["❄️", "強いにわか雪"],
  95: ["⛈️", "雷雨"], 96: ["⛈️", "雷雨(ひょう)"], 99: ["⛈️", "激しい雷雨(ひょう)"],
};

function weatherCodeInfo(code) {
  return WEATHER_CODE_MAP[code] || ["❔", `コード${code}`];
}

function formatDayLabel(dateStr, index) {
  const d = new Date(dateStr + "T00:00:00");
  if (index === 0) return "今日";
  if (index === 1) return "明日";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

const WEEKDAY_JA = ["日", "月", "火", "水", "木", "金", "土"];

function formatShortDate(iso) {
  const d = new Date(iso.length <= 10 ? iso + "T00:00:00" : iso);
  return `${d.getMonth() + 1}/${d.getDate()}(${WEEKDAY_JA[d.getDay()]})`;
}

function average(arr) {
  const vals = (arr || []).filter((v) => v !== undefined && v !== null && !Number.isNaN(v));
  if (!vals.length) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

function setStatus(message, type) {
  els.status.textContent = message;
  els.status.className = "status" + (type ? ` ${type}` : "");
  if (!message) els.status.classList.add("hidden");
  else els.status.classList.remove("hidden");
}

function clearResults() {
  els.results.innerHTML = "";
}

const SKELETON_HTML = [0, 1, 2]
  .map((i) => `<div class="skeleton-row" style="--i:${i}"></div>`)
  .join("");

function createCardShell(id, icon, title, url, extraClass, badgeVariant = "neutral") {
  const card = document.createElement("section");
  card.className = "card" + (extraClass ? ` ${extraClass}` : "");
  card.id = id;
  const titleHtml = url
    ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${title}</a>`
    : title;
  card.innerHTML =
    `<h3><span class="icon-badge badge-${badgeVariant}" aria-hidden="true">${icon}</span><span class="card-title">${titleHtml}</span></h3>` +
    `<div class="card-body">${SKELETON_HTML}</div>`;
  els.results.appendChild(card);
  return card;
}

function fillCard(id, bodyHtml) {
  const card = document.getElementById(id);
  if (!card) return;
  const body = card.querySelector(".card-body");
  body.innerHTML = bodyHtml;
}

function fillCardError(id, message) {
  fillCard(id, `<p class="card-error">${message}</p>`);
}

const NO_DATA_HTML = `<p class="card-error">表示できるデータがありません。</p>`;

function tempExtent(tmax, tmin, startIdx, end) {
  let lo = Infinity, hi = -Infinity;
  for (let i = startIdx; i < end; i++) {
    if (tmin && tmin[i] !== undefined && tmin[i] !== null) lo = Math.min(lo, tmin[i]);
    if (tmax && tmax[i] !== undefined && tmax[i] !== null) hi = Math.max(hi, tmax[i]);
  }
  if (!isFinite(lo) || !isFinite(hi) || hi <= lo) return { lo: 0, hi: 1 };
  return { lo, hi };
}

function tempBarHtml(min, max, lo, hi) {
  if (min === undefined || min === null || max === undefined || max === null) {
    return `<div class="temp-bar"></div>`;
  }
  const span = hi - lo || 1;
  const left = Math.max(0, Math.min(100, ((min - lo) / span) * 100));
  const width = Math.max(8, Math.min(100 - left, ((max - min) / span) * 100));
  return `<div class="temp-bar"><div class="temp-bar-fill" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></div></div>`;
}

function miniBarHtml(min, max, lo, hi) {
  if (min === undefined || min === null || max === undefined || max === null) {
    return `<div class="mini-bar-track"></div>`;
  }
  const span = hi - lo || 1;
  const left = Math.max(0, Math.min(100, ((min - lo) / span) * 100));
  const width = Math.max(10, Math.min(100 - left, ((max - min) / span) * 100));
  return `<div class="mini-bar-track"><div class="mini-bar-fill" style="left:${left.toFixed(1)}%;width:${width.toFixed(1)}%"></div></div>`;
}

function dailyRowsHtml(dates, codes, tmax, tmin, pop, wind, startIdx = 0, count = 6) {
  if (!dates || !dates.length) return NO_DATA_HTML;
  let html = "";
  const end = Math.min(dates.length, startIdx + count);
  const { lo, hi } = tempExtent(tmax, tmin, startIdx, end);
  for (let i = startIdx; i < end; i++) {
    const [icon, label] = weatherCodeInfo(codes ? codes[i] : undefined);
    const max = tmax && tmax[i] !== undefined && tmax[i] !== null ? `${Math.round(tmax[i])}°` : "-";
    const min = tmin && tmin[i] !== undefined && tmin[i] !== null ? `${Math.round(tmin[i])}°` : "-";
    const popVal = pop && pop[i] !== undefined && pop[i] !== null ? `${Math.round(pop[i])}%` : "";
    const windVal = wind && wind[i] !== undefined && wind[i] !== null ? `💨${Math.round(wind[i] * 10) / 10}m/s` : "";
    html += `
      <div class="day-row" title="${label}">
        <span class="day-label">${formatDayLabel(dates[i], i)}</span>
        <span class="day-icon">${icon}</span>
        <span class="day-temps">
          <span class="min">${min}</span>
          ${tempBarHtml(tmin ? tmin[i] : null, tmax ? tmax[i] : null, lo, hi)}
          <span class="max">${max}</span>
        </span>
        <span class="day-pop">${popVal}</span>
        <span class="day-wind">${windVal}</span>
      </div>`;
  }
  return html || NO_DATA_HTML;
}

function hourlyRowsHtml(times, codes, temps, pops, winds, offsetHours = 0, limit = 24) {
  if (!times || !times.length) return NO_DATA_HTML;
  const now = Date.now();
  let nowIdx = times.findIndex((t) => new Date(t).getTime() >= now);
  if (nowIdx === -1) nowIdx = 0;
  let startIdx = nowIdx + offsetHours;
  if (startIdx < 0) startIdx = 0;
  if (startIdx >= times.length) return NO_DATA_HTML;
  const end = Math.min(times.length, startIdx + limit);
  let html = "";
  for (let i = startIdx; i < end; i++) {
    const [icon, label] = weatherCodeInfo(codes ? codes[i] : undefined);
    const d = new Date(times[i]);
    const hourLabel = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}時`;
    const temp = temps && temps[i] !== undefined && temps[i] !== null ? `${Math.round(temps[i])}°` : "-";
    const popVal = pops && pops[i] !== undefined && pops[i] !== null ? `${Math.round(pops[i])}%` : "";
    const windVal = winds && winds[i] !== undefined && winds[i] !== null ? `💨${Math.round(winds[i] * 10) / 10}m/s` : "";
    html += `
      <div class="day-row hour-row" title="${label}">
        <span class="day-label">${hourLabel}</span>
        <span class="day-icon">${icon}</span>
        <span class="day-temps">${temp}</span>
        <span class="day-pop">${popVal}</span>
        <span class="day-wind">${windVal}</span>
      </div>`;
  }
  return html || NO_DATA_HTML;
}

function averageDailyChipsHtml(dates, codes, tmax, tmin, pop, wind, startIdx = 0, count = 6) {
  if (!dates || !dates.length) return NO_DATA_HTML;
  let html = "";
  const end = Math.min(dates.length, startIdx + count);
  const { lo, hi } = tempExtent(tmax, tmin, startIdx, end);
  for (let i = startIdx; i < end; i++) {
    const [icon, label] = weatherCodeInfo(codes ? codes[i] : undefined);
    const max = tmax && tmax[i] !== undefined && tmax[i] !== null ? `${Math.round(tmax[i])}°` : "-";
    const min = tmin && tmin[i] !== undefined && tmin[i] !== null ? `${Math.round(tmin[i])}°` : "-";
    const popVal = pop && pop[i] !== undefined && pop[i] !== null ? `${Math.round(pop[i])}%` : "";
    const windVal = wind && wind[i] !== undefined && wind[i] !== null ? `💨${Math.round(wind[i] * 10) / 10}m/s` : "";
    html += `
      <div class="avg-chip" title="${label}">
        <div class="avg-day">${formatDayLabel(dates[i], i)}</div>
        <div class="avg-icon">${icon}</div>
        <div class="avg-temp"><span class="max">${max}</span><span class="sep">/</span><span class="min">${min}</span></div>
        ${miniBarHtml(tmin ? tmin[i] : null, tmax ? tmax[i] : null, lo, hi)}
        <div class="avg-pop">${popVal}</div>
        <div class="avg-wind">${windVal}</div>
      </div>`;
  }
  return html ? `<div class="avg-grid">${html}</div>` : NO_DATA_HTML;
}

function averageHourlyChipsHtml(times, codes, temps, pops, winds, offsetHours = 0, limit = 24) {
  if (!times || !times.length) return NO_DATA_HTML;
  const now = Date.now();
  let nowIdx = times.findIndex((t) => new Date(t).getTime() >= now);
  if (nowIdx === -1) nowIdx = 0;
  let startIdx = nowIdx + offsetHours;
  if (startIdx < 0) startIdx = 0;
  if (startIdx >= times.length) return NO_DATA_HTML;
  const end = Math.min(times.length, startIdx + limit);
  let html = "";
  for (let i = startIdx; i < end; i++) {
    const [icon] = weatherCodeInfo(codes ? codes[i] : undefined);
    const d = new Date(times[i]);
    const hourLabel = `${String(d.getHours()).padStart(2, "0")}時`;
    const temp = temps && temps[i] !== undefined && temps[i] !== null ? `${Math.round(temps[i])}°` : "-";
    const popVal = pops && pops[i] !== undefined && pops[i] !== null ? `${Math.round(pops[i])}%` : "";
    const windVal = winds && winds[i] !== undefined && winds[i] !== null ? `💨${Math.round(winds[i] * 10) / 10}m/s` : "";
    html += `
      <div class="avg-chip">
        <div class="avg-day">${hourLabel}</div>
        <div class="avg-icon">${icon}</div>
        <div class="avg-temp">${temp}</div>
        <div class="avg-pop">${popVal}</div>
        <div class="avg-wind">${windVal}</div>
      </div>`;
  }
  return html ? `<div class="avg-grid">${html}</div>` : NO_DATA_HTML;
}

async function geocode(query) {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=5&accept-language=ja&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error("地名検索に失敗しました");
  return res.json();
}

function renderCandidates(list) {
  if (!list.length) {
    els.candidates.classList.add("hidden");
    els.candidates.innerHTML = "";
    els.input.setAttribute("aria-expanded", "false");
    return;
  }
  els.candidates.innerHTML = list
    .map(
      (c, i) =>
        `<button type="button" class="candidate-item" data-index="${i}">${escapeHtml(c.display_name)}</button>`
    )
    .join("");
  els.candidates.classList.remove("hidden");
  els.input.setAttribute("aria-expanded", "true");
  els.candidates.querySelectorAll(".candidate-item").forEach((btn) => {
    btn.addEventListener("click", () => {
      const loc = list[Number(btn.dataset.index)];
      els.candidates.classList.add("hidden");
      els.input.setAttribute("aria-expanded", "false");
      runComparison(loc);
    });
  });
}

async function fetchOpenMeteoMulti(lat, lon) {
  const models = ["best_match", "jma_seamless", "ecmwf_ifs025", "gfs_seamless", "icon_seamless"];
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
    `&daily=weathercode,temperature_2m_max,temperature_2m_min,precipitation_probability_max,windspeed_10m_max` +
    `&hourly=weathercode,temperature_2m,precipitation_probability,windspeed_10m` +
    `&timezone=Asia%2FTokyo&forecast_days=16&windspeed_unit=ms&models=${models.join(",")}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error("Open-Meteoの取得に失敗しました");
  return res.json();
}

function openMeteoSeries(data, model) {
  const daily = data.daily;
  if (!daily) return null;
  const suffix = `_${model}`;
  const pick = (base) => daily[`${base}${suffix}`] || daily[base];
  const codes = pick("weathercode");
  const tmax = pick("temperature_2m_max");
  const tmin = pick("temperature_2m_min");
  const pop = pick("precipitation_probability_max");
  const wind = pick("windspeed_10m_max");
  const dates = daily.time;
  if (!dates || !tmax) return null;
  return { dates, codes, tmax, tmin, pop, wind };
}

function openMeteoHourlySeries(data, model) {
  const hourly = data.hourly;
  if (!hourly) return null;
  const suffix = `_${model}`;
  const pick = (base) => hourly[`${base}${suffix}`] || hourly[base];
  const codes = pick("weathercode");
  const temps = pick("temperature_2m");
  const pops = pick("precipitation_probability");
  const winds = pick("windspeed_10m");
  const times = hourly.time;
  if (!times || !temps) return null;
  return { times, codes, temps, pops, winds };
}

function averageDailySeries(seriesList) {
  const valid = seriesList.filter(Boolean);
  if (!valid.length) return null;
  const dates = valid[0].dates;
  const n = dates.length;
  const tmax = [], tmin = [], pop = [], wind = [], codes = [];
  for (let i = 0; i < n; i++) {
    tmax.push(average(valid.map((s) => s.tmax?.[i])));
    tmin.push(average(valid.map((s) => s.tmin?.[i])));
    pop.push(average(valid.map((s) => s.pop?.[i])));
    wind.push(average(valid.map((s) => s.wind?.[i])));
    codes.push(valid[0].codes?.[i]);
  }
  return { dates, codes, tmax, tmin, pop, wind };
}

function averageHourlySeries(seriesList) {
  const valid = seriesList.filter(Boolean);
  if (!valid.length) return null;
  const times = valid[0].times;
  const n = times.length;
  const temps = [], pops = [], wind = [], codes = [];
  for (let i = 0; i < n; i++) {
    temps.push(average(valid.map((s) => s.temps?.[i])));
    pops.push(average(valid.map((s) => s.pops?.[i])));
    wind.push(average(valid.map((s) => s.winds?.[i])));
    codes.push(valid[0].codes?.[i]);
  }
  return { times, codes, temps, pops, winds: wind };
}

const OPEN_METEO_URL = "https://open-meteo.com/";

const OPEN_METEO_SOURCES = [
  { model: "best_match", icon: "🌐", title: "Open-Meteo（総合）", id: "card-om-best" },
  { model: "jma_seamless", icon: "🇯🇵", title: "気象庁モデル（JMA / via Open-Meteo）", id: "card-om-jma" },
  { model: "ecmwf_ifs025", icon: "🇪🇺", title: "ECMWF", id: "card-om-ecmwf" },
  { model: "gfs_seamless", icon: "🇺🇸", title: "NOAA GFS", id: "card-om-gfs" },
  { model: "icon_seamless", icon: "🇩🇪", title: "DWD ICON", id: "card-om-icon" },
];

async function loadOpenMeteoCards(lat, lon, token) {
  createCardShell("card-average", "📊", "5モデル平均", OPEN_METEO_URL, "average-card", "accent");
  OPEN_METEO_SOURCES.forEach((s) => createCardShell(s.id, s.icon, s.title, OPEN_METEO_URL));
  try {
    const data = await fetchOpenMeteoMulti(lat, lon);
    if (token !== requestToken) return;
    lastOpenMeteoData = data;
    renderOpenMeteoView();
  } catch (e) {
    if (token !== requestToken) return;
    OPEN_METEO_SOURCES.forEach((s) => fillCardError(s.id, "取得に失敗しました: " + escapeHtml(e.message)));
    fillCardError("card-average", "取得に失敗しました: " + escapeHtml(e.message));
  }
}

function renderOpenMeteoView() {
  const data = lastOpenMeteoData;
  if (!data) return;
  const dailySeriesList = [];
  const hourlySeriesList = [];

  for (const s of OPEN_METEO_SOURCES) {
    const daily = openMeteoSeries(data, s.model);
    const hourly = openMeteoHourlySeries(data, s.model);
    dailySeriesList.push(daily);
    hourlySeriesList.push(hourly);

    if (currentView === "daily") {
      if (!daily) {
        fillCardError(s.id, "このモデルのデータは取得できませんでした。");
      } else {
        fillCard(
          s.id,
          `<div class="updated">更新: ${new Date().toLocaleString("ja-JP")}</div>` +
            dailyRowsHtml(daily.dates, daily.codes, daily.tmax, daily.tmin, daily.pop, daily.wind, dayOffset, DAILY_PAGE_SIZE)
        );
      }
    } else {
      if (!hourly) {
        fillCardError(s.id, "このモデルの時間ごとデータは取得できませんでした。");
      } else {
        fillCard(
          s.id,
          `<div class="updated">更新: ${new Date().toLocaleString("ja-JP")}</div>` +
            hourlyRowsHtml(hourly.times, hourly.codes, hourly.temps, hourly.pops, hourly.winds, hourOffset * 24)
        );
      }
    }
  }

  if (currentView === "daily") {
    const avg = averageDailySeries(dailySeriesList);
    if (avg) {
      fillCard(
        "card-average",
        `<div class="updated">Open-Meteo 5モデルの単純平均</div>` +
          averageDailyChipsHtml(avg.dates, avg.codes, avg.tmax, avg.tmin, avg.pop, avg.wind, dayOffset, DAILY_PAGE_SIZE)
      );
    } else {
      fillCardError("card-average", "平均を計算できませんでした。");
    }
  } else {
    const avg = averageHourlySeries(hourlySeriesList);
    if (avg) {
      fillCard(
        "card-average",
        `<div class="updated">Open-Meteo 5モデルの単純平均</div>` +
          averageHourlyChipsHtml(avg.times, avg.codes, avg.temps, avg.pops, avg.winds, hourOffset * 24)
      );
    } else {
      fillCardError("card-average", "平均を計算できませんでした。");
    }
  }

  updateNavUI();
}

function updateNavUI() {
  const data = lastOpenMeteoData;
  if (!data) return;
  if (currentView === "daily") {
    const dates = data.daily?.time || [];
    const maxOffset = Math.max(0, Math.ceil(dates.length / DAILY_PAGE_SIZE) - 1) * DAILY_PAGE_SIZE;
    dayOffset = Math.min(Math.max(dayOffset, 0), maxOffset);
    const start = dates[dayOffset];
    const endIdx = Math.min(dates.length - 1, dayOffset + DAILY_PAGE_SIZE - 1);
    const end = dates[endIdx];
    els.navLabel.textContent = start && end ? `${formatShortDate(start)} 〜 ${formatShortDate(end)}` : "";
    els.navPrev.disabled = dayOffset <= 0;
    els.navNext.disabled = dayOffset >= maxOffset;
  } else {
    const times = data.hourly?.time || [];
    const now = Date.now();
    let nowIdx = times.findIndex((t) => new Date(t).getTime() >= now);
    if (nowIdx === -1) nowIdx = 0;
    const maxHourOffsetDays = Math.max(0, Math.floor((times.length - nowIdx) / 24) - 1);
    hourOffset = Math.min(Math.max(hourOffset, 0), maxHourOffsetDays);
    const idx = Math.min(times.length - 1, nowIdx + hourOffset * 24);
    els.navLabel.textContent = times[idx] ? formatShortDate(times[idx]) : "";
    els.navPrev.disabled = hourOffset <= 0;
    els.navNext.disabled = hourOffset >= maxHourOffsetDays;
  }
}

async function loadOwmCard(lat, lon, token) {
  const key = (localStorage.getItem(OWM_KEY_STORAGE) || "").trim();
  if (!key) return;
  const id = "card-owm";
  createCardShell(id, "☁️", "OpenWeatherMap", "https://openweathermap.org/");
  try {
    const url = `https://api.openweathermap.org/data/2.5/forecast?lat=${lat}&lon=${lon}&appid=${encodeURIComponent(
      key
    )}&units=metric&lang=ja`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(res.status === 401 ? "APIキーが無効です" : `HTTP ${res.status}`);
    const data = await res.json();
    if (token !== requestToken) return;
    lastOwmData = data;
    renderOwmView();
  } catch (e) {
    if (token !== requestToken) return;
    fillCardError(id, "取得に失敗しました: " + escapeHtml(e.message));
  }
}

function safeExtreme(arr, fn) {
  const vals = (arr || []).filter((v) => typeof v === "number" && Number.isFinite(v));
  return vals.length ? fn(...vals) : null;
}

function renderOwmView() {
  const data = lastOwmData;
  if (!data) return;
  const id = "card-owm";
  if (!document.getElementById(id)) return;
  const cityName = escapeHtml(data.city?.name || "");

  try {
    if (currentView === "daily") {
      const byDay = new Map();
      for (const item of data.list) {
        const day = item.dt_txt.slice(0, 10);
        if (!byDay.has(day)) byDay.set(day, { temps: [], codes: [], pops: [], winds: [] });
        const bucket = byDay.get(day);
        bucket.temps.push(item.main.temp);
        bucket.codes.push(item.weather[0]?.id);
        bucket.pops.push((item.pop || 0) * 100);
        bucket.winds.push(item.wind?.speed);
      }
      const allDates = [...byDay.keys()];
      if (dayOffset >= allDates.length) {
        fillCard(
          id,
          `<div class="updated">都市: ${cityName}</div>` +
            `<p class="card-error">OpenWeatherMapの予報範囲（この地点では${allDates.length}日分）を超えています。</p>`
        );
        return;
      }
      const tmax = allDates.map((d) => safeExtreme(byDay.get(d).temps, Math.max));
      const tmin = allDates.map((d) => safeExtreme(byDay.get(d).temps, Math.min));
      const pop = allDates.map((d) => safeExtreme(byDay.get(d).pops, Math.max));
      const wind = allDates.map((d) => average(byDay.get(d).winds));
      const codes = allDates.map((d) => {
        const c = byDay.get(d).codes.filter((v) => v !== undefined && v !== null);
        return c.length ? owmToWmoApprox(c[Math.floor(c.length / 2)]) : undefined;
      });
      fillCard(
        id,
        `<div class="updated">都市: ${cityName}（${allDates.length}日分）</div>` +
          dailyRowsHtml(allDates, codes, tmax, tmin, pop, wind, dayOffset, DAILY_PAGE_SIZE)
      );
    } else {
      const now = Date.now();
      let nowIdx = data.list.findIndex((item) => new Date(item.dt_txt).getTime() >= now);
      if (nowIdx === -1) nowIdx = 0;
      const startIdx = nowIdx + hourOffset * 8;
      const upcoming = data.list.slice(startIdx, startIdx + 8);
      if (!upcoming.length) {
        fillCard(
          id,
          `<div class="updated">都市: ${cityName}</div>` +
            `<p class="card-error">OpenWeatherMapの予報範囲を超えています。</p>`
        );
        return;
      }
      const times = upcoming.map((i) => i.dt_txt);
      const codes = upcoming.map((i) => owmToWmoApprox(i.weather[0]?.id));
      const temps = upcoming.map((i) => i.main.temp);
      const pops = upcoming.map((i) => (i.pop || 0) * 100);
      const winds = upcoming.map((i) => i.wind?.speed);
      fillCard(
        id,
        `<div class="updated">都市: ${cityName}（3時間おき）</div>` +
          hourlyRowsHtml(times, codes, temps, pops, winds, 0, 8)
      );
    }
  } catch (e) {
    fillCardError(id, "表示中にエラーが発生しました: " + escapeHtml(e.message));
  }
}

function owmToWmoApprox(owmCode) {
  if (owmCode >= 200 && owmCode < 300) return 95;
  if (owmCode >= 300 && owmCode < 400) return 51;
  if (owmCode >= 500 && owmCode < 600) return 63;
  if (owmCode >= 600 && owmCode < 700) return 73;
  if (owmCode >= 700 && owmCode < 800) return 45;
  if (owmCode === 800) return 0;
  if (owmCode === 801) return 1;
  if (owmCode === 802) return 2;
  if (owmCode >= 803) return 3;
  return 3;
}

async function getJmaAreaIndex() {
  if (jmaAreaCache) return jmaAreaCache;
  const res = await fetch("https://www.jma.go.jp/bosai/common/const/area.json");
  if (!res.ok) throw new Error("気象庁の地域データ取得に失敗しました");
  jmaAreaCache = await res.json();
  return jmaAreaCache;
}

function findJmaOfficeCode(areaIndex, prefectureName) {
  if (!prefectureName) return null;
  const short = prefectureName.replace(/[都道府県]$/, "");
  const offices = areaIndex.offices;
  for (const [code, info] of Object.entries(offices)) {
    if (info.name === prefectureName) return { code, name: info.name };
  }
  for (const [code, info] of Object.entries(offices)) {
    if (info.name.includes(short) || prefectureName.includes(info.name.replace(/地方気象台|気象台/, ""))) {
      return { code, name: info.name };
    }
  }
  return null;
}

async function loadJmaCard(prefectureName, token) {
  const id = "card-jma";
  createCardShell(id, "🏛️", "気象庁 公式（都道府県代表）", "https://www.jma.go.jp/bosai/forecast/");
  if (!prefectureName) {
    fillCardError(id, "都道府県が特定できないため、気象庁の公式データは対象外です（海外地域など）。");
    return;
  }
  try {
    const areaIndex = await getJmaAreaIndex();
    const office = findJmaOfficeCode(areaIndex, prefectureName);
    if (token !== requestToken) return;
    if (!office) {
      fillCardError(id, `「${escapeHtml(prefectureName)}」に対応する気象庁の予報区が見つかりませんでした。`);
      return;
    }
    const res = await fetch(`https://www.jma.go.jp/bosai/forecast/data/forecast/${office.code}.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (token !== requestToken) return;
    const first = data[0];
    const ts = first.timeSeries[0];
    const area = ts.areas[0];
    const reportTime = new Date(first.reportDatetime).toLocaleString("ja-JP");
    const rows = ts.timeDefines
      .map((t, i) => {
        const label = new Date(t).toLocaleDateString("ja-JP", { month: "numeric", day: "numeric", weekday: "short" });
        const windText = area.winds && area.winds[i] ? `<br><span class="jma-wind">💨${escapeHtml(area.winds[i])}</span>` : "";
        return `<div class="day-row"><span class="day-label">${label}</span><span class="jma-text">${escapeHtml(area.weathers[i] || "")}${windText}</span></div>`;
      })
      .join("");
    fillCard(
      id,
      `<div class="updated">発表: ${reportTime}（${escapeHtml(office.name)} / ${escapeHtml(area.area.name)}）</div>` +
        rows +
        `<a class="card-link" href="https://www.jma.go.jp/bosai/forecast/#area_type=offices&area_code=${office.code}" target="_blank" rel="noopener noreferrer">気象庁サイトで詳細を見る →</a>`
    );
  } catch (e) {
    if (token !== requestToken) return;
    fillCardError(id, "取得に失敗しました: " + escapeHtml(e.message));
  }
}

// 気象庁の警報・注意報コード対応表（判明分のみ。未知のコードは番号をそのまま表示する）
const JMA_WARNING_NAMES = {
  "02": "暴風雪警報", "03": "大雨警報", "04": "洪水警報", "05": "暴風警報",
  "06": "大雪警報", "07": "波浪警報", "08": "高潮警報",
  "10": "大雨注意報", "12": "大雪注意報", "13": "風雪注意報", "14": "雷注意報",
  "15": "強風注意報", "16": "波浪注意報", "17": "融雪注意報", "18": "洪水注意報",
  "19": "高潮注意報", "20": "濃霧注意報", "21": "乾燥注意報", "22": "なだれ注意報",
  "23": "低温注意報", "24": "霜注意報", "25": "着氷注意報", "26": "着雪注意報",
  "32": "暴風雪特別警報", "33": "大雨特別警報", "35": "暴風特別警報",
  "36": "大雪特別警報", "37": "波浪特別警報", "38": "高潮特別警報",
};

function jmaWarningLabel(code) {
  return JMA_WARNING_NAMES[code] || `警報・注意報（コード${code}）`;
}

const HEAT_ALERT_NOTE =
  `<p class="heat-alert-note">🌡️ 熱中症警戒アラートは気象庁の警報・注意報には含まれていません。` +
  `<a href="https://www.wbgt.env.go.jp/alert.php" target="_blank" rel="noopener noreferrer">環境省 熱中症予防情報サイト</a>` +
  `で発表状況をご確認ください（自動取得は行っていません）。</p>`;

async function loadJmaWarningCard(prefectureName, token) {
  const id = "card-jma-warning";
  createCardShell(id, "⚠️", "気象庁 警報・注意報", "https://www.jma.go.jp/bosai/warning/", "warning-card", "warning");
  if (!prefectureName) {
    fillCard(
      id,
      `<p class="card-error">都道府県が特定できないため、警報・注意報は対象外です（海外地域など）。</p>${HEAT_ALERT_NOTE}`
    );
    return;
  }
  try {
    const areaIndex = await getJmaAreaIndex();
    const office = findJmaOfficeCode(areaIndex, prefectureName);
    if (token !== requestToken) return;
    if (!office) {
      fillCard(
        id,
        `<p class="card-error">「${escapeHtml(prefectureName)}」に対応する気象庁の予報区が見つかりませんでした。</p>${HEAT_ALERT_NOTE}`
      );
      return;
    }
    const res = await fetch(`https://www.jma.go.jp/bosai/warning/data/warning/${office.code}.json`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (token !== requestToken) return;
    const active = new Set();
    for (const areaType of data.areaTypes || []) {
      for (const area of areaType.areas || []) {
        for (const w of area.warnings || []) {
          if (!w.code || w.status === "解除") continue;
          active.add(jmaWarningLabel(w.code));
        }
      }
    }
    const card = document.getElementById(id);
    if (card) card.classList.toggle("warning-card-active", active.size > 0);

    const detailLink = `<a class="card-link" href="https://www.jma.go.jp/bosai/warning/#area_type=offices&area_code=${office.code}" target="_blank" rel="noopener noreferrer">気象庁サイトで詳細を見る →</a>`;

    if (active.size === 0) {
      fillCard(
        id,
        `<p class="warning-ok">✅ 現在、${escapeHtml(office.name)}管内に発表中の警報・注意報はありません。</p>${HEAT_ALERT_NOTE}`
      );
    } else {
      const items = [...active].map((label) => `<li class="warning-item">⚠️ ${escapeHtml(label)}</li>`).join("");
      fillCard(id, `<ul class="warning-list">${items}</ul>${detailLink}${HEAT_ALERT_NOTE}`);
    }
  } catch (e) {
    if (token !== requestToken) return;
    fillCard(id, `<p class="card-error">取得に失敗しました: ${escapeHtml(e.message)}</p>${HEAT_ALERT_NOTE}`);
  }
}

// tenki.jp の都道府県別ページは https://tenki.jp/forecast/{地方コード}/{都道府県コード}/ という構造
// （北海道のみ地方トップ「1」に統一）。ウェザーニュースは https://weathernews.jp/onebox/tenki/{ローマ字}/
const TENKI_PREF_CODES = {
  "北海道": "1",
  "青森県": "2/5", "岩手県": "2/6", "宮城県": "2/7", "秋田県": "2/8", "山形県": "2/9", "福島県": "2/10",
  "茨城県": "3/11", "栃木県": "3/12", "群馬県": "3/13", "埼玉県": "3/14", "千葉県": "3/15", "東京都": "3/16",
  "神奈川県": "3/17", "山梨県": "3/22", "長野県": "3/23",
  "新潟県": "4/18", "富山県": "4/19", "石川県": "4/20", "福井県": "4/21",
  "岐阜県": "5/24", "静岡県": "5/25", "愛知県": "5/26", "三重県": "5/27",
  "滋賀県": "6/28", "京都府": "6/29", "大阪府": "6/30", "兵庫県": "6/31", "奈良県": "6/32", "和歌山県": "6/33",
  "鳥取県": "7/34", "島根県": "7/35", "岡山県": "7/36", "広島県": "7/37", "山口県": "7/38",
  "徳島県": "8/39", "香川県": "8/40", "愛媛県": "8/41", "高知県": "8/42",
  "福岡県": "9/43", "佐賀県": "9/44", "長崎県": "9/45", "熊本県": "9/46", "大分県": "9/47", "宮崎県": "9/48", "鹿児島県": "9/49",
  "沖縄県": "10/50",
};

const WEATHERNEWS_PREF_SLUGS = {
  "北海道": "hokkaido",
  "青森県": "aomori", "岩手県": "iwate", "宮城県": "miyagi", "秋田県": "akita", "山形県": "yamagata", "福島県": "fukushima",
  "茨城県": "ibaraki", "栃木県": "tochigi", "群馬県": "gunma", "埼玉県": "saitama", "千葉県": "chiba", "東京都": "tokyo",
  "神奈川県": "kanagawa", "山梨県": "yamanashi", "長野県": "nagano",
  "新潟県": "niigata", "富山県": "toyama", "石川県": "ishikawa", "福井県": "fukui",
  "岐阜県": "gifu", "静岡県": "shizuoka", "愛知県": "aichi", "三重県": "mie",
  "滋賀県": "shiga", "京都府": "kyoto", "大阪府": "osaka", "兵庫県": "hyogo", "奈良県": "nara", "和歌山県": "wakayama",
  "鳥取県": "tottori", "島根県": "shimane", "岡山県": "okayama", "広島県": "hiroshima", "山口県": "yamaguchi",
  "徳島県": "tokushima", "香川県": "kagawa", "愛媛県": "ehime", "高知県": "kouchi",
  "福岡県": "fukuoka", "佐賀県": "saga", "長崎県": "nagasaki", "熊本県": "kumamoto", "大分県": "oita", "宮崎県": "miyazaki", "鹿児島県": "kagoshima",
  "沖縄県": "okinawa",
};

function loadLinkOutCards(prefectureName) {
  const tenkiCode = prefectureName && TENKI_PREF_CODES[prefectureName];
  const wnSlug = prefectureName && WEATHERNEWS_PREF_SLUGS[prefectureName];
  const scrapeNote = "自動取得（スクレイピング）は行っていません。";

  const sites = [
    {
      id: "card-weathernews",
      icon: "📡",
      title: "ウェザーニュース",
      url: wnSlug ? `https://weathernews.jp/onebox/tenki/${wnSlug}/` : "https://weathernews.jp/",
      specific: !!wnSlug,
    },
    {
      id: "card-tenkijp",
      icon: "🗾",
      title: "tenki.jp（日本気象協会）",
      url: tenkiCode ? `https://tenki.jp/forecast/${tenkiCode}/` : "https://tenki.jp/",
      specific: !!tenkiCode,
    },
  ];

  for (const site of sites) {
    createCardShell(site.id, site.icon, site.title, site.url);
    const note = site.specific
      ? `${escapeHtml(prefectureName)}のページに移動します（都道府県単位です。ピンポイント地点ではありません）。${scrapeNote}`
      : `対応する都道府県ページが見つからないため、トップページを表示します。${scrapeNote}`;
    fillCard(
      site.id,
      `<p class="link-out-note">${note}</p><a class="card-link" href="${site.url}" target="_blank" rel="noopener noreferrer">${site.icon} ${site.title} を見る →</a>`
    );
  }
}

async function runComparison(loc) {
  const token = ++requestToken;
  clearResults();
  dayOffset = 0;
  hourOffset = 0;
  const lat = Number(loc.lat);
  const lon = Number(loc.lon);
  const prefecture = loc.address?.state || loc.address?.province || null;
  document.title = `天気比較: ${loc.display_name.split(",")[0]}`;
  const heading = document.createElement("p");
  heading.className = "location-heading";
  heading.textContent = `📍 ${loc.display_name}`;
  els.results.appendChild(heading);
  setStatus("", null);
  els.toolbar.classList.remove("hidden");

  const tasks = [
    loadJmaWarningCard(prefecture, token),
    loadOpenMeteoCards(lat, lon, token),
    loadOwmCard(lat, lon, token),
    loadJmaCard(prefecture, token),
  ];
  loadLinkOutCards(prefecture);
  await Promise.allSettled(tasks);
}

els.form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const query = els.input.value.trim();
  if (!query) return;
  const searchId = ++requestToken;
  els.btn.disabled = true;
  els.btn.classList.add("loading");
  clearResults();
  els.candidates.classList.add("hidden");
  els.input.setAttribute("aria-expanded", "false");
  setStatus("地名を検索しています...", "loading");
  try {
    const list = await geocode(query);
    if (searchId !== requestToken) return; // より新しい検索に追い越された
    if (!list.length) {
      setStatus("該当する地名が見つかりませんでした。別のキーワードでお試しください。", "error");
      return;
    }
    setStatus("", null);
    if (list.length === 1) {
      await runComparison(list[0]);
    } else {
      renderCandidates(list);
      setStatus("候補が複数見つかりました。該当する地名を選択してください。", "loading");
    }
  } catch (err) {
    if (searchId !== requestToken) return;
    setStatus("エラーが発生しました: " + err.message, "error");
  } finally {
    els.btn.disabled = false;
    els.btn.classList.remove("loading");
  }
});
