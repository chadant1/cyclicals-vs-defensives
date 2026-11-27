(() => {
'use strict';

const REPO = 'chadant1/cyclicals-vs-defensives';
const NAMES = {
  IYT: 'Transports', ITB: 'Homebuilders', XRT: 'Retail', KRE: 'Regional banks', SMH: 'Semiconductors',
  XLU: 'Utilities', XLP: 'Consumer staples', XLV: 'Health care',
};
const DEFAULTS = { tf: 'W', range: 3, len: 200, markers: true };
const LC = window.LightweightCharts;
const $ = (id) => document.getElementById(id);

let S = loadSettings();
let DATA = null;   // prices.json
let ALERTS = null; // alerts.json (written by the nightly job)
let DAYS = [];     // daily bars with ratio / sma / hist
let BARS = [];     // bars for the chosen timeframe
let BY_TIME = new Map();
let top, bot, sRatio, sSma, sHist;

// ---------- settings ----------
function loadSettings() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('cvd-settings') || '{}') }; }
  catch { return { ...DEFAULTS }; }
}
function saveSettings() { try { localStorage.setItem('cvd-settings', JSON.stringify(S)); } catch {} }

// ---------- formatting ----------
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const sign = (x) => (x > 0 ? '+' : x < 0 ? '−' : '');
const pct = (x, d = 2) => sign(x) + Math.abs(x).toFixed(d) + '%';
const cls = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : '');
const fmtDate = (ds, opts = { month: 'short', day: 'numeric', year: 'numeric' }) =>
  new Date(ds + 'T00:00:00Z').toLocaleDateString('en-US', { ...opts, timeZone: 'UTC' });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ---------- math ----------
// ratio = geo-mean(cyclicals) / geo-mean(defensives); avg = simple MA over `len` trading days;
// hist = % the ratio sits above/below that average.
function buildDays(data, len) {
  const { dates, close, cyclicals: C, defensives: D } = data;
  const n = dates.length, out = new Array(n), ratio = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    let lc = 0, ld = 0;
    for (const t of C) lc += Math.log(close[t][i]);
    for (const t of D) ld += Math.log(close[t][i]);
    const r = Math.exp(lc / C.length - ld / D.length);
    ratio[i] = r; sum += r;
    if (i >= len) sum -= ratio[i - len];
    const sma = i >= len - 1 ? sum / len : null;
    out[i] = { time: dates[i], day: dates[i], i, ratio: r, sma, hist: sma == null ? null : (r / sma - 1) * 100 };
  }
  return out;
}
function weekStart(ds) {
  const d = new Date(ds + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}
function toWeekly(days) {  // last trading day of each week, labelled by the week's Monday (like TradingView)
  const out = [];
  for (const b of days) {
    const row = { ...b, time: weekStart(b.day) };
    if (out.length && out[out.length - 1].time === row.time) out[out.length - 1] = row; else out.push(row);
  }
  return out;
}

// ---------- charts ----------
function hexA(hex, a) { return /^#[0-9a-f]{6}$/i.test(hex) ? hex + a : hex; }
function chartOpts(showTime) {
  const muted = css('--muted'), grid = hexA(css('--border'), '80');
  return {
    autoSize: true,
    layout: { background: { type: 'solid', color: 'transparent' }, textColor: muted, fontSize: 11,
      fontFamily: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', attributionLogo: showTime },
    grid: { vertLines: { color: grid }, horzLines: { color: grid } },
    rightPriceScale: { borderVisible: false, minimumWidth: 66, scaleMargins: { top: 0.14, bottom: 0.06 } },
    timeScale: { borderVisible: false, visible: showTime, rightOffset: 3, fixLeftEdge: true },
    crosshair: { mode: LC.CrosshairMode.Normal,
      vertLine: { color: muted, labelBackgroundColor: css('--panel2') },
      horzLine: { color: muted, labelBackgroundColor: css('--panel2') } },
    handleScale: { axisPressedMouseMove: { time: true, price: false } },
  };
}

function initCharts() {
  top = LC.createChart($('chart-top'), chartOpts(false));
  bot = LC.createChart($('chart-bot'), chartOpts(true));
  sRatio = top.addLineSeries({ lineWidth: 2, priceLineVisible: false, crosshairMarkerRadius: 4,
    priceFormat: { type: 'price', precision: 3, minMove: 0.001 } });
  sSma = top.addLineSeries({ lineWidth: 1, priceLineVisible: false, crosshairMarkerVisible: false,
    priceFormat: { type: 'price', precision: 3, minMove: 0.001 } });
  sHist = bot.addHistogramSeries({ priceLineVisible: false, priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
  sHist.createPriceLine({ price: 0, color: css('--muted'), lineWidth: 1, lineStyle: LC.LineStyle.Dashed, axisLabelVisible: false });
  bot.priceScale('right').applyOptions({ scaleMargins: { top: 0.18, bottom: 0.06 } });
  applyColors();

  // keep the two panes scrolled and zoomed together
  let syncing = false;
  const link = (a, b) => a.timeScale().subscribeVisibleLogicalRangeChange((r) => {
    if (!r || syncing) return;
    syncing = true; b.timeScale().setVisibleLogicalRange(r); syncing = false;
  });
  link(top, bot); link(bot, top);

  // shared crosshair + legend
  let xs = false;
  const onMove = (other, otherSeries, valueOf) => (p) => {
    if (xs) return;
    const b = p.time !== undefined ? BY_TIME.get(p.time) : null;
    if (!p.sourceEvent && p.time !== undefined) { renderLegend(b); return; } // set by the other pane
    xs = true;
    if (b && valueOf(b) != null) other.setCrosshairPosition(valueOf(b), p.time, otherSeries);
    else other.clearCrosshairPosition();
    renderLegend(b || BARS[BARS.length - 1]);
    xs = false;
  };
  top.subscribeCrosshairMove(onMove(bot, sHist, (b) => b.hist));
  bot.subscribeCrosshairMove(onMove(top, sRatio, (b) => b.ratio));
}

function applyColors() {
  const g = css('--green'), r = css('--red');
  sRatio.applyOptions({ color: g });
  sSma.applyOptions({ color: css('--sma') });
  top.applyOptions(chartOpts(false)); bot.applyOptions(chartOpts(true));
  if (BARS.length) setSeriesData();
  document.documentElement.style.setProperty('--legend-green', g);
  document.documentElement.style.setProperty('--legend-red', r);
}

function setSeriesData() {
  const g = css('--green'), r = css('--red');
  sRatio.setData(BARS.map((b) => ({ time: b.time, value: b.ratio })));
  sSma.setData(BARS.map((b) => (b.sma == null ? { time: b.time } : { time: b.time, value: b.sma })));
  sHist.setData(BARS.map((b) => (b.hist == null ? { time: b.time } : { time: b.time, value: b.hist, color: b.hist >= 0 ? g : r })));
  const markers = [];
  if (S.markers && S.tf === 'W') {
    for (let k = 1; k < BARS.length; k++) {
      const a = BARS[k - 1].hist, b = BARS[k].hist;
      if (a == null || b == null || (a >= 0) === (b >= 0)) continue;
      const up = b >= 0;
      markers.push({ time: BARS[k].time, position: up ? 'belowBar' : 'aboveBar', color: up ? g : r, shape: up ? 'arrowUp' : 'arrowDown' });
    }
  }
  if (ALERTS) {
    const amber = css('--amber');
    for (const h of ALERTS.history) {
      const t = S.tf === 'W' ? weekStart(h.date) : h.date;
      if (BY_TIME.has(t)) markers.push({ time: t, position: 'belowBar', color: amber, shape: 'circle', size: 1.4 });
    }
  }
  markers.sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
  sRatio.setMarkers(markers);
}

function setRange() {
  const last = BARS[BARS.length - 1];
  if (!S.range) { top.timeScale().fitContent(); return; }
  const d = new Date(last.day + 'T00:00:00Z');
  d.setUTCFullYear(d.getUTCFullYear() - S.range);
  const from = d.toISOString().slice(0, 10);
  const idx = BARS.findIndex((b) => b.time >= from);
  top.timeScale().setVisibleLogicalRange({ from: Math.max(0, idx), to: BARS.length - 1 + 3 });
}

// ---------- render ----------
function renderLegend(b) {
  if (!b) return;
  const g = css('--green'), sma = css('--sma');
  const when = S.tf === 'W' ? 'Week of ' + fmtDate(b.time) : fmtDate(b.day);
  $('legend-top').innerHTML =
    `<span><i class="sw" style="background:${g}"></i>Ratio ${b.ratio.toFixed(3)}</span>` +
    `<span><i class="sw" style="background:${sma}"></i>${S.len}-day avg ${b.sma == null ? '—' : b.sma.toFixed(3)}</span>` +
    `<span class="muted">${esc(when)}</span>`;
  $('legend-bot').innerHTML = `<span>% vs avg <b class="${cls(b.hist)}">${b.hist == null ? '—' : pct(b.hist)}</b></span>`;
}

function renderReading() {
  const n = BARS.length, L = BARS[n - 1], P = BARS[n - 2], P2 = BARS[n - 3];
  const unit = S.tf === 'W' ? 'week' : 'day';
  const up = L.hist >= 0;
  $('regime').textContent = up ? 'Cyclicals leading' : 'Defensives leading';
  $('regime').className = 'regime-label ' + (up ? 'up' : 'down');
  $('regime-dot').className = 'dot ' + (up ? 'up' : 'down');
  $('regime-sub').textContent = `Ratio is ${up ? 'above' : 'below'} its ${S.len}-day average`;
  document.querySelectorAll('.ma-name').forEach((e) => (e.textContent = `${S.len}d avg`));

  $('s-hist').textContent = pct(L.hist);
  $('s-hist').className = 'v big ' + cls(L.hist);
  const dh = L.hist - P.hist;
  $('s-hist-chg').innerHTML = `<span class="${cls(dh)}">${sign(dh)}${Math.abs(dh).toFixed(2)} pts</span> vs last ${unit}`;
  $('s-ratio').textContent = L.ratio.toFixed(3);
  const dr = (L.ratio / P.ratio - 1) * 100;
  $('s-ratio-chg').innerHTML = `<span class="${cls(dr)}">${pct(dr)}</span> this ${unit}`;
  $('s-sma').textContent = L.sma.toFixed(3);
  const back = DAYS[Math.max(0, L.i - 20)].sma;
  const ds = back ? (L.sma / back - 1) * 100 : 0;
  $('s-sma-chg').innerHTML = `<span class="${cls(ds)}">${ds >= 0 ? 'Rising' : 'Falling'}</span> over 1 month`;

  // context sentences
  const parts = [];
  let k = n - 1;
  while (k > 0 && BARS[k - 1].hist != null && (BARS[k - 1].hist >= 0) === up) k--;
  const count = n - k;
  parts.push(`${up ? 'Above' : 'Below'} the average for ${count} ${unit}${count === 1 ? '' : 's'} (since ${S.tf === 'W' ? 'the week of ' + fmtDate(BARS[k].time) : fmtDate(BARS[k].day)}).`);

  let j = n - 2;
  while (j >= 0 && (BARS[j].hist == null || (up ? BARS[j].hist < L.hist : BARS[j].hist > L.hist))) j--;
  const firstYear = DAYS.find((d) => d.sma != null).day.slice(0, 4);
  if (j < 0) parts.push(`This is the ${up ? 'highest' : 'deepest'} reading in the data (back to ${firstYear}).`);
  else if (j < n - 4) parts.push(`${up ? 'Highest' : 'Deepest'} reading since ${fmtDate(BARS[j].day, { month: 'short', year: 'numeric' })}.`);

  const rising = L.hist > P.hist, rising2 = rising && P.hist > P2.hist;
  const falling = L.hist < P.hist, falling2 = falling && P.hist < P2.hist;
  if (!up && falling) parts.push('Red bars are still growing: defensives are widening their lead.');
  else if (!up && rising) parts.push(`Red bars are shrinking${rising2 ? ' for a 2nd ' + unit : ''}: the defensive lead is fading. Watch for a cross back above zero.`);
  else if (up && rising) parts.push('Green bars are growing: cyclical leadership is strengthening.');
  else if (up && falling) parts.push(`Green bars are shrinking${falling2 ? ' for a 2nd ' + unit : ''}: cyclical leadership is losing steam.`);
  $('context').textContent = parts.join(' ');
}

function renderTable() {
  const { close, dates, cyclicals: C, defensives: D } = DATA;
  const n = dates.length;
  const geo = (ts, i) => Math.exp(ts.reduce((s, t) => s + Math.log(close[t][i]), 0) / ts.length);
  const chg = (f, back) => (n - 1 - back < 0 ? null : (f(n - 1) / f(n - 1 - back) - 1) * 100);
  // 1W = since last week's final close (matches the weekly bar); 1M / 3M = 21 / 63 trading days
  const thisWeek = weekStart(dates[n - 1]);
  let w = n - 1;
  while (w > 0 && weekStart(dates[w]) === thisWeek) w--;
  const cell = (x) => `<td class="${cls(x)}">${x == null ? '—' : pct(x, 1)}</td>`;
  const row = (label, sub, f, last, rowCls = '') =>
    `<tr class="${rowCls}"><td>${label}${sub ? `<span class="name">${esc(sub)}</span>` : ''}</td><td>${last}</td>${[n - 1 - w, 21, 63].map((b) => cell(chg(f, b))).join('')}</tr>`;
  let html = row('Cyclicals<span class="tag c">5</span>', 'basket', (i) => geo(C, i), '', 'basket');
  for (const t of C) html += row(esc(t), NAMES[t] || '', (i) => close[t][i], close[t][n - 1].toFixed(2));
  html += row('Defensives<span class="tag d">3</span>', 'basket', (i) => geo(D, i), '', 'basket');
  for (const t of D) html += row(esc(t), NAMES[t] || '', (i) => close[t][i], close[t][n - 1].toFixed(2));
  html += row('Ratio', 'Cyc ÷ Def', (i) => DAYS[i].ratio, DAYS[n - 1].ratio.toFixed(3), 'basket');
  $('comp-body').innerHTML = html;
}

function renderHeader() {
  const lastDay = DATA.dates[DATA.dates.length - 1];
  $('asof').textContent = `Close of ${fmtDate(lastDay)} · ${S.tf === 'W' ? 'weekly' : 'daily'} bars`;
  const ageDays = (Date.now() - new Date(lastDay + 'T21:00:00Z').getTime()) / 864e5;
  const banner = $('banner');
  if (ageDays > 4.5) {
    banner.className = 'notice';
    banner.textContent = `Prices were last updated ${fmtDate(lastDay)}. The nightly update may have failed; use "Update now on GitHub" at the bottom.`;
    banner.hidden = false;
  } else banner.hidden = true;
}

function renderAll(keepRange) {
  DAYS = buildDays(DATA, S.len);
  BARS = S.tf === 'W' ? toWeekly(DAYS) : DAYS.slice();
  BY_TIME = new Map(BARS.map((b) => [b.time, b]));
  document.querySelectorAll('[data-tf]').forEach((b) => b.classList.toggle('on', b.dataset.tf === S.tf));
  document.querySelectorAll('[data-range]').forEach((b) => b.classList.toggle('on', +b.dataset.range === S.range));
  $('set-len').value = String(S.len);
  $('set-markers').checked = S.markers;
  renderHeader();
  setSeriesData();
  if (!keepRange) setRange();
  renderLegend(BARS[BARS.length - 1]);
  renderReading();
  renderTable();
  renderAlert();
}

function renderAlert() {
  const line = $('alert-line');
  if (!ALERTS) {
    line.hidden = true;
    $('alert-status').textContent = 'Alert status appears after the next nightly update.';
    return;
  }
  const { latest: L, rule, history } = ALERTS;
  const th = rule.spx_up_pct;
  $('alert-th').textContent = String(th);
  const spx = `S&P 500 ${pct(L.spx_day)} on ${fmtDate(L.date, { month: 'short', day: 'numeric' })}`;
  let state, short, long;
  if (L.triggered) {
    state = 'fired';
    short = `Alert fired ${fmtDate(L.date, { month: 'short', day: 'numeric' })}: S&P ${pct(L.spx_day)} with the ratio below its average`;
    long = `<b class="tag-s fired">FIRED</b>${esc(spx)} while the ratio sat ${pct(L.vs_avg)} vs its ${rule.ma_len}-day average.`;
  } else if (L.below_avg) {
    state = 'armed';
    short = `Alert armed: ratio is below its average, waiting for an S&P day of +${th}% or more`;
    long = `<b class="tag-s armed">ARMED</b>The ratio is below its ${rule.ma_len}-day average (${pct(L.vs_avg)}). Waiting for an S&P 500 day of +${th}% or more. Last close: ${esc(spx)}.`;
  } else {
    state = 'off';
    short = `Alert not armed: ratio is above its ${rule.ma_len}-day average`;
    long = `<b class="tag-s off">NOT ARMED</b>The ratio is above its ${rule.ma_len}-day average (${pct(L.vs_avg)}), so an S&P surge would not trigger it. Last close: ${esc(spx)}.`;
  }
  line.className = 'alert-line ' + state;
  line.textContent = short;
  line.hidden = false;
  $('alert-status').innerHTML = long;

  const rows = history.slice().reverse();
  $('alert-hist-title').textContent = `Past signals (${history.length} since ${DATA.dates[0].slice(0, 4)})`;
  const cell = (v, d = 1) => `<td class="${v == null ? '' : cls(v)}">${v == null ? '—' : pct(v, d)}</td>`;
  const H = ['1M', '3M', '6M', '1Y'];
  let html = rows.map((h) => `<tr><td>${esc(fmtDate(h.date))}</td>${cell(h.spx_day, 2)}${cell(h.vs_avg, 2)}${H.map((k) => cell(h.fwd[k])).join('')}</tr>`).join('');
  if (history.length) {
    const avg = (k) => { const v = history.map((h) => h.fwd[k]).filter((x) => x != null); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
    const win = (k) => { const v = history.map((h) => h.fwd[k]).filter((x) => x != null); return v.length ? Math.round(100 * v.filter((x) => x > 0).length / v.length) + '%' : '—'; };
    html += `<tr class="sum"><td>Average</td><td></td><td></td>${H.map((k) => cell(avg(k))).join('')}</tr>`;
    html += `<tr class="sum"><td>% positive</td><td></td><td></td>${H.map((k) => `<td>${win(k)}</td>`).join('')}</tr>`;
  } else html = '<tr><td colspan="7" class="muted">No past signals.</td></tr>';
  $('alert-body').innerHTML = html;
}

// ---------- data ----------
async function loadData(fresh) {
  const btn = $('btn-refresh');
  btn.classList.add('spin');
  try {
    const res = await fetch('data/prices.json' + (fresh ? '?t=' + Date.now() : ''), { cache: fresh ? 'no-store' : 'no-cache' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const q = fresh ? '?t=' + Date.now() : '';
    const [data, alerts] = await Promise.all([
      res.json(),
      fetch('data/alerts.json' + q, { cache: fresh ? 'no-store' : 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ]);
    DATA = data; ALERTS = alerts;
    renderAll(false);
  } catch (e) {
    const banner = $('banner');
    banner.className = 'notice bad';
    banner.textContent = DATA ? 'Could not refresh; showing the last loaded prices.' : `Could not load prices (${e.message}). Check your connection and tap refresh.`;
    banner.hidden = false;
  } finally {
    btn.classList.remove('spin');
  }
}

// ---------- events ----------
document.querySelectorAll('[data-tf]').forEach((b) => b.addEventListener('click', () => {
  if (S.tf === b.dataset.tf || !DATA) return;
  S.tf = b.dataset.tf; saveSettings(); renderAll(false);
}));
document.querySelectorAll('[data-range]').forEach((b) => b.addEventListener('click', () => {
  S.range = +b.dataset.range; saveSettings();
  document.querySelectorAll('[data-range]').forEach((x) => x.classList.toggle('on', x === b));
  if (DATA) setRange();
}));
$('set-len').addEventListener('change', (e) => { S.len = +e.target.value; saveSettings(); if (DATA) renderAll(true); });
$('set-markers').addEventListener('change', (e) => { S.markers = e.target.checked; saveSettings(); if (DATA) setSeriesData(); });
$('btn-refresh').addEventListener('click', () => loadData(true));
$('run-link').href = `https://github.com/${REPO}/actions/workflows/update.yml`;
window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => { applyColors(); if (DATA) renderLegend(BARS[BARS.length - 1]); });
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && DATA) loadData(false); });

initCharts();
loadData(false);
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
})();
