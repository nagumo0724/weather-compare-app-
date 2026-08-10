"use strict";

/* =========================================================================
   天気予報 比較アプリ

   構成: index.html / style.css / script.js の3ファイル。ビルドなし。
   <script> は非module（file:// 直開きを壊さないため）。top-level await 不可。

   描画の原則:
     - 検索フォームは index.html の静的 DOM。render() は絶対に作り直さない。
       作り直すと IME 変換中に <input> が破棄され、日本語の地名を確定できない。
     - それ以外は state → innerHTML。ただし更新はブロック単位に分ける。
   ========================================================================= */

/* ---------------------------------------------------------------- 定数 */

// モデル定義はここ1箇所だけ。グラフの線・凡例・ソース別詳細すべてこれを参照する。
const MODELS = [
  { key: "best_match",    title: "Open-Meteo（総合）", color: "#2f6fed", w: 3.4, o: 1 },
  { key: "jma_seamless",  title: "気象庁モデル",       color: "#6f4ff0", w: 2.4, o: 1 },
  { key: "ecmwf_ifs025",  title: "ECMWF",             color: "#8fa3c4", w: 1.6, o: 0.85 },
  { key: "gfs_seamless",  title: "NOAA GFS",          color: "#8fa3c4", w: 1.6, o: 0.85 },
  { key: "icon_seamless", title: "DWD ICON",          color: "#8fa3c4", w: 1.6, o: 0.85 },
];

// WMO天気コード → アイコン・日本語。アイコンとテキストは必ずこの1箇所から同時に取る。
const WMO = [
  [[0], "☀️", "晴れ"],
  [[1], "🌤️", "晴れ時々くもり"],
  [[2], "⛅️", "くもり時々晴れ"],
  [[3], "☁️", "くもり"],
  [[45, 48], "🌫️", "霧"],
  [[51, 53, 55, 56, 57], "🌦️", "霧雨"],
  [[61, 63, 65, 66, 67], "🌧️", "雨"],
  [[71, 73, 75, 77, 85, 86], "❄️", "雪"],
  [[80, 81, 82], "🌦️", "にわか雨"],
  [[95, 96, 99], "⛈️", "雷雨"],
];

const DOW = ["日", "月", "火", "水", "木", "金", "土"];

const DIVERGE_THRESHOLD = 2.5; // °C。これ未満なら「一致」、以上かつ相対条件を満たせば「割れている」
const POP_DIVERGE = 30;        // %。降水確率の幅がこれ以上なら割れている項目に追加
const MAX_DIVERGE_DAYS = 2;

// グラフの座標系（viewBox 0 0 800 210）
const VB_W = 800, VB_H = 210;
const PLOT_L = 56, PLOT_R = 792;  // 罫線の左右端。左は気温目盛りのガター
const X0 = 60, X_SPAN = 710;      // データ点の左端と横幅
const Y_LO = 180, Y_SPAN = 140;   // Y(lo)=180, Y(hi)=40
const BAND_Y = 26, BAND_H = 156;  // 割れている日の縦帯

const STORE_FAVS = "wc:favs";
const STORE_LAST = "wc:last";
const CACHE_TTL = 10 * 60 * 1000;

const OM_DAILY = "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max";
const OM_CURRENT = "temperature_2m,weather_code";

/* 気象庁の警報・注意報コード対応表（判明分のみ。未知のコードは番号をそのまま表示する） */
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
const JMA_SPECIAL = ["32", "33", "35", "36", "37", "38"];
const JMA_WARN = ["02", "03", "04", "05", "06", "07", "08"];

const HEAT_ALERT_NOTE =
  '<p class="heat-alert-note">🌡️ 熱中症警戒アラートは気象庁の警報・注意報には含まれていません。' +
  '<a href="https://www.wbgt.env.go.jp/alert.php" target="_blank" rel="noopener noreferrer">環境省 熱中症予防情報サイト</a>' +
  "で発表状況をご確認ください（自動取得は行っていません）。</p>";

/* ---------------------------------------------------------------- ユーティリティ */

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));
}

const isNum = (v) => v != null && Number.isFinite(Number(v));
const num = (v) => (isNum(v) ? Math.round(Number(v)) : null);
const dash = (v) => (v == null ? "–" : v);
// 属性やスタイルに埋める数値。NaN/Infinity が属性を壊すのを防ぐ
const n1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : "0");

function wmo(code) {
  if (code == null) return { icon: "…", label: "–" };
  for (const [codes, icon, label] of WMO) {
    if (codes.indexOf(Number(code)) >= 0) return { icon, label };
  }
  return { icon: "⛅️", label: "くもり" };
}

function dayLabel(iso, i) {
  if (i === 0) return "今日";
  const d = new Date(iso + "T00:00:00"); // T00:00:00 を外すと UTC 解釈になり日付がずれる
  return Number.isNaN(d.getTime()) ? "" : DOW[d.getDay()];
}

function describeError(e) {
  if (e && e.name === "AbortError") return "通信がタイムアウトしました。";
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return "オフラインです。通信環境をご確認ください。";
  }
  if (e instanceof TypeError) return "通信に失敗しました。通信環境をご確認ください。";
  return (e && e.message) || "取得に失敗しました。";
}

function placeId(lat, lon) {
  return Number(lat).toFixed(4) + "," + Number(lon).toFixed(4);
}

function samePlace(a, b) {
  return a && b && Math.abs(a.lat - b.lat) < 1e-4 && Math.abs(a.lon - b.lon) < 1e-4;
}

/* ---------------------------------------------------------------- 通信 */

function fetchJSON(url, timeout) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout || 12000);
  return fetch(url, { signal: ctrl.signal })
    .then((res) => {
      if (res.status === 429) throw new Error("アクセスが集中しています。少し時間をおいてお試しください。");
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    })
    .finally(() => clearTimeout(timer));
}

// 地点ごとの概況は往復で何度も取りに行かないようメモリキャッシュする
const forecastCache = new Map();

function fetchForecast(lat, lon, multi) {
  const key = placeId(lat, lon) + "|" + (multi ? "m" : "s");
  const hit = forecastCache.get(key);
  if (hit && Date.now() - hit.t < CACHE_TTL) return Promise.resolve(hit.data);

  let url =
    "https://api.open-meteo.com/v1/forecast?latitude=" + encodeURIComponent(lat) +
    "&longitude=" + encodeURIComponent(lon) +
    "&daily=" + OM_DAILY +
    "&current=" + OM_CURRENT +
    "&timezone=auto&forecast_days=7";
  if (multi) url += "&models=" + MODELS.map((m) => m.key).join(",");

  return fetchJSON(url).then((data) => {
    forecastCache.set(key, { t: Date.now(), data });
    return data;
  });
}

function geocode(query) {
  return fetchJSON(
    "https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1" +
    "&accept-language=ja&limit=6&q=" + encodeURIComponent(query)
  );
}

function reverseGeocode(lat, lon) {
  return fetchJSON(
    "https://nominatim.openstreetmap.org/reverse?format=jsonv2&accept-language=ja" +
    "&lat=" + encodeURIComponent(lat) + "&lon=" + encodeURIComponent(lon)
  ).then((j) => {
    const a = (j && j.address) || {};
    const name = [a.city || a.town || a.village || a.county, a.suburb || a.city_district]
      .filter(Boolean).join(" ");
    return { name: name || null, pref: prefOf(a), subpref: a.subprovince || null };
  });
}

// 北海道は state が無く province に入る。振興局名は subprovince。
function prefOf(address) {
  const a = address || {};
  return a.state || a.province || null;
}

/* ---------------------------------------------------------------- 気象庁 警報・注意報 */

let jmaAreaPromise = null; // Promise をキャッシュして同時呼び出しの二重 fetch を防ぐ

function getJmaAreaIndex() {
  if (!jmaAreaPromise) {
    jmaAreaPromise = fetchJSON("https://www.jma.go.jp/bosai/common/const/area.json")
      .catch((e) => { jmaAreaPromise = null; throw e; });
  }
  return jmaAreaPromise;
}

/*
  area.json の offices には「北海道」「沖縄県」という名前は存在しない。
  北海道は8地方（石狩・空知・後志地方 など）に分割されているため、
  Nominatim の subprovince（例: 石狩振興局）から地方名を引く必要がある。
*/
function findJmaOffice(areaIndex, pref, subpref) {
  const offices = (areaIndex && areaIndex.offices) || {};
  const entries = Object.entries(offices);
  if (!entries.length) return null;

  if (pref) {
    for (const [code, info] of entries) {
      if (info.name === pref) return { code, name: info.name };
    }
  }
  if (subpref) {
    const token = String(subpref).replace(/(総合振興局|振興局|支庁)$/, "");
    if (token) {
      for (const [code, info] of entries) {
        if (info.name.indexOf(token) >= 0) return { code, name: info.name };
      }
    }
  }
  if (pref) {
    const short = pref.replace(/[都道府県]$/, "");
    if (short) {
      for (const [code, info] of entries) {
        if (info.name.indexOf(short) >= 0) return { code, name: info.name };
      }
    }
  }
  return null;
}

function warningLevel(code) {
  if (JMA_SPECIAL.indexOf(code) >= 0) return "special";
  if (JMA_WARN.indexOf(code) >= 0) return "warn";
  return "advisory";
}

function jmaWarningLabel(code) {
  return JMA_WARNING_NAMES[code] || "警報・注意報（コード" + code + "）";
}

/*
  DOM には一切触れない。結果を state.warning に入れ、描画は render() に任せる。
  （直接 DOM を書き換えると、その後の任意の setState が比較画面を再構築して消してしまう）
*/
async function fetchWarnings(pref, subpref) {
  if (!pref) return { status: "unknown" };
  const areaIndex = await getJmaAreaIndex();
  const office = findJmaOffice(areaIndex, pref, subpref);
  if (!office) return { status: "unknown" };

  const data = await fetchJSON(
    "https://www.jma.go.jp/bosai/warning/data/warning/" + encodeURIComponent(office.code) + ".json"
  );

  const seen = new Map();
  for (const areaType of data.areaTypes || []) {
    for (const area of areaType.areas || []) {
      for (const w of area.warnings || []) {
        if (!w.code || w.status === "解除") continue;
        if (!seen.has(w.code)) seen.set(w.code, warningLevel(w.code));
      }
    }
  }
  const items = [...seen.entries()]
    .map(([code, level]) => ({ label: jmaWarningLabel(code), level }))
    .sort((a, b) => rank(b.level) - rank(a.level));

  const top = items.length ? items[0].level : null;
  return {
    status: items.length ? "active" : "ok",
    level: top,
    officeName: office.name,
    officeCode: office.code,
    items,
  };
  function rank(l) { return l === "special" ? 2 : l === "warn" ? 1 : 0; }
}

/* ---------------------------------------------------------------- 保存 */

const okPlace = (p) =>
  p && typeof p === "object" &&
  Number.isFinite(p.lat) && Number.isFinite(p.lon) &&
  Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180 &&
  typeof p.name === "string";

// JSON.parse の try/catch だけでは不十分。"{}" は parse を通り抜けて forEach で落ちる。
function loadFavs() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(STORE_FAVS) || "[]"); } catch (e) { raw = null; }
  if (!Array.isArray(raw)) return [];
  return raw.filter(okPlace).slice(0, 50).map((p) => ({
    id: p.id || placeId(p.lat, p.lon),
    name: p.name, lat: p.lat, lon: p.lon,
    pref: p.pref || null, subpref: p.subpref || null,
  }));
}

function saveFavs(favs) {
  try { localStorage.setItem(STORE_FAVS, JSON.stringify(favs)); } catch (e) { /* 保存不可でも動作は継続 */ }
}

function loadLast() {
  let raw = null;
  try { raw = JSON.parse(localStorage.getItem(STORE_LAST) || "null"); } catch (e) { raw = null; }
  return okPlace(raw) ? raw : null;
}

function saveLast(place) {
  // 「現在地」という文字列を保存すると次回「現在地（前回の検索地点）」になってしまう
  if (!place || !place.name || place.name === "現在地") return;
  try {
    localStorage.setItem(STORE_LAST, JSON.stringify({
      name: place.name, lat: place.lat, lon: place.lon,
      pref: place.pref || null, subpref: place.subpref || null,
    }));
  } catch (e) { /* noop */ }
}

/* ---------------------------------------------------------------- state */

const state = {
  view: "home",
  searchOpen: false,
  editing: false,
  searching: false,
  searchError: "",
  candidates: null,        // null=未検索 / []=0件
  place: null,             // {name, lat, lon, pref, subpref, isCurrent, viaLast}
  home: null,              // {sum, chart}
  homeError: "",
  geoState: "idle",        // idle / locating / ok / denied / unsupported
  favs: [],
  favData: {},             // id -> {status:'loading'|'ok'|'error', sum}
  detail: null,            // {place, sum, chart}
  pending: null,           // 読み込み中／失敗時に表示している地点
  detailLoading: false,
  detailError: "",
  warning: null,           // fetchWarnings の戻り値
  detailsOpen: false,
  mounted: false,
};

// 用途ごとに別カウンタ。1本にすると geolocation の完了でお気に入りの取得が全滅する。
let homeSeq = 0, detailSeq = 0, searchSeq = 0;

// 同じタイミングで解決した複数の非同期処理をまとめて1回だけ描画する。
// requestAnimationFrame は非表示タブで停止し、裏で読み込んだ内容が反映されないため使わない。
let renderQueued = false;
function setState(patch) {
  if (patch) Object.assign(state, patch);
  if (renderQueued) return;
  renderQueued = true;
  setTimeout(() => { renderQueued = false; render(); }, 0);
}

function announce(msg) {
  const el = document.getElementById("live");
  if (el) el.textContent = msg;
}

/* ---------------------------------------------------------------- 概況 */

function summarize(raw, model) {
  const d = (raw && raw.daily) || {};
  const c = (raw && raw.current) || {};
  const get = (base) => {
    const arr = model ? (d[base + "_" + model] || d[base]) : d[base];
    return Array.isArray(arr) ? arr : [];
  };
  // 実測: models= を付けても current にサフィックスは付かない（daily のみ）
  const code = c.weather_code != null ? c.weather_code : get("weather_code")[0];
  const w = wmo(code == null ? null : code); // アイコンとテキストは必ず同じ code から
  return {
    temp: num(c.temperature_2m),
    icon: w.icon,
    desc: w.label,
    max: num(get("temperature_2m_max")[0]),
    min: num(get("temperature_2m_min")[0]),
    pop: num(get("precipitation_probability_max")[0]),
  };
}

/* ---------------------------------------------------------------- グラフ計算 */

function buildChart(raw) {
  const d = (raw && raw.daily) || {};
  const time = Array.isArray(d.time) ? d.time : [];

  // 長さではなく「有効値があるか」で採否を決める。
  // 気象庁モデルの降水確率のように、長さ7の全 null 配列が実際に返る。
  const series = MODELS.map((m) => ({
    m,
    max: d["temperature_2m_max_" + m.key] || [],
    min: d["temperature_2m_min_" + m.key] || [],
    code: d["weather_code_" + m.key] || [],
    pop: d["precipitation_probability_max_" + m.key] || [],
  })).filter((s) => s.max.some(isNum));

  if (!series.length || !time.length) return null;

  const perDay = [];
  for (let i = 0; i < time.length; i++) {
    const vals = series.map((s) => s.max[i]).filter(isNum).map(Number);
    if (!vals.length) continue;
    const mins = series.map((s) => s.min[i]).filter(isNum).map(Number);
    const pops = series.map((s) => s.pop[i]).filter(isNum).map(Number);
    const codes = series.map((s) => s.code[i]).filter((v) => v != null);
    perDay.push({
      i, iso: time[i], label: dayLabel(time[i], i),
      hi: Math.max.apply(null, vals),
      lo: Math.min.apply(null, vals),
      minLo: mins.length ? Math.min.apply(null, mins) : null,
      popLo: pops.length ? Math.min.apply(null, pops) : null,
      popHi: pops.length ? Math.max.apply(null, pops) : null,
      code: codes.length ? codes[0] : null,
    });
  }
  const n = perDay.length;
  if (!n) return null;
  // X には「位置インデックス k」を使う。元配列の添字 i を渡すと欠損日がある週で
  // 最終日が viewBox の外へ飛ぶ。
  perDay.forEach((p, k) => { p.k = k; });

  const hi = Math.ceil(Math.max.apply(null, perDay.map((p) => p.hi))) + 2;
  const lo = Math.floor(Math.min.apply(null, perDay.map((p) => p.lo))) - 2;
  const step = n > 1 ? X_SPAN / (n - 1) : 0; // n===1 は 0（Infinity*0=NaN の回避）
  const X = (k) => X0 + k * step;
  const Y = (t) => Y_LO - ((t - lo) / (hi - lo)) * Y_SPAN;

  const grid = [0, 1, 2, 3].map((k) => {
    const t = lo + ((hi - lo) * (3 - k)) / 3;
    return { y: Y(t), label: Math.round(t) + "°" };
  });

  // ばらつき帯: 各日の最大値を結び、最小値を逆順に戻る閉パス
  const top = perDay.map((p) => X(p.k) + "," + n1(Y(p.hi)));
  const bot = perDay.slice().reverse().map((p) => X(p.k) + "," + n1(Y(p.lo)));
  const band = "M" + top.join(" L") + " L" + bot.join(" L") + " Z";

  // null の点で線を切る。null をそのまま Y() に渡すと NaN ではなく 0℃ の位置を返し、
  // 無警告で「0℃の幽霊線」が引かれる。
  const lines = series.map((s) => {
    const segs = [];
    let cur = [];
    perDay.forEach((p) => {
      const v = s.max[p.i];
      if (isNum(v)) cur.push(n1(X(p.k)) + "," + n1(Y(Number(v))));
      else { if (cur.length > 1) segs.push(cur.join(" ")); cur = []; }
    });
    if (cur.length > 1) segs.push(cur.join(" "));
    return { segs, color: s.m.color, w: s.m.w, o: s.m.o };
  }).sort((a, b) => a.w - b.w); // 細い順に描いて主要線を最前面に

  /* --- 割れている日の判定（相対判定） ---
     固定しきい値だけだと真夏・真冬は週の大半が「割れている」になり情報量を失う。
     spread が週の中央値の 1.4 倍以上で、かつ絶対値もしきい値以上の日の上位2日だけを採る。 */
  const spreads = perDay.map((p) => p.hi - p.lo);
  const sorted = spreads.slice().sort((a, b) => a - b); // 既定の sort は辞書順なので比較関数は必須
  const median = sorted.length % 2
    ? sorted[(sorted.length - 1) / 2]
    : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;

  const cands = perDay.filter((p) => p.hi - p.lo >= DIVERGE_THRESHOLD);
  const standouts = cands.filter((p) => p.hi - p.lo >= median * 1.4);
  /* 週全体が一様にばらついている週では median*1.4 に誰も届かない。
     そこを空にすると「4°もばらついているのに、おおむね一致」と嘘をつくことになるため、
     相対条件は「どの日を選ぶか」にだけ使い、「出すかどうか」は絶対条件で決める。 */
  const picked = (standouts.length ? standouts : cands).slice()
    .sort((a, b) => (b.hi - b.lo) - (a.hi - a.lo))
    .slice(0, MAX_DIVERGE_DAYS);
  const pickedK = new Set(picked.map((p) => p.k));
  // フラグは最終集合にだけ立てる。グラフのハイライトとカードの件数を必ず一致させる。
  perDay.forEach((p) => { p.diverge = pickedK.has(p.k); });
  const divergeDays = perDay.filter((p) => p.diverge); // 日付順に戻る
  const extraDiverge = Math.max(0, cands.length - picked.length);

  // 縦帯は両端を独立にクランプする。初日は左に、最終日は右にはみ出す。
  const hot = divergeDays.map((p) => {
    const x0 = Math.max(PLOT_L, X(p.k) - step * 0.44);
    const x1 = Math.min(PLOT_R, X(p.k) + step * 0.44);
    return { x: x0, w: Math.max(0, x1 - x0) };
  });

  const primary = series[0];
  const dots = [];
  perDay.forEach((p) => {
    const v = primary.max[p.i];
    if (!isNum(v)) return;
    dots.push({
      x: X(p.k), y: Y(Number(v)),
      r: p.diverge ? 4.5 : 4,
      fill: p.diverge ? "#c2410c" : "#2f6fed",
    });
  });

  const xLabels = perDay.map((p) => ({ x: X(p.k), label: p.label, diverge: p.diverge }));

  /* --- カード --- */
  const divergeItems = [];
  divergeDays.forEach((p) => {
    divergeItems.push({
      day: p.label,
      text: "最高気温 " + Math.round(p.lo) + "〜" + Math.round(p.hi) + "°",
      left: ((p.lo - lo) / (hi - lo)) * 100,
      width: Math.max(6, ((p.hi - p.lo) / (hi - lo)) * 100),
    });
    if (p.popHi != null && p.popLo != null && p.popHi - p.popLo >= POP_DIVERGE) {
      divergeItems.push({
        day: p.label,
        text: "降水確率 " + Math.round(p.popLo) + "〜" + Math.round(p.popHi) + "%",
        left: p.popLo,
        width: Math.max(6, p.popHi - p.popLo),
      });
    }
  });

  // 「割れていない日」で代用しない。独立した絶対条件で判定する。
  // どちらにも当てはまらない中間の日は、両方のカードから外れる。
  const agreeItems = perDay
    .filter((p) => p.hi - p.lo < DIVERGE_THRESHOLD)
    .map((p) => {
      const w = wmo(p.code);
      const pop = p.popHi == null ? "" : "　降水 " + Math.round(p.popHi) + "%";
      return {
        day: p.label,
        text: w.icon + " " + w.label + "　" + Math.round(p.lo) + "〜" + Math.round(p.hi) + "°" + pop,
      };
    });

  const sourceRows = series.map((s) => ({
    title: s.m.title,
    color: s.m.color,
    days: perDay.map((p) => ({
      day: p.label,
      icon: wmo(s.code[p.i] == null ? null : s.code[p.i]).icon,
      max: isNum(s.max[p.i]) ? Math.round(Number(s.max[p.i])) + "°" : "–",
      min: isNum(s.min[p.i]) ? Math.round(Number(s.min[p.i])) + "°" : "–",
      pop: isNum(s.pop[p.i]) ? Math.round(Number(s.pop[p.i])) + "%" : "–",
    })),
  }));

  const maxSpread = divergeDays.length
    ? Math.max.apply(null, divergeDays.map((p) => p.hi - p.lo))
    : 0;

  return {
    grid, band, lines, hot, dots, xLabels,
    divergeItems, agreeItems, sourceRows,
    divergeDays: divergeDays.map((p) => p.label),
    extraDiverge, maxSpread,
    sourceCount: series.length,
    // 一致の宣言は「グラフで強調した日があるか」ではなく「しきい値を超える日があるか」で決める。
    // 上位2日に絞った結果を根拠にすると、ばらつきの大きい週で誤った安心を与える。
    calm: cands.length === 0,
    agreement: cands.length ? "一部の日で予報が割れています" : "各社の予報はおおむね一致",
  };
}

/* ---------------------------------------------------------------- 描画: 部品 */

function heroHtml(cfg) {
  const s = cfg.sum || {};
  const tag = cfg.tag
    ? '<span class="hero-place-tag">' + escapeHtml(cfg.tag) + "</span>" : "";
  const pin = cfg.pin ? "<span aria-hidden=\"true\">📍</span>" : "";

  // 現在地が使えない旨の通知。CTA は潰さず、その上に1行として出す
  const notice = cfg.notice
    ? '<div class="hero-notice"><span>' + escapeHtml(cfg.notice) + "</span>" +
      (cfg.retry ? '<button type="button" class="hero-retry" data-action="retry-geo">現在地を使う</button>' : "") +
      "</div>"
    : "";

  let bottom = "";
  if (cfg.cta) {
    bottom =
      '<button type="button" class="hero-cta" data-action="open-current">' +
        '<span class="hero-agree">' + escapeHtml(cfg.agree || "") + "</span>" +
        "<span>各社の比較を見る →</span>" +
      "</button>";
  } else if (cfg.strip) {
    bottom =
      '<div class="hero-strip' + (cfg.stripMuted ? " is-muted" : "") + '">' +
        "<span>" + escapeHtml(cfg.strip) + "</span>" +
      "</div>";
  }

  return (
    '<div class="hero' + (cfg.wide ? " hero-detail" : "") + '">' +
      '<div class="hero-place">' + pin +
        '<span class="hero-place-name">' + escapeHtml(cfg.label || "") + "</span>" + tag +
      "</div>" +
      '<div class="hero-main">' +
        '<div class="hero-temp">' +
          '<div class="hero-temp-num">' + dash(s.temp) + "</div>" +
          '<div class="hero-deg">°</div>' +
        "</div>" +
        '<div class="hero-cond">' +
          '<div class="hero-icon" aria-hidden="true">' + (s.icon || "…") + "</div>" +
          '<div class="hero-desc">' + escapeHtml(cfg.desc || s.desc || "–") + "</div>" +
        "</div>" +
      "</div>" +
      '<div class="hero-chips">' +
        chip("最高", s.max == null ? "–" : s.max + "°") +
        chip("最低", s.min == null ? "–" : s.min + "°") +
        chip("降水確率(最大)", s.pop == null ? "–" : s.pop + "%") +
      "</div>" +
      notice + bottom +
    "</div>"
  );

  function chip(label, value) {
    return '<div class="hero-chip"><div class="hero-chip-l">' + escapeHtml(label) +
      '</div><div class="hero-chip-v">' + escapeHtml(value) + "</div></div>";
  }
}

function warningCardHtml(w) {
  if (!w || w.status === "unknown" || w.status === "error") {
    // 「対象外です」という無意味なカードは出さず、リンク1本に畳む
    return (
      '<section class="card warn-card">' +
        '<div class="warn-h">⚠️ 気象警報・注意報</div>' +
        '<p class="warn-ok">この地点の予報区を特定できませんでした。</p>' +
        '<a class="warn-link" href="https://www.jma.go.jp/bosai/warning/" target="_blank" rel="noopener noreferrer">気象庁の警報・注意報を見る →</a>' +
        HEAT_ALERT_NOTE +
      "</section>"
    );
  }
  const link =
    '<a class="warn-link" href="https://www.jma.go.jp/bosai/warning/#area_type=offices&area_code=' +
    encodeURIComponent(w.officeCode) +
    '" target="_blank" rel="noopener noreferrer">気象庁サイトで詳細を見る →</a>';

  if (w.status === "ok") {
    return (
      '<section class="card warn-card">' +
        '<div class="warn-h">⚠️ 気象警報・注意報</div>' +
        '<p class="warn-ok">✅ 現在、' + escapeHtml(w.officeName) + "管内に発表中の警報・注意報はありません。</p>" +
        link + HEAT_ALERT_NOTE +
      "</section>"
    );
  }

  const cls = w.level === "special" ? " is-special" : w.level === "warn" ? " is-warn" : "";
  const head = w.level === "special" ? "🚨 気象特別警報" : w.level === "warn" ? "⚠️ 気象警報" : "⚠️ 気象注意報";
  const items = w.items.map((it) =>
    '<li class="warn-item' + (it.level === "special" ? " is-special" : "") + '">' +
    (it.level === "advisory" ? "" : "⚠️ ") + escapeHtml(it.label) + "</li>"
  ).join("");

  // 緊急バナーとして上部に出る場合は熱中症の注記を混ぜない
  const note = cls ? "" : HEAT_ALERT_NOTE;
  return (
    '<section class="card warn-card' + cls + '">' +
      '<div class="warn-h">' + head + " ── " + escapeHtml(w.officeName) + "</div>" +
      '<ul class="warn-list">' + items + "</ul>" +
      link + note +
    "</section>"
  );
}

/* ---------------------------------------------------------------- 描画: ホーム */

function renderHero() {
  const el = document.getElementById("hero-home");
  const p = state.place;

  if (!p) {
    el.innerHTML = heroHtml({
      label: "位置情報を取得中…", sum: {}, desc: "取得中…",
      strip: "現在地を調べています…",
    });
    return;
  }

  let label = p.name;
  if (p.isCurrent) label = p.name === "現在地" ? "現在地" : "現在地・" + p.name;
  else if (p.viaLast) label = p.name + "（前回の検索地点）";

  const cfg = { label, pin: true, sum: (state.home && state.home.sum) || {} };

  if (state.homeError) {
    cfg.desc = "–";
    cfg.strip = state.homeError;
    cfg.stripMuted = true;
  } else if (!state.home) {
    cfg.desc = "取得中…";
    cfg.strip = "予報を取得しています…";
  } else {
    // 現在地でない場合は理由と直す手段を1行で添える。比較への導線（CTA）は必ず残す。
    if (state.geoState === "unsupported") {
      cfg.notice = "この環境では現在地を取得できません";
    } else if (state.geoState === "denied") {
      cfg.notice = "位置情報が使えないため、この地点を表示しています";
      cfg.retry = true;
    } else if (state.geoState === "prompt") {
      cfg.notice = "現在地の天気に切り替えられます";
      cfg.retry = true;
    }
    cfg.cta = true;
    cfg.agree = (state.home.chart && state.home.chart.agreement) || "";
  }
  el.innerHTML = heroHtml(cfg);
}

function renderFavs() {
  const el = document.getElementById("fav-block");
  const favs = state.favs;

  const head =
    '<div class="fav-head">' +
      '<div class="fav-label">お気に入り</div>' +
      (favs.length
        ? '<button type="button" class="link-btn" data-action="toggle-edit">' +
            (state.editing ? "完了" : "編集") + "</button>"
        : "") +
    "</div>";

  let list;
  if (!favs.length) {
    list = '<div class="fav-empty">☆ を押して登録すると、ここに並びます</div>';
  } else {
    list = '<div class="fav-list">' + favs.map((f) => {
      const d = state.favData[f.id] || { status: "loading" };
      const s = d.sum || {};
      let sub;
      if (d.status === "loading") sub = "読み込み中…";
      else if (d.status === "error") sub = "取得できませんでした";
      else sub = s.desc + "　降水 " + (s.pop == null ? "–" : s.pop + "%");
      const icon = d.status === "error" ? "⚠" : (s.icon || "…");

      return (
        '<div class="fav-row">' +
          (state.editing
            ? '<button type="button" class="fav-del" data-action="del-fav" data-id="' +
              escapeHtml(f.id) + '" aria-label="' + escapeHtml(f.name) + ' を削除"><span>−</span></button>'
            : "") +
          '<button type="button" class="fav-open" data-action="open-fav" data-id="' + escapeHtml(f.id) + '">' +
            '<div class="fav-icon" aria-hidden="true">' + icon + "</div>" +
            '<div class="fav-body">' +
              '<div class="fav-name-row"><div class="fav-name">' + escapeHtml(f.name) + "</div></div>" +
              '<div class="fav-sub">' + escapeHtml(sub) + "</div>" +
            "</div>" +
            '<div class="fav-right">' +
              '<div class="fav-temp">' + dash(s.temp) + "°</div>" +
              '<div class="fav-mm"><span class="t-max">' + dash(s.max) +
                '</span> / <span class="t-min">' + dash(s.min) + "</span></div>" +
            "</div>" +
          "</button>" +
        "</div>"
      );
    }).join("") + "</div>";
  }

  el.innerHTML = head + list +
    '<button type="button" class="add-btn" data-action="open-search">' +
      '<span class="plus" aria-hidden="true">＋</span> 地点を追加</button>';
}

function renderCandidates() {
  const status = document.getElementById("search-status");
  const box = document.getElementById("candidates");

  if (state.searching) {
    status.textContent = "検索中…";
    status.className = "search-note";
    box.innerHTML = "";
    return;
  }
  if (state.searchError) {
    status.textContent = state.searchError;
    status.className = "search-note is-error";
    box.innerHTML = "";
    return;
  }
  if (state.candidates && state.candidates.length === 0) {
    status.textContent = "該当する地名が見つかりませんでした。";
    status.className = "search-note";
    box.innerHTML = "";
    return;
  }
  status.textContent = "";
  status.className = "search-note";

  if (!state.candidates) { box.innerHTML = ""; return; }

  box.innerHTML = state.candidates.map((c) => {
    const on = isFav(c);
    return (
      '<div class="cand-item">' +
        '<button type="button" class="cand-main" data-action="open-cand" data-id="' + escapeHtml(c.id) + '">' +
          '<div class="cand-name">' + escapeHtml(c.name) + "</div>" +
          '<div class="cand-sub">' + escapeHtml(c.sub) + "</div>" +
        "</button>" +
        '<button type="button" class="star-btn' + (on ? " is-on" : "") +
          '" data-action="fav-cand" data-id="' + escapeHtml(c.id) + '" aria-label="' +
          escapeHtml(c.name) + (on ? " をお気に入りから削除" : " をお気に入りに追加") + '">' +
          (on ? "★" : "☆") +
        "</button>" +
      "</div>"
    );
  }).join("");
}

/* ---------------------------------------------------------------- 描画: 比較画面 */

function chartCardHtml(ch) {
  /*
    preserveAspectRatio="none" で viewBox を描画ボックスに 1:1 で写像する。
    既定の xMidYMid meet だとレターボックスが出て HTML オーバーレイの % 座標がずれるうえ、
    幅なりの高さ（375px 端末で 79px）では5本の線が重なって判読できない。
    非等方スケールの副作用は次で打ち消す:
      - 線は vector-effect="non-scaling-stroke" で太さを固定
      - 円（データ点）は歪むので SVG に置かず、オーバーレイの div として描く
  */
  const svgLines = ch.lines.map((l) =>
    l.segs.map((pts) =>
      '<polyline points="' + pts + '" fill="none" stroke="' + l.color +
      '" stroke-width="' + l.w + '" stroke-linejoin="round" stroke-linecap="round"' +
      ' vector-effect="non-scaling-stroke" opacity="' + l.o + '"></polyline>'
    ).join("")
  ).join("");

  const svg =
    '<svg viewBox="0 0 ' + VB_W + " " + VB_H + '" preserveAspectRatio="none"' +
    ' role="img" aria-label="複数の予報ソースの最高気温を重ねた折れ線グラフ">' +
      ch.grid.map((g) =>
        '<line x1="' + PLOT_L + '" y1="' + n1(g.y) + '" x2="' + PLOT_R + '" y2="' + n1(g.y) +
        '" stroke="#eef1f7" stroke-width="1" vector-effect="non-scaling-stroke"></line>').join("") +
      ch.hot.map((h) =>
        '<rect x="' + n1(h.x) + '" y="' + BAND_Y + '" width="' + n1(h.w) + '" height="' + BAND_H +
        '" rx="12" fill="#fff4ec"></rect>').join("") +
      '<path d="' + ch.band + '" fill="#2f6fed" opacity="0.10"></path>' +
      svgLines +
    "</svg>";

  // 軸ラベルとデータ点は SVG <text>/<circle> ではなく HTML オーバーレイで描く
  const overlay =
    '<div class="chart-overlay" aria-hidden="true">' +
      ch.grid.map((g) =>
        '<span class="ov-y" style="top:' + n1((g.y / VB_H) * 100) + '%">' + escapeHtml(g.label) + "</span>").join("") +
      ch.dots.map((d) =>
        '<span class="ov-dot" style="left:' + n1((d.x / VB_W) * 100) + "%;top:" + n1((d.y / VB_H) * 100) +
        "%;width:" + d.r * 2 + "px;height:" + d.r * 2 + "px;background:" + d.fill + '"></span>').join("") +
      ch.xLabels.map((t) =>
        '<span class="ov-x' + (t.diverge ? " is-diverge" : "") + '" style="left:' +
        n1((t.x / VB_W) * 100) + '%">' + escapeHtml(t.label) + "</span>").join("") +
    "</div>";

  const chip = ch.divergeDays.length
    ? '<div class="chart-chip">⚠ ' + escapeHtml(ch.divergeDays.join("・")) +
      " は各社の予報が割れています（最大幅 " + ch.maxSpread.toFixed(1) + "°）</div>"
    : "";

  const thin = ch.sourceCount <= 2
    ? '<div class="chart-note">一部のモデルのデータが取得できませんでした。</div>' : "";

  const legend =
    '<div class="legend">' +
      legendItem("#2f6fed", "Open-Meteo（総合）", false) +
      legendItem("#6f4ff0", "気象庁モデル", false) +
      legendItem("#8fa3c4", "ECMWF ／ NOAA GFS ／ DWD ICON", true) +
    "</div>";

  return (
    '<section class="card card-chart">' +
      '<div class="chart-head">' +
        '<div class="chart-title">最高気温の予報 ── ' + ch.sourceCount + "ソース重ね書き</div>" +
        '<div class="chart-sub">帯＝各社のばらつき幅</div>' +
      "</div>" +
      chip +
      '<div class="chart-wrap">' + svg + overlay + "</div>" +
      thin + legend +
    "</section>"
  );

  function legendItem(color, label, other) {
    return '<div class="legend-item' + (other ? " is-other" : "") + '">' +
      '<span class="legend-swatch" style="background:' + color + '"></span>' + escapeHtml(label) + "</div>";
  }
}

function divergeCardHtml(ch) {
  const rows = ch.divergeItems.map((d) =>
    '<div class="dv-item">' +
      '<div class="dv-day">' + escapeHtml(d.day) + "</div>" +
      '<div class="dv-body">' +
        '<div class="dv-text">' + escapeHtml(d.text) + "</div>" +
        '<div class="dv-track"><div class="dv-fill" style="left:' + n1(d.left) +
          "%;width:" + n1(d.width) + '%"></div></div>' +
      "</div>" +
    "</div>").join("");

  const more = ch.extraDiverge
    ? '<div class="dv-more">ほか ' + ch.extraDiverge + "日も予報が割れています</div>" : "";

  return (
    '<section class="card card-diverge">' +
      '<div class="card-h is-warn">⚠ 意見が割れている予報</div>' +
      '<div class="dv-list">' + rows + "</div>" + more +
      '<div class="card-foot">3日以降の予報は各社の差が開きやすくなります。</div>' +
    "</section>"
  );
}

function agreeCardHtml(ch, badge) {
  const rows = ch.agreeItems.length
    ? ch.agreeItems.map((a) =>
        '<div class="ag-row"><span class="ag-day">' + escapeHtml(a.day) +
        '</span><span class="ag-text">' + escapeHtml(a.text) + "</span></div>").join("")
    : '<div class="card-empty">ばらつきが小さい日はありませんでした。</div>';

  return (
    '<section class="card card-agree">' +
      (badge ? '<div class="agree-badge">✓ 各社の予報に大きな差はありません</div>' : "") +
      '<div class="card-h">✓ ' + ch.sourceCount + "社が一致している予報</div>" +
      '<div class="ag-list">' + rows + "</div>" +
      '<div class="card-foot">ばらつきが小さい日をまとめています。</div>' +
    "</section>"
  );
}

function sourcesHtml(ch) {
  const rows = ch.sourceRows.map((s) =>
    "<div>" +
      '<div class="src-title"><span class="src-swatch" style="background:' + s.color + '"></span>' +
        escapeHtml(s.title) + "</div>" +
      '<div class="src-days">' + s.days.map((d) =>
        '<div class="src-chip">' +
          '<div class="src-day">' + escapeHtml(d.day) + "</div>" +
          '<div class="src-icon" aria-hidden="true">' + d.icon + "</div>" +
          '<div class="src-temp"><span class="t-max">' + escapeHtml(d.max) +
            '</span> <span class="src-sep">/</span> <span class="t-min">' + escapeHtml(d.min) + "</span></div>" +
          '<div class="src-pop">降水 ' + escapeHtml(d.pop) + "</div>" +
        "</div>").join("") + "</div>" +
    "</div>").join("");

  return (
    '<details class="sources" data-key="sources"' + (state.detailsOpen ? " open" : "") + ">" +
      "<summary>ソース別の詳細を見る</summary>" +
      '<div class="src-list">' + rows + "</div>" +
    "</details>"
  );
}

function renderDetail() {
  const el = document.getElementById("view-detail");
  const p = (state.detail && state.detail.place) || state.pending;
  if (!p) { el.innerHTML = ""; return; }

  const on = isFav(p);
  const head =
    '<div class="detail-head">' +
      '<button type="button" class="btn-ghost" data-action="go-home">← ホーム</button>' +
      '<h2 class="detail-name" id="detail-name" tabindex="-1">' + escapeHtml(p.name) + "</h2>" +
      '<button type="button" class="btn-fav' + (on ? " is-on" : "") + '" data-action="toggle-fav">' +
        (on ? "★ お気に入り登録済み" : "☆ お気に入りに追加") +
      "</button>" +
    "</div>";

  const ch = state.detail && state.detail.chart;
  const sum = (state.detail && state.detail.sum) || fallbackSummary(p);

  /* --- ヒーロー --- */
  let hero = "";
  if (state.detailLoading) {
    hero = heroHtml({
      label: p.name, pin: !!p.isCurrent, wide: true,
      sum: sum || {}, desc: sum ? undefined : "取得中…",
      strip: "5つの予報を取得しています…",
    });
  } else if (state.detailError) {
    // 概況が手元にあればヒーローは出す。無ければエラーカードだけにする。
    hero = sum
      ? heroHtml({
          label: p.name, pin: !!p.isCurrent, wide: true, sum,
          strip: "比較データを取得できませんでした", stripMuted: true,
        })
      : "";
  } else if (ch) {
    hero = heroHtml({
      label: p.name, pin: !!p.isCurrent, wide: true, sum: sum || {},
      tag: ch.sourceCount + "社の予報を比較中",
      strip: (ch.calm ? "✓ " : "⚠ ") + ch.agreement,
    });
  }

  /* --- 本体 --- */
  let body = "";
  if (state.detailLoading) {
    body =
      '<div class="card loading-card">' +
        '<div class="spinner" aria-hidden="true"></div>5つの予報を取得しています…' +
      "</div>";
  } else if (state.detailError) {
    body =
      '<div class="card error-card">' + escapeHtml(state.detailError) +
        '<div><button type="button" class="btn-ghost" data-action="retry-detail">再試行</button></div>' +
      "</div>";
  } else if (!ch) {
    body = '<div class="card error-card">表示できる予報データがありませんでした。</div>';
  } else {
    const w = state.warning;
    // 警報以上はグラフの上へ。注意報のみ・発表なしは従来どおり最下部。
    const urgent = w && w.status === "active" && (w.level === "special" || w.level === "warn");
    const hasDiverge = ch.divergeItems.length > 0;

    body =
      '<div class="detail-body">' +
        (urgent ? warningCardHtml(w) : "") +
        chartCardHtml(ch) +
        (hasDiverge
          ? '<div class="grid-2">' + divergeCardHtml(ch) + agreeCardHtml(ch, false) + "</div>"
          : agreeCardHtml(ch, true)) +
        sourcesHtml(ch) +
        (!urgent && w ? warningCardHtml(w) : "") +
      "</div>";
  }

  el.innerHTML = head + hero + body;
}

// 比較データが無くても、ホーム／お気に入りで取得済みの概況があればヒーローに出せる
function fallbackSummary(p) {
  if (state.place && samePlace(state.place, p) && state.home) return state.home.sum;
  const d = state.favData[placeId(p.lat, p.lon)];
  if (d && d.status === "ok") return d.sum;
  return null;
}

/* ---------------------------------------------------------------- 描画: 入口 */

function render() {
  const home = document.getElementById("view-home");
  const detail = document.getElementById("view-detail");
  const panel = document.getElementById("search-panel");
  const toggle = document.getElementById("btn-search-toggle");

  home.classList.toggle("hidden", state.view !== "home");
  detail.classList.toggle("hidden", state.view !== "detail");

  panel.classList.toggle("hidden", !state.searchOpen);
  toggle.setAttribute("aria-expanded", state.searchOpen ? "true" : "false");

  if (state.view === "home") {
    renderHero();
    renderFavs();
    renderCandidates();
  } else {
    renderDetail();
  }
  state.mounted = true;
}

/* ---------------------------------------------------------------- お気に入り */

function isFav(p) {
  return state.favs.some((f) => samePlace(f, p));
}

function toggleFav(p) {
  if (isFav(p)) {
    setState({ favs: state.favs.filter((f) => !samePlace(f, p)) });
  } else {
    const nf = {
      id: placeId(p.lat, p.lon), name: p.name, lat: p.lat, lon: p.lon,
      pref: p.pref || null, subpref: p.subpref || null,
    };
    setState({ favs: state.favs.concat([nf]) });
    loadFavSummary(nf);
  }
  saveFavs(state.favs);
}

async function loadFavSummary(fav) {
  setState({ favData: Object.assign({}, state.favData, { [fav.id]: { status: "loading" } }) });
  try {
    const raw = await fetchForecast(fav.lat, fav.lon, false);
    // トークンでは守らない（各件独立）。解決時点でまだ存在するかだけ見る。
    if (!state.favs.some((f) => f.id === fav.id)) return;
    setState({
      favData: Object.assign({}, state.favData, {
        [fav.id]: { status: "ok", sum: summarize(raw, null) },
      }),
    });
  } catch (e) {
    if (!state.favs.some((f) => f.id === fav.id)) return;
    setState({
      favData: Object.assign({}, state.favData, { [fav.id]: { status: "error" } }),
    });
  }
}

/* ---------------------------------------------------------------- 現在地 */

function setPlace(place) {
  homeSeq++;
  const seq = homeSeq;
  setState({ place, home: null, homeError: "" });
  loadHome(place, seq);
  return seq;
}

// ホームだけは multi=true で取る。一致状況をその地点自身から算出するため、
// また比較画面をこの地点から開いたときにキャッシュを再利用できるため。
async function loadHome(place, seq) {
  try {
    const raw = await fetchForecast(place.lat, place.lon, true);
    if (homeSeq !== seq) return;
    setState({ home: { sum: summarize(raw, "best_match"), chart: buildChart(raw), raw } });
  } catch (e) {
    if (homeSeq !== seq) return;
    setState({ homeError: describeError(e) });
  }
}

function fallbackPlace() {
  const last = loadLast();
  // 既定の東京は「前回の検索地点」ではないので、そのラベルを付けない
  const p = last
    ? Object.assign({}, last, { isCurrent: false, viaLast: true })
    : { name: "東京都 千代田区", lat: 35.6938, lon: 139.7536, pref: "東京都", isCurrent: false, viaLast: false };
  setPlace(p);
}

function requestGeolocation() {
  if (!navigator.geolocation || location.protocol === "file:") {
    setState({ geoState: "unsupported" });
    fallbackPlace();
    return;
  }
  setState({ geoState: "locating" });
  const originSeq = homeSeq;

  navigator.geolocation.getCurrentPosition(
    (pos) => {
      // 待っている間にユーザーが地点を選んでいたら、その選択を上書きしない
      if (homeSeq !== originSeq) return;
      const lat = pos.coords.latitude, lon = pos.coords.longitude;
      setState({ geoState: "ok" });
      const seq = setPlace({ name: "現在地", lat, lon, isCurrent: true });

      reverseGeocode(lat, lon).then((r) => {
        if (homeSeq !== seq) return; // 別地点に切り替わっていたら破棄
        setState({
          place: Object.assign({}, state.place, {
            name: r.name || "現在地", pref: r.pref, subpref: r.subpref,
          }),
        });
      }).catch(() => { /* 地名が取れなくても気温は出せる */ });
    },
    () => {
      if (homeSeq !== originSeq) return;
      setState({ geoState: "denied" });
      fallbackPlace();
    },
    { timeout: 8000, maximumAge: 600000 }
  );
}

/*
  iOS Safari では許可ダイアログの表示中に timeout が消化され、
  ユーザーが許可しても成功コールバックが来ないことがある。
  そのため permission が granted のときだけ自動取得し、prompt はボタン操作に委ねる。
*/
function resolveCurrentPlace() {
  if (!navigator.geolocation || location.protocol === "file:") {
    setState({ geoState: "unsupported" });
    fallbackPlace();
    return;
  }
  if (navigator.permissions && navigator.permissions.query) {
    navigator.permissions.query({ name: "geolocation" }).then((res) => {
      if (res.state === "granted") requestGeolocation();
      else if (res.state === "denied") { setState({ geoState: "denied" }); fallbackPlace(); }
      else { setState({ geoState: "prompt" }); fallbackPlace(); } // ボタン操作で明示的に要求する
    }).catch(() => requestGeolocation());
  } else {
    requestGeolocation();
  }
}

/* ---------------------------------------------------------------- 画面遷移 */

async function openPlace(place) {
  saveLast(place);
  detailSeq++;
  const seq = detailSeq;

  state.pending = place;
  setState({
    view: "detail", searchOpen: false,
    detail: null, detailLoading: true, detailError: "", warning: null,
  });
  document.title = place.name + " ─ 天気予報 比較";
  try { history.pushState({ view: "detail" }, ""); } catch (e) { /* file:// でも壊さない */ }

  // 都道府県が未解決なら1回だけ逆引きして解決し、お気に入りにも書き戻す
  let pl = place;
  if (!pl.pref) {
    try {
      const r = await reverseGeocode(pl.lat, pl.lon);
      if (detailSeq !== seq) return;
      pl = Object.assign({}, pl, { pref: r.pref, subpref: r.subpref });
      state.pending = pl;
      const i = state.favs.findIndex((f) => samePlace(f, pl));
      if (i >= 0) {
        state.favs[i] = Object.assign({}, state.favs[i], { pref: r.pref, subpref: r.subpref });
        saveFavs(state.favs);
      }
    } catch (e) { /* 警報が出せないだけで予報は表示できる */ }
  }

  loadWarnings(pl, seq);

  try {
    const raw = await fetchForecast(pl.lat, pl.lon, true);
    if (detailSeq !== seq) return;
    const chart = buildChart(raw);
    setState({
      detail: { place: pl, raw, chart, sum: summarize(raw, "best_match") },
      detailLoading: false,
    });
    announce(pl.name + "の予報を表示しました。" + (chart ? chart.agreement : ""));
    const h = document.getElementById("detail-name");
    if (h) h.focus();
  } catch (e) {
    if (detailSeq !== seq) return;
    setState({ detailLoading: false, detailError: describeError(e) });
  }
}

async function loadWarnings(place, seq) {
  try {
    const w = await fetchWarnings(place.pref, place.subpref);
    if (detailSeq !== seq) return;
    setState({ warning: w });
  } catch (e) {
    if (detailSeq !== seq) return;
    setState({ warning: { status: "error" } });
  }
}

function goHome() {
  detailSeq++;
  document.title = "天気予報 比較";
  setState({ view: "home", detail: null, detailLoading: false, detailError: "", warning: null });
}

/* ---------------------------------------------------------------- 検索 */

async function runSearch() {
  const input = document.getElementById("q");
  const q = input.value.trim();
  if (!q) return;

  searchSeq++;
  const seq = searchSeq;
  setState({ searching: true, searchError: "", candidates: null });

  try {
    const list = await geocode(q);
    if (searchSeq !== seq) return;
    setState({
      searching: false,
      candidates: (Array.isArray(list) ? list : []).map((x) => {
        const parts = String(x.display_name || "").split(",").map((s) => s.trim());
        return {
          id: String(x.place_id),
          name: parts[0] || x.name || "",
          sub: parts.slice(1, 4).join(" ・ "),
          lat: parseFloat(x.lat),
          lon: parseFloat(x.lon),
          pref: prefOf(x.address),
          subpref: (x.address && x.address.subprovince) || null,
        };
      }).filter((c) => Number.isFinite(c.lat) && Number.isFinite(c.lon)),
    });
  } catch (e) {
    if (searchSeq !== seq) return;
    // 通信エラーを「該当なし」と表示しない
    setState({ searching: false, candidates: null, searchError: describeError(e) });
  }
}

/* ---------------------------------------------------------------- イベント */

function onClick(e) {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const action = el.getAttribute("data-action");
  const id = el.getAttribute("data-id");

  switch (action) {
    case "open-search":
      setState({ searchOpen: true });
      setTimeout(() => { const q = document.getElementById("q"); if (q) q.focus(); }, 0);
      break;
    case "toggle-edit":
      setState({ editing: !state.editing });
      break;
    case "open-current":
      if (state.place) openPlace(state.place);
      break;
    case "retry-geo":
      requestGeolocation();
      break;
    case "open-fav": {
      const f = state.favs.find((x) => x.id === id);
      if (f) openPlace(f);
      break;
    }
    case "del-fav": {
      const favs = state.favs.filter((x) => x.id !== id);
      setState({ favs });
      saveFavs(favs);
      break;
    }
    case "open-cand": {
      const c = (state.candidates || []).find((x) => x.id === id);
      if (c) openPlace(c);
      break;
    }
    case "fav-cand": {
      const c = (state.candidates || []).find((x) => x.id === id);
      if (c) toggleFav(c);
      break;
    }
    case "go-home":
      goHome();
      break;
    case "toggle-fav": {
      const p = (state.detail && state.detail.place) || state.pending;
      if (p) toggleFav(p);
      break;
    }
    case "retry-detail": {
      const p = (state.detail && state.detail.place) || state.pending;
      if (p) openPlace(p);
      break;
    }
  }
}

/* ---------------------------------------------------------------- 起動 */

function init() {
  const app = document.getElementById("app");

  app.addEventListener("click", onClick);
  // submit を拾わないとデフォルト送信でページがリロードし、state が全部消える
  app.addEventListener("submit", (e) => { e.preventDefault(); runSearch(); });
  // toggle はバブルしないので capture で拾う。ここで setState すると自分を作り直すので直接代入。
  app.addEventListener("toggle", (e) => {
    if (e.target && e.target.matches && e.target.matches('details[data-key="sources"]')) {
      state.detailsOpen = e.target.open;
    }
  }, true);

  document.getElementById("btn-search-toggle").addEventListener("click", () => {
    const open = !state.searchOpen;
    setState({ searchOpen: open });
    if (open) setTimeout(() => { const q = document.getElementById("q"); if (q) q.focus(); }, 0);
  });

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && state.searchOpen) {
      setState({ searchOpen: false });
      document.getElementById("btn-search-toggle").focus();
    }
  });

  window.addEventListener("popstate", () => {
    if (state.view === "detail") goHome();
  });

  if (location.protocol === "file:") {
    document.getElementById("file-protocol-hint").classList.remove("hidden");
  }

  const favs = loadFavs();
  setState({ favs });
  favs.forEach(loadFavSummary);

  resolveCurrentPlace();
  render();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
