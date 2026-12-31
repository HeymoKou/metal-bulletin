// LME Non-Ferrous Desk — vanilla JS (serverless GitHub Pages)
// Pages embeds the latest quotes. Historical Parquet loads on demand.
import {
  readFeed, loadTweaks, saveTweaks, lastSeenAt, markSeen,
  unseenCount, chartMarkersFor, filterForMetal,
  renderBell, renderDrawer, renderTweaksGear, renderTweaksPanel,
  bindDrawer, bindTweaks, newsConstants,
} from './news.js';
import { bindExcel } from './excel.js';
import { DATA_BASE, readParquet } from './config.js';

// Metal metadata is sourced from data/manifest.json (single source of truth).
// These are populated in init() after manifest loads; modules use them via closures.
let METALS = {};       // LME 6종 { copper: { symbol, unit, name_ko, name_en, years }, ... }
let METAL_ORDER = [];  // canonical render order
let MINOR_METALS = {}; // 비철 LME 비상장 minor (Sb 등) — schema=minor_fob
let MINOR_ORDER = [];

// hyparquet returns BigInt for int64 columns — coerce to Number for JS math.
const num = (v) => v == null ? null : (typeof v === 'bigint' ? Number(v) : v);

const fmt = (n, d) => (n == null || isNaN(n)) ? '—' : Number(n).toLocaleString('en-US', { minimumFractionDigits: d ?? 2, maximumFractionDigits: d ?? 2 });
const fmtInt = (n) => (n == null || isNaN(n)) ? '—' : Math.round(n).toLocaleString('en-US');
const fmtSigned = (n, d) => {
  if (n == null || isNaN(n)) return '—';
  const s = fmt(Math.abs(n), d);
  if (n > 0) return '+' + s;
  if (n < 0) return '−' + s;
  return s;
};
const fmtSignedInt = (n) => {
  if (n == null || isNaN(n)) return '—';
  const s = fmtInt(Math.abs(n));
  if (n > 0) return '+' + s;
  if (n < 0) return '−' + s;
  return s;
};
const dirClass = (n) => (n == null || n === 0) ? 'flat' : (n > 0 ? 'up' : 'down');
const arrow = (n) => (n == null || n === 0) ? '·' : (n > 0 ? '▲' : '▼');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// --- Parquet flat-row → nested entry adapter (UI consumes nested) ---
function unflatten(r) {
  return {
    date: r.date,
    lme: {
      cash: {
        open: num(r.lme_cash_open), high: num(r.lme_cash_high), low: num(r.lme_cash_low),
        close: num(r.lme_cash_close), change: num(r.lme_cash_change), prev_close: num(r.lme_cash_prev),
      },
      '3m': {
        open: num(r.lme_3m_open), high: num(r.lme_3m_high), low: num(r.lme_3m_low),
        close: num(r.lme_3m_close), change: num(r.lme_3m_change), prev_close: num(r.lme_3m_prev),
      },
      bid: num(r.lme_bid), ask: num(r.lme_ask), open_interest: num(r.lme_oi),
    },
    settlement: {
      cash: num(r.sett_cash), '3m': num(r.sett_3m),
      lme_settle: { cash: num(r.sett_lme_settle_cash), '3m': num(r.sett_lme_settle_3m) },
      prev_monthly_avg: { cash: num(r.sett_prev_mavg_cash), '3m': num(r.sett_prev_mavg_3m) },
      forwards: { m1: num(r.sett_fwd_m1), m2: num(r.sett_fwd_m2), m3: num(r.sett_fwd_m3) },
    },
    inventory: {
      prev: num(r.inv_prev), in: num(r.inv_in), out: num(r.inv_out), current: num(r.inv_current),
      change: num(r.inv_change), on_warrant: num(r.inv_on_warrant),
      cancelled_warrant: num(r.inv_cancelled_warrant), cw_change: num(r.inv_cw_change),
    },
    shfe: {
      lme_3m_cny: num(r.shfe_lme_3m_cny), lme_near_cny: num(r.shfe_lme_near_cny),
      lme_3m_incl_tax: num(r.shfe_lme_3m_incl_tax), lme_near_incl_tax: num(r.shfe_lme_near_incl_tax),
      shfe_3m: num(r.shfe_3m), shfe_settle: num(r.shfe_settle), premium_usd: num(r.shfe_premium_usd),
    },
    krw: {
      cash: num(r.krw_cash), '3m': num(r.krw_3m), rate: num(r.krw_rate), source: r.krw_source,
    },
  };
}

// Set in init() from manifest.last_updated — busts CDN/browser cache when data updates.
let CACHE_BUST = '';

async function loadParquet(url) {
  const u = CACHE_BUST ? `${url}${url.includes('?') ? '&' : '?'}v=${CACHE_BUST}` : url;
  return readParquet(u);
}

// --- Series helpers (work on nested entries) ---
function quote(row) {
  const tm = row?.lme?.['3m'] || {};
  if (tm.close != null) return tm;
  return { close: row?.settlement?.['3m'], settlement: true };
}

function priceSeries(data, count = 30) {
  return data.slice(0, count).reverse().map(row => {
    const price = quote(row);
    return { date: row.date, v: price.close, settlement: price.settlement };
  }).filter(p => p.v != null);
}

function pointLabel(point) {
  return point.date + (point.settlement ? ' 정산' : '');
}

function settlementDots(series, pts) {
  const path = series.map((point, i) => point.settlement
    ? `M${pts[i][0].toFixed(2)} ${pts[i][1].toFixed(2)}h0.01`
    : '').join('');
  return path ? `<path d="${path}" stroke="#e9a339" stroke-width="${series.length > 365 ? 2 : 4}" stroke-linecap="round"/>` : '';
}

function invSeries(data) {
  return data.slice(0, 30).reverse().map(d => ({
    date: d.date, v: (d.inventory && d.inventory.current != null) ? d.inventory.current : null
  })).filter(p => p.v != null);
}

function sparkline(series, opts = {}) {
  const h = opts.height || 28;
  const w = opts.width || 320;
  const sw = opts.strokeWidth || 1.25;
  if (!series || series.length < 2) return `<svg width="${w}" height="${h}" aria-hidden="true"></svg>`;
  const vals = series.map(p => p.v);
  const min = Math.min(...vals), max = Math.max(...vals);
  const range = max - min || 1;
  const pad = 2;
  const innerW = w - pad * 2, innerH = h - pad * 2;
  const step = innerW / (series.length - 1);
  const pts = series.map((p, i) => [pad + i * step, pad + innerH - ((p.v - min) / range) * innerH]);
  const dLine = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join(' ');
  const trending = vals[vals.length - 1] >= vals[0];
  const stroke = opts.accent || (trending ? 'var(--up)' : 'var(--down)');
  const id = 'spk-' + Math.random().toString(36).slice(2, 8);
  const dArea = dLine + ` L ${pts[pts.length-1][0].toFixed(2)} ${(h-pad).toFixed(2)} L ${pts[0][0].toFixed(2)} ${(h-pad).toFixed(2)} Z`;
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="display:block">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${stroke}" stop-opacity="0.18"/><stop offset="100%" stop-color="${stroke}" stop-opacity="0"/>
    </linearGradient></defs>
    <path d="${dArea}" fill="url(#${id})"/>
    <path d="${dLine}" fill="none" stroke="${stroke}" stroke-width="${sw}" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${pts[pts.length-1][0]}" cy="${pts[pts.length-1][1]}" r="1.6" fill="${stroke}"/>
    ${settlementDots(series, pts)}
  </svg>`;
}

// --- Long-press copy ---
function bindLongPress(root) {
  root.querySelectorAll('[data-copy]').forEach(el => {
    let timer = null;
    const start = () => { timer = setTimeout(() => doCopy(el), 500); };
    const clear = () => { if (timer) { clearTimeout(timer); timer = null; } };
    el.addEventListener('mousedown', start);
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('mouseup', clear);
    el.addEventListener('mouseleave', clear);
    el.addEventListener('touchend', clear);
    el.addEventListener('touchcancel', clear);
  });
}
function doCopy(el) {
  const text = el.dataset.copy || el.textContent;
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).catch(()=>{});
  el.classList.add('val-copied');
  const tag = document.createElement('span');
  tag.className = 'copied-tag';
  tag.textContent = '복사됨';
  el.appendChild(tag);
  setTimeout(() => { el.classList.remove('val-copied'); tag.remove(); }, 900);
}

// --- Hero (price-first) ---
function renderHero(metal, latest, series) {
  const lme = latest.lme || {};
  const tm = lme['3m'] || {};
  const price = quote(latest);
  const mainPrice = price.close;
  const mainChange = price.change;
  const dir = dirClass(mainChange);
  const pctVal = (mainChange != null && tm.prev_close) ? (mainChange / tm.prev_close * 100) : null;
  const sym = METALS[metal].symbol;
  const ko = METALS[metal].name_ko;
  const en = METALS[metal].name_en;

  return `<div class="hero hero--price">
    <div class="hero__top">
      <div class="hero__id">
        <div class="hero__sym mono">${sym}</div>
        <div>
          <div class="hero__ko">${ko}</div>
          <div class="hero__en">${en} · LME 3M ${price.settlement && mainPrice != null ? "정산" : "종가"} · USD/t</div>
        </div>
      </div>
      ${expandButton(`data-expand="${metal}"`)}
    </div>
    <div class="hero__price-row">
      <span class="hero__price mono" data-copy="${mainPrice ?? ''}"><span class="hero__ccy">$</span>${fmt(mainPrice)}</span>
    </div>
    <div class="hero__change mono ${dir}">
      <span>${arrow(mainChange)}</span>
      <span>${mainChange != null ? (mainChange >= 0 ? '+$' : '−$') + fmt(Math.abs(mainChange)) : '—'}</span>
      ${pctVal != null ? `<span class="hero__pct">${fmtSigned(pctVal, 2)}%</span>` : ''}
    </div>
    <div class="graph">${overviewPlot(series, 30)}</div>
    <div class="hero__ohlc mono">
      <div><span class="lbl">시가 O</span><span data-copy="${tm.open ?? ''}">$${fmt(tm.open)}</span></div>
      <div><span class="lbl">고가 H</span><span data-copy="${tm.high ?? ''}">$${fmt(tm.high)}</span></div>
      <div><span class="lbl">저가 L</span><span data-copy="${tm.low ?? ''}">$${fmt(tm.low)}</span></div>
      <div><span class="lbl">종가 C</span><span data-copy="${tm.close ?? ''}">$${fmt(tm.close)}</span></div>
    </div>
  </div>`;
}

function row(ko, en, value, opts = {}) {
  const display = opts.displayValue != null ? opts.displayValue : ((opts.prefix || '') + fmt(value) + (opts.suffix || ''));
  const cls = ['kv', opts.dim ? 'kv--dim' : '', opts.dir ? `kv--${opts.dir}` : ''].filter(Boolean).join(' ');
  const copy = opts.copyable === false ? '' : `data-copy="${esc(value ?? '')}"`;
  return `<div class="${cls}">
    <div class="kv__lbl">
      <span class="kv__ko">${esc(ko)}</span>
      ${en ? `<span class="kv__en">${esc(en)}</span>` : ''}
    </div>
    <span class="kv__val mono" ${copy}>${display}</span>
  </div>`;
}

function renderMonthly6m(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  // builder stores desc (most recent first); display chronological (oldest left → newest right).
  const cells = rows.slice().reverse().map(r => {
    const ym = (r.month || '').slice(2);  // "2026-04" → "26-04"
    return `<div>
      <div class="lbl">${esc(ym)}</div>
      <div>${fmtInt(r.cash)}</div>
      <div class="monthly-6m__3m">${fmtInt(r['3m'])}</div>
    </div>`;
  }).join('');
  return `<div class="monthly-6m">
    <div class="monthly-6m__lbl">
      <span class="block__h-ko" style="font-size:10.5px">최근 6개월</span>
      <span class="block__h-en">last 6M avg</span>
      <span class="monthly-6m__sub lbl">Cash / 3M</span>
    </div>
    <div class="monthly-6m__row mono">${cells}</div>
  </div>`;
}

function renderMetalSection(metal, ts) {
  const latest = ts && ts.data && ts.data[0];
  const ko = METALS[metal].name_ko;
  const sym = METALS[metal].symbol;
  if (!latest) return `<section class="metal-section" data-metal="${metal}" data-screen-label="${sym} ${ko}">${ko} 시세를 불러오지 못했습니다.</section>`;

  const series = priceSeries(ts.data);
  const invSer = invSeries(ts.data);
  const lme = latest.lme || {};
  const cash = lme.cash || {};
  const tm = lme['3m'] || {};
  const inv = latest.inventory || {};
  const sett = latest.settlement || {};
  const shfe = latest.shfe || {};
  const krw = latest.krw || {};
  const hasCash = cash && cash.close != null;

  // 당월평균: builder가 daily 시리즈에서 직접 계산한 값 사용 (manifest).
  // PDF 'monthly_avg.cash' field는 LME settle (London 17:00)과 혼동 가능 — 신뢰 안 함.
  const cma = METALS[metal]?.current_month_avg || {};
  const mavgCash = cma.cash ?? null;
  const mavg3m = cma['3m'] ?? null;
  const previous = new Date(latest.date.slice(0, 7) + '-01T00:00:00Z');
  previous.setUTCMonth(previous.getUTCMonth() - 1);
  const prevAvg = METALS[metal].monthly_6m?.find(row => row.month === previous.toISOString().slice(0, 7));
  const monthlyDeltaCash = mavgCash != null && prevAvg?.cash != null ? (mavgCash - prevAvg.cash) : null;
  const monthlyDelta3m = mavg3m != null && prevAvg?.['3m'] != null ? (mavg3m - prevAvg['3m']) : null;

  const lmeBlock = `<div class="block">
    <div class="block__h">
      <span class="block__h-ko">LME 시세</span>
      <span class="block__h-en">LME quote · USD/t</span>
    </div>
    <div class="kv-grid kv-grid--2">
      ${row('현금 Cash', '', cash.close, { dim: !hasCash, prefix: '$' })}
      ${row('3개월 3M', '', tm.close, { prefix: '$' })}
      ${row('시가 Open', '', tm.open, { dim: !hasCash && tm.open == null, prefix: '$' })}
      ${row('고가 High', '', tm.high, { prefix: '$' })}
      ${row('저가 Low', '', tm.low, { prefix: '$' })}
      ${row('전일종가', 'prev close', tm.prev_close, { prefix: '$' })}
      ${row('매수호가', 'bid', lme.bid)}
      ${row('매도호가', 'ask', lme.ask)}
    </div>
    <div class="kv-grid kv-grid--1 kv-grid--accent">
      ${row('미결제약정', 'open interest · contracts', lme.open_interest, { displayValue: fmtInt(lme.open_interest) })}
    </div>
    ${!hasCash ? `<div class="block__note"><span class="dot dot--dim"></span> Cash 시세 미공개 — Zn/Pb/Ni/Sn은 LME에서 3M만 게시</div>` : ''}
  </div>`;

  const settBlock = `<div class="block">
    <div class="block__h">
      <span class="block__h-ko">정산가</span>
      <span class="block__h-en">Settlement · USD/t</span>
    </div>
    <div class="kv-grid kv-grid--2">
      ${row('Cash 정산', 'cash settle', sett.cash, { prefix: '$' })}
      ${row('3M 정산', '3M settle', sett['3m'], { prefix: '$' })}
      ${row('당월평균 Cash', 'MTD avg cash', mavgCash, { dir: dirClass(monthlyDeltaCash), prefix: '$' })}
      ${row('당월평균 3M', 'MTD avg 3M', mavg3m, { dir: dirClass(monthlyDelta3m), prefix: '$' })}
      ${row('전월평균 Cash', 'prev mo. cash', prevAvg?.cash, { dim: true, prefix: '$' })}
      ${row('전월평균 3M', 'prev mo. 3M', prevAvg?.['3m'], { dim: true, prefix: '$' })}
    </div>
    ${renderMonthly6m(METALS[metal]?.monthly_6m)}
    <div class="forwards">
      <div class="forwards__lbl">
        <span class="block__h-ko" style="font-size:10.5px">선물커브</span>
        <span class="block__h-en">forward curve</span>
      </div>
      <div class="forwards__row mono">
        <div><div class="lbl">M+1</div><div>$${fmt(sett.forwards?.m1)}</div></div>
        <div><div class="lbl">M+2</div><div>$${fmt(sett.forwards?.m2)}</div></div>
        <div><div class="lbl">M+3</div><div>$${fmt(sett.forwards?.m3)}</div></div>
      </div>
    </div>
  </div>`;

  const invBlock = `<div class="block">
    <div class="block__h">
      <span class="block__h-ko">LME 재고</span>
      <span class="block__h-en">Inventory · tonnes</span>
      <div class="block__h-spark">${sparkline(invSer, { height: 20, width: 70, strokeWidth: 1, accent: 'var(--text-mute)' })}</div>
    </div>
    <div class="inv-row">
      <div class="inv-row__main mono">
        <span data-copy="${inv.current ?? ''}">${fmtInt(inv.current)}</span>
        <span class="inv-row__delta mono ${dirClass(inv.change)}">${arrow(inv.change)} ${fmtSignedInt(inv.change)}</span>
      </div>
      <div class="inv-row__sub mono"><span class="lbl">전일</span> ${fmtInt(inv.prev)}</div>
    </div>
    <div class="kv-grid kv-grid--2">
      ${row('반입 In', '', inv['in'], { displayValue: fmtInt(inv['in']) })}
      ${row('반출 Out', '', inv.out, { displayValue: fmtInt(inv.out) })}
      ${row('유효재고', 'on warrant', inv.on_warrant, { displayValue: fmtInt(inv.on_warrant) })}
      ${row('취소창고', 'cancelled warrant', inv.cancelled_warrant, { displayValue: fmtInt(inv.cancelled_warrant) })}
    </div>
    <div class="kv-grid kv-grid--1">
      ${row('취소창고 변동', 'CW change', inv.cw_change, { displayValue: fmtSignedInt(inv.cw_change), dir: dirClass(inv.cw_change) })}
    </div>
  </div>`;

  const shfeBlock = `<div class="block">
    <div class="block__h">
      <span class="block__h-ko">SHFE 비교</span>
      <span class="block__h-en">SHFE arbitrage</span>
    </div>
    <div class="kv-grid kv-grid--2">
      ${row('SHFE 정산가', 'SHFE settle · CNY', shfe.shfe_settle, { displayValue: '¥' + fmtInt(shfe.shfe_settle) })}
      ${row('SHFE 3M', 'SHFE 3M · CNY', shfe.shfe_3m, { displayValue: '¥' + fmtInt(shfe.shfe_3m) })}
      ${row('LME 3M (CNY)', 'excl. tax', shfe.lme_3m_cny, { displayValue: '¥' + fmtInt(shfe.lme_3m_cny) })}
      ${row('LME 3M (CNY)', 'incl. tax', shfe.lme_3m_incl_tax, { displayValue: '¥' + fmtInt(shfe.lme_3m_incl_tax) })}
      ${row('LME 현금 (CNY)', 'excl. tax', shfe.lme_near_cny, { displayValue: '¥' + fmtInt(shfe.lme_near_cny), dim: !hasCash })}
      ${row('LME 현금 (CNY)', 'incl. tax', shfe.lme_near_incl_tax, { displayValue: '¥' + fmtInt(shfe.lme_near_incl_tax), dim: !hasCash })}
    </div>
    <div class="kv-grid kv-grid--1 kv-grid--accent">
      ${row('프리미엄', 'premium · USD/t', shfe.premium_usd, { displayValue: (shfe.premium_usd != null ? (shfe.premium_usd >= 0 ? '+$' : '−$') + fmt(Math.abs(shfe.premium_usd), 2) : '—'), dir: dirClass(shfe.premium_usd) })}
    </div>
  </div>`;

  const krwBlock = `<div class="block">
    <div class="block__h">
      <span class="block__h-ko">원화 환산</span>
      <span class="block__h-en">KRW conversion · ₩/t</span>
    </div>
    <div class="kv-grid kv-grid--2">
      ${row('Cash', '₩', krw.cash, { displayValue: fmtInt(krw.cash), prefix: '₩', dim: !hasCash })}
      ${row('3M', '₩', krw['3m'], { displayValue: fmtInt(krw['3m']), prefix: '₩' })}
    </div>
    <div class="kv-grid kv-grid--2">
      ${row('적용환율', 'applied FX', krw.rate, { prefix: '₩' })}
      ${row('환율 출처', 'source', krw.source, { displayValue: (krw.source || '—').toUpperCase(), copyable: false })}
    </div>
  </div>`;

  const metaBlock = `<div class="block block--meta">
    <span class="lbl">데이터 기준 · as of</span>
    <span class="mono">${esc(latest.date)}</span>
    <span class="block__sep">·</span>
    <span class="lbl">단위 · unit</span>
    <span class="mono">${esc(ts.unit || 'USD/t')}</span>
  </div>`;

  return `<section class="metal-section" data-metal="${metal}" data-screen-label="${sym} ${ko}">
    ${renderHero(metal, latest, series)}
    ${lmeBlock}
    ${settBlock}
    ${invBlock}
    ${shfeBlock}
    ${krwBlock}
    ${metaBlock}
  </section>`;
}

// --- Minor metal (Sb 등) — LME 비상장 regional schema ---
const REGION_LABEL = {
  fob_china:   { ko: '중국 FOB',    en: 'FOB China' },
};

async function loadMinorLatest(metal) {
  const meta = MINOR_METALS[metal];
  const dir = meta.series_dir || metal;
  const url = `${DATA_BASE}/series/${dir}/latest.parquet?asof=${meta.latest_date || ''}`;
  const rows = await loadParquet(url);
  return rows.map(r => ({
    date: r.date,
    fob_china:  num(r.fob_china),
    _source:    r._source,
  })).sort((a, b) => a.date < b.date ? 1 : -1);
}

function minorPriceSeries(data, region = 'fob_china', count = 24) {
  return data.slice(0, count).reverse()
    .map(d => ({ date: d.date, v: d[region] != null ? d[region] : null }))
    .filter(p => p.v != null);
}

function renderMinorMetalSection(metal, ts, meta) {
  const latest = ts && ts.data && ts.data[0];
  const sym = meta.symbol;
  const ko = meta.name_ko;
  if (!latest) return `<section class="metal-section metal-section--minor" data-metal="${metal}" data-screen-label="${sym} ${ko}">${ko} 시세를 불러오지 못했습니다.</section>`;

  const region = meta.benchmark || 'fob_china';
  const series = minorPriceSeries(ts.data, region, 24);
  const mainPrice = latest[region];
  const prev = ts.data[1]?.[region] ?? null;
  const change = (mainPrice != null && prev != null) ? mainPrice - prev : null;
  const dir = dirClass(change);
  const pct = (change != null && prev) ? (change / prev * 100) : null;


  const hero = `<div class="hero hero--price">
    <div class="hero__top">
      <div class="hero__id">
        <div class="hero__sym mono">${sym}</div>
        <div>
          <div class="hero__ko">${esc(ko)}</div>
          <div class="hero__en">${esc(meta.name_en)} · ${esc(meta.grade || '')} · USD/t</div>
        </div>
      </div>
      ${expandButton(`data-expand-minor="${metal}"`)}
    </div>
    <div class="hero__price-row">
      <span class="hero__price mono" data-copy="${mainPrice ?? ''}"><span class="hero__ccy">$</span>${fmt(mainPrice)}</span>
      <span class="hero__price-tag lbl">${esc(REGION_LABEL[region].en)} · 기준</span>
    </div>
    <div class="hero__change mono ${dir}">
      <span>${arrow(change)}</span>
      <span>${change != null ? (change >= 0 ? '+$' : '−$') + fmt(Math.abs(change)) : '—'}</span>
      ${pct != null ? `<span class="hero__pct">${fmtSigned(pct, 2)}%</span>` : ''}
      <span class="lbl"> · vs prev pub.</span>
    </div>
    <div class="graph">${overviewPlot(series, 30)}</div>
  </div>`;

  const sourceBlock = `<div class="block">
    <div class="block__h">
      <span class="block__h-ko">중국 FOB · 안티모니 잉곳</span>
      <span class="block__h-en">USD/t</span>
    </div>
    <div class="block__note">출처 ${esc(meta.source)} · 공시일 기준</div>
  </div>`;

  const metaBlock = `<div class="block block--meta">
    <span class="lbl">데이터 기준 · as of</span>
    <span class="mono">${esc(latest.date)}</span>
    <span class="block__sep">·</span>
    <span class="lbl">grade</span>
    <span class="mono">${esc(meta.grade || '—')}</span>
  </div>`;

  return `<section class="metal-section metal-section--minor" data-metal="${metal}" data-screen-label="${sym} ${ko}">
    ${hero}
    ${sourceBlock}
    ${metaBlock}
  </section>`;
}

function renderNav(metals, minors) {
  const lmePills = METAL_ORDER.map(m => {
    const ts = metals[m];
    const latest = ts && ts.data && ts.data[0];
    const lme = (latest && latest.lme) || {};
    const tm = quote(latest);
    const close = tm.close;
    const change = tm.change;
    const pct = (change != null && tm.prev_close) ? (change / tm.prev_close * 100) : null;
    const dir = dirClass(change);
    return `<button class="nav-pill nav-pill--${dir}" data-metal="${m}">
      <span class="nav-pill__sym mono">${METALS[m].symbol}</span>
      <span class="metal-name">${(METALS[m] || MINOR_METALS[m]).name_ko}</span><div class="nav-pill__col">
        <span class="nav-pill__price mono">$${fmt(close, close > 1000 ? 0 : 2)}</span>
        <span class="nav-pill__pct mono ${dir}">${tm.settlement && close != null ? '3M 정산' : arrow(change) + ' ' + (pct == null ? '—' : fmtSigned(pct, 2) + '%')}</span>
      </div>
    </button>`;
  }).join('');

  const minorPills = MINOR_ORDER.map(m => {
    const ts = minors[m];
    const latest = ts && ts.data && ts.data[0];
    const meta = MINOR_METALS[m];
    const region = meta.benchmark || 'fob_china';
    const close = latest?.[region];
    const prev = ts?.data?.[1]?.[region];
    const change = (close != null && prev != null) ? close - prev : null;
    const pct = (change != null && prev) ? (change / prev * 100) : null;
    const dir = dirClass(change);
    return `<button class="nav-pill nav-pill--${dir} nav-pill--minor" data-metal="${m}" title="${esc(meta.name_ko)} (LME 비상장)">
      <span class="nav-pill__sym mono">${esc(meta.symbol)}</span>
      <span class="metal-name">${(METALS[m] || MINOR_METALS[m]).name_ko}</span><div class="nav-pill__col">
        <span class="nav-pill__price mono">$${fmt(close, close > 1000 ? 0 : 2)}</span>
        <span class="nav-pill__pct mono ${dir}">${arrow(change)} ${pct == null ? '—' : fmtSigned(pct, 2) + '%'}</span>
      </div>
    </button>`;
  }).join('');

  return lmePills + (minorPills ? `<div class="nav-pill__sep" aria-hidden="true"></div>` + minorPills : '');
}

function renderHeader(latestDate, krwRate, krwSrc, unseen) {
  return `<header class="topbar">
    <div class="mast"><strong>비철금속 데스크</strong><small>● &nbsp;${esc(latestDate)} · LME 마감</small></div>
    <div class="finder">
      <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7"/><path d="M15 15l6 6"/></svg>
      <input type="search" aria-label="금속 및 뉴스 검색" placeholder="금속명, 기호, 뉴스 검색">
      <kbd>⌘ K</kbd><div class="results" hidden></div>
    </div>
    <span class="fx" title="${esc(krwSrc)}">USD/KRW &nbsp; ₩${fmt(krwRate)}</span>
    <button id="excel">↓ 엑셀</button>${renderBell(unseen)}${renderTweaksGear()}
  </header>`;
}

function deltaBadge(q, amount = false) {
  if (!q.prev_close || q.change == null) return '';
  return `<span class="delta ${dirClass(q.change)}">${fmtSigned(q.change / q.prev_close * 100)}%${amount ? ' (' + fmtSigned(q.change) + ')' : ''}</span>`;
}

function overviewSeries(rows, days) {
  if (!rows.length) return [];
  const start = Date.parse(rows[0].date) - days * 86400000;
  return priceSeries(rows, rows.length).filter(p => Date.parse(p.date) >= start);
}

function expandButton(attrs = '') {
  return `<button class="expand" ${attrs} aria-label="전체 기간 차트 확대" title="전체 기간 차트 확대">
    <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M3 8V3h5m4 0h5v5m0 4v5h-5m-4 0H3v-5"/></svg>
  </button>`;
}

function priceTip(point, row, pinned) {
  const q = quote(row);
  const pct = q.prev_close && q.change != null ? q.change / q.prev_close * 100 : null;
  const lines = [
    [row?.lme ? (point.settlement ? '3M 정산' : '3M 종가') : 'FOB', '$' + fmt(point.v)],
    ['전일 대비', pct != null ? fmtSigned(pct) + '%' : null],
    ['고가', q.high != null ? '$' + fmt(q.high) : null],
    ['저가', q.low != null ? '$' + fmt(q.low) : null],
    ['재고', row?.inventory?.current != null ? fmtInt(row.inventory.current) + ' t' : null],
  ];
  return `<b>${esc(point.date)}${pinned ? ' · 고정' : ''}</b>` +
    lines.filter(([,v]) => v != null).map(([name,v]) => `<span>${name}<strong>${v}</strong></span>`).join('');
}

function bindInspection(plot, points, rows) {
  if (!plot || points.length < 2) return;
  const byDate = new Map(rows.map(r => [r.date, r]));
  const cursor = plot.querySelector('.cursor');
  const tip = cursor.querySelector('.price-tip');
  const coords = plot.querySelector('polyline').points;
  const last = points.length - 1;
  let index = last, pinned = false;
  let touchStart = null;
  function show(i) {
    index = Math.max(0, Math.min(i, last));
    const p = points[index];
    cursor.hidden = false;
    cursor.style.left = (100 * index / last) + '%';
    cursor.style.setProperty('--point-y', (100 * coords.getItem(index).y / 180) + '%');
    cursor.classList.toggle('left', index > last / 2);
    cursor.classList.toggle('pinned', pinned);
    tip.innerHTML = priceTip(p, byDate.get(p.date), pinned);
    plot.setAttribute('aria-valuenow', index);
    plot.setAttribute('aria-valuetext', pointLabel(p) + ' $' + fmt(p.v));
  }
  function at(e) {
    const rect = plot.getBoundingClientRect();
    return Math.round((e.clientX - rect.left) * last / rect.width);
  }
  function clear() {
    pinned = false;
    cursor.hidden = true;
  }
  plot.onpointerdown = e => {
    if (e.pointerType === 'mouse') return;
    touchStart = { x: e.clientX };
    plot.setPointerCapture(e.pointerId);
    if (!pinned) show(at(e));
  };
  plot.onpointermove = e => {
    if (touchStart && Math.abs(e.clientX - touchStart.x) > 4) {
      touchStart.drag = true;
      pinned = false;
    }
    if (!pinned) show(at(e));
  };
  plot.onpointerup = e => {
    if (e.button !== 0) return;
    if (pinned && !touchStart?.drag) clear();
    else {
      pinned = true;
      show(at(e));
    }
    touchStart = null;
  };
  plot.onpointercancel = () => {
    touchStart = null;
    if (!pinned) clear();
  };
  plot.onpointerleave = plot.onblur = () => { if (!pinned) clear(); };
  plot.onkeydown = e => {
    if (e.key === 'Enter' || e.key === ' ') {
      if (pinned) clear();
      else { pinned = true; show(index); }
    } else if (e.key === 'ArrowLeft') show(index - 1);
    else if (e.key === 'ArrowRight') show(index + 1);
    else if (e.key === 'Home') show(0);
    else if (e.key === 'End') show(last);
    else return;
    e.preventDefault();
  };
  plot.addEventListener('reset-price', clear);
}

function overviewPlot(points, days) {
  if (points.length < 2) return '<p>표시할 가격 자료가 부족합니다.</p>';
  const values = points.map(p => p.v);
  const low = Math.min(...values), high = Math.max(...values);
  const step = Math.max(1, Math.ceil((high - low) / 4));
  const base = low - (step * 4 - (high - low)) / 2;
  const ticks = [0, 1, 2, 3, 4];
  const coords = points.map(({ v }, i) => [600 * i / (points.length - 1), 180 - 45 * (v - base) / step]);
  const line = coords.map(pair => pair.join(',')).join(' ');
  const labels = (points.length < 5 ? [0, 4] : ticks).map(i => {
    const date = points[Math.round(i * (points.length - 1) / 4)].date;
    return `<span>${days > 365 ? date.slice(0, 7) : date.slice(5).replace('-', '/')}</span>`;
  }).join('');
  return `<div class="plot" tabindex="0" role="slider" aria-label="날짜별 시세, 방향키로 이동, Enter로 고정, Esc로 해제" aria-valuemin="0" aria-valuemax="${points.length - 1}" aria-valuenow="${points.length - 1}" aria-valuetext="${pointLabel(points.at(-1))} $${fmt(points.at(-1).v)}">
    ${ticks.map(i => `<div class="gridline" style="top:${i*25}%"><span>$${fmtInt(base + (4-i)*step)}</span></div>`).join('')}
    <svg viewBox="0 0 600 180" preserveAspectRatio="none">
      <defs><linearGradient id="wash" x2="0" y2="1"><stop stop-color="#96a9bf" stop-opacity=".4"/><stop offset="1" stop-color="#96a9bf" stop-opacity="0"/></linearGradient></defs>
      <polygon points="0,180 ${line} 600,180" fill="url(#wash)"/>
      <polyline points="${line}" stroke="#869cb6" stroke-width="2.5" vector-effect="non-scaling-stroke" stroke-linejoin="round" fill="none"/>
      ${settlementDots(points, coords)}
    </svg>
    <div class="dates">${labels}</div><div class="cursor" hidden><div class="price-tip"></div></div>
  </div>`;
}

function bindOverview(app, manifest, metals, minors, news, tweaks) {
  const board = app.querySelector('.overview');
  const focus = board.querySelector('.focus');
  const cards = board.querySelector('.cards');
  const feed = board.querySelector('.feed');
  const metadata = { ...METALS, ...MINOR_METALS };
  let selected = METAL_ORDER.find(m => metals[m].data.length) || METAL_ORDER[0];
  let days = 30;
  let related = false;
  let request = 0;

  function refreshNews() {
    board.classList.toggle('no-news', !tweaks.showNews);
    app.querySelector('#news-bell').hidden = !tweaks.showNews;
    const filtered = filterForMetal(news, related ? selected : null, tweaks);
    feed.innerHTML = `<div class="split"><div><strong>시장 뉴스</strong><small>Market Bulletin</small></div>
      <div class="switch"><button data-related="0" aria-pressed="${!related}">전체</button><button data-related="1" aria-pressed="${related}">${METALS[selected].symbol} + 거시</button></div></div>
      <div class="stories">${filtered.slice(0, 6).map(n => `<a href="${esc(n.url)}" target="_blank" rel="noopener">
        <small>${esc(n.date)} · ${esc(n.metals.map(m => metadata[m]?.name_ko || m).join(' · ') || '거시경제')}</small>${esc(n.title)}</a>`).join('') || '표시할 뉴스가 없습니다.'}</div>
      <button class="more">뉴스 더 보기 &nbsp; →</button>`;
  }

  function renderCards() {
    cards.innerHTML = Object.keys(metadata).filter(m => m !== selected).map(m => {
      const meta = metadata[m];
      const rows = (metals[m] || minors[m]).data;
      const region = meta.benchmark || 'fob_china';
      const close = rows[0]?.[region], prev = rows[1]?.[region];
      const q = metals[m] ? quote(rows[0]) : { close, prev_close: prev, change: close != null && prev != null ? close - prev : null };
      const series = metals[m] ? priceSeries(rows, 20) : minorPriceSeries(rows, region, 20);
      return `<button class="tile" data-select="${m}">
        <strong>${meta.name_ko} <em>${meta.symbol}</em></strong>
        <small>${metals[m] ? 'LME 3M ' + (q.settlement ? '정산' : '종가') : '중국 FOB · ' + (rows[0]?.date || '—')}</small>
        <b>$${fmt(q.close)}</b> ${deltaBadge(q)}
        ${sparkline(series, { width: 100, height: 38, accent: '#94a8bf', strokeWidth: 1.8 })}
      </button>`;
    }).join('');
  }

  async function renderFocus() {
    const id = ++request;
    const meta = METALS[selected];
    let rows = metals[selected].data;
    const latest = rows[0];
    if (!latest) {
      focus.textContent = meta.name_ko + ' 시세를 불러오지 못했습니다.';
      return;
    }
    const q = quote(latest);
    const metrics = [['고가', q.high], ['저가', q.low], ['시가', q.open], ['현물 정산', latest?.settlement.cash], ['재고 (t)', latest?.inventory.current]];
    focus.innerHTML = `<div class="split">
      <button class="detail" data-go="${selected}">${meta.name_ko} (${meta.name_en}) <em>${meta.symbol}</em> ↗</button>
      <div class="ranges"><div class="switch">${[[7,'1W'],[30,'1M'],[90,'3M'],[180,'6M'],[365,'1Y'],[1095,'3Y'],[1825,'5Y'],[Infinity,'전체']].map(([d,label]) =>
        `<button data-days="${d}" aria-pressed="${days === d}">${label}</button>`).join('')}</div>${expandButton()}</div></div>
      <div class="price">$${fmt(q.close)}<small> / t</small> ${deltaBadge(q,true)}</div>
      <small>LME 3M ${q.settlement ? '정산' : '종가'} · USD/t</small>
      <div class="graph"></div>
      <div class="metrics">${metrics.map(([label,v],i) => `<span>${label} <b>${v == null ? '—' : i === 4 ? fmtInt(v) : '$'+fmt(v)}</b></span>`).join('')}</div>`;
    const graph = focus.querySelector('.graph');
    focus.querySelector('.expand').onclick = () => app.querySelector(`[data-expand="${selected}"]`)?.click();
    if (days > 90) {
      graph.textContent = '시계열 불러오는 중…';
      const full = await loadFullSeries(selected, manifest);
      if (request !== id) return;
      if (full.missing.length) {
        graph.textContent = '일부 연도 자료를 불러오지 못했습니다. 기간을 다시 선택해 주세요.';
        return;
      }
      rows = full.data;
    }
    const points = overviewSeries(rows, days);
    graph.innerHTML = overviewPlot(points, days);
    bindInspection(graph.querySelector('.plot'), points, rows);
  }

  const finder = app.querySelector('.finder');
  const input = finder.querySelector('input');
  const results = finder.querySelector('.results');
  function search() {
    const term = input.value.trim().toLowerCase();
    results.hidden = !term;
    if (!term) return;
    const matches = Object.entries(metadata).filter(([,m]) => [m.symbol,m.name_ko,m.name_en].join(' ').toLowerCase().includes(term));
    const articles = tweaks.showNews ? filterForMetal(news, null, tweaks).filter(n => n.title?.toLowerCase().includes(term)).slice(0,5) : [];
    results.innerHTML = matches.map(([m,meta]) => `<button data-go="${m}">${meta.symbol} · ${meta.name_ko}</button>`).join('') +
      articles.map(n => `<a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a>`).join('') || '검색 결과 없음';
  }
  input.oninput = input.onfocus = search;
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      input.focus();
    }
    if (e.key === 'Escape') results.hidden = true;
    if (e.key === 'Enter' && e.target === input && !results.hidden) results.querySelector('button,a')?.click();
  });
  app.addEventListener('click', e => {
    if (e.target !== input) results.hidden = true;
    const btn = e.target.closest('button');
    if (!btn) return;
    const { go, select, days: range, related: filter } = btn.dataset;
    if (go || minors[select]) app.querySelector(`.nav-pill[data-metal="${go || select}"]`)?.click();
    else if (select) {
      selected = select;
      renderCards();
      renderFocus();
      refreshNews();
      board.scrollTop = 0;
    } else if (range) {
      days = Number(range);
      renderFocus();
    } else if (filter) {
      related = filter === '1';
      refreshNews();
    }
  });
  renderCards();
  renderFocus();
  refreshNews();
  return {
    refreshNews,
    refreshSearch: () => { if (!results.hidden) search(); },
    filter: () => related ? selected : null,
  };
}

// --- Expanded chart overlay ---
// opts.markers: [{date, kind:'news'|'event', sentiment, title, url, eventType, magnitude}]
function openChart(label, series, opts = {}) {
  const ccy = opts.ccy || '$';
  const fmtCcy = (n, d) => (n == null || isNaN(n)) ? '—' : ccy + fmt(n, d);
  const fmtCcySigned = (n, d) => {
    if (n == null || isNaN(n)) return '—';
    const s = ccy + fmt(Math.abs(n), d);
    if (n > 0) return '+' + s;
    if (n < 0) return '−' + s;
    return s;
  };

  const W = Math.max(340, Math.round(window.innerWidth * .9) - 32);
  const H = Math.max(200, Math.round(window.innerHeight * .9) - 160);
  const padL = W > 600 ? 80 : 56, padR = 12, padT = 16, padB = 28;
  if (!series || series.length < 2) return null;
  const vals = series.map(p => p.v);
  const min = Math.min(...vals), max = Math.max(...vals);
  const range = max - min || 1;
  const innerW = W - padL - padR, innerH = H - padT - padB;
  const step = innerW / (series.length - 1);
  const pts = series.map((p, i) => [padL + i * step, padT + innerH - ((p.v - min) / range) * innerH]);
  const dLine = pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join(' ');
  const dArea = dLine + ` L ${pts[pts.length-1][0].toFixed(2)} ${(padT+innerH).toFixed(2)} L ${pts[0][0].toFixed(2)} ${(padT+innerH).toFixed(2)} Z`;
  const trending = vals[vals.length - 1] >= vals[0];
  const stroke = trending ? 'var(--up)' : 'var(--down)';
  const ticks = Array.from({ length: 5 }, (_, i) => max - (max - min) * i / 4);
  const dates = series.map(p => p.date);

  const latest = series[series.length - 1];
  // "vs 최신" semantics: how much has price moved from the hovered date to now.
  // Default (no hover): use the previous day → daily change.
  const defaultRef = series.length >= 2 ? series[series.length - 2] : latest;
  const initDelta = latest.v - defaultRef.v;
  const initDeltaPct = defaultRef.v ? (initDelta / defaultRef.v * 100) : 0;

  const overlay = document.createElement('div');
  overlay.className = 'chart-overlay';
  overlay.setAttribute('role', 'dialog');
  overlay.innerHTML = `
    <div class="chart-overlay__backdrop"></div>
    <div class="chart-overlay__panel">
      <div class="chart-overlay__head">
        <div>
          <div class="chart-overlay__title">${esc(label)}</div>
          <div class="chart-overlay__sub">${esc(dates[0])} → ${esc(dates[dates.length-1])} · ${dates.length}일${series.some(p => p.settlement) ? " · 🟠 3M 정산" : ""}</div>
        </div>
        <button class="chart-overlay__close" aria-label="close">✕</button>
      </div>
      <div class="chart-overlay__readout">
        <div><div class="lbl"><span data-readout="date">${esc(pointLabel(defaultRef))} → ${esc(pointLabel(latest))}</span></div><div class="val mono" data-readout="val">${fmtCcy(defaultRef.v)} → ${fmtCcy(latest.v)}</div></div>
        <div><div class="lbl"><span data-readout="dlbl">최신까지 변동 · vs latest</span></div><div class="val mono ${dirClass(initDelta)}" data-readout="delta">${fmtCcySigned(initDelta)} <span class="muted">(${fmtSigned(initDeltaPct, 2)}%)</span></div></div>
      </div>
      <svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" style="touch-action:none" preserveAspectRatio="none">
        <defs><linearGradient id="exp-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${stroke}" stop-opacity="0.22"/><stop offset="100%" stop-color="${stroke}" stop-opacity="0"/>
        </linearGradient></defs>
        ${ticks.map((t, i) => {
          const y = padT + (H - padT - padB) * (i / (ticks.length - 1));
          return `<g><line x1="${padL}" x2="${W-padR}" y1="${y}" y2="${y}" stroke="var(--border)" stroke-dasharray="2 3"/>
            <text x="${padL-6}" y="${y+3}" text-anchor="end" class="chart-tick">${ccy}${fmt(t, t > 1000 ? 0 : 2)}</text></g>`;
        }).join('')}
        <path d="${dArea}" fill="url(#exp-fill)"/>
        <path d="${dLine}" fill="none" stroke="${stroke}" stroke-width="1.5"/>
        ${settlementDots(series, pts)}
        ${(() => {
          if (!opts.markers || !opts.markers.length) return '';
          const dateToIdx = new Map();
          for (let i = 0; i < series.length; i++) dateToIdx.set(series[i].date, i);
          return opts.markers.map((mk, idx) => {
            const i = dateToIdx.get(mk.date);
            if (i == null) return '';
            const x = pts[i][0];
            const color = mk.kind === 'news'
              ? (mk.sentiment > 0 ? 'var(--up)' : mk.sentiment < 0 ? 'var(--down)' : 'var(--accent)')
              : 'var(--accent)';
            return `<g class="chart-mk" data-mk-idx="${idx}" style="cursor:pointer">
              <line x1="${x}" x2="${x}" y1="${padT}" y2="${H-padB}" stroke="${color}" stroke-width="1.5" stroke-opacity="0.55" stroke-dasharray="3 2"/>
              <circle cx="${x}" cy="${padT+4}" r="3.5" fill="${color}"/>
            </g>`;
          }).join('');
        })()}
        <g data-hover pointer-events="none" style="display:none">
          <line data-hover-line x1="0" x2="0" y1="${padT}" y2="${H-padB}" stroke="${stroke}" stroke-opacity="0.5" stroke-dasharray="2 3"/>
          <circle data-hover-dot cx="0" cy="0" r="4" fill="${stroke}" stroke="var(--bg-1)" stroke-width="1.5"/>
        </g>
        ${Array.from({ length: W > 700 ? 5 : 1 }, (_, i) => {
          const fraction = (i + 1) / (W > 700 ? 6 : 2);
          const date = dates[Math.round(fraction * (dates.length - 1))];
          return `<text x="${padL + fraction * innerW}" y="${H-8}" text-anchor="middle" class="chart-tick">${esc(date)}</text>`;
        }).join('')}
        <text x="${padL}" y="${H-8}" class="chart-tick">${esc(dates[0])}</text>
        <text x="${W-padR}" y="${H-8}" text-anchor="end" class="chart-tick">${esc(dates[dates.length-1])}</text>
      </svg>
    </div>`;

  const close = () => overlay.remove();
  overlay.querySelector('.chart-overlay__backdrop').addEventListener('click', close);
  overlay.querySelector('.chart-overlay__close').addEventListener('click', close);

  const svg = overlay.querySelector('svg');
  const readoutDate = overlay.querySelector('[data-readout="date"]');
  const readoutVal = overlay.querySelector('[data-readout="val"]');
  const readoutDlbl = overlay.querySelector('[data-readout="dlbl"]');
  const readoutDelta = overlay.querySelector('[data-readout="delta"]');
  const hoverGroup = overlay.querySelector('[data-hover]');
  const hoverLine = overlay.querySelector('[data-hover-line]');
  const hoverDot = overlay.querySelector('[data-hover-dot]');
  function onMove(e) {
    e.preventDefault();
    const rect = svg.getBoundingClientRect();
    const cx = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
    const x = cx * (W / rect.width);
    const best = Math.min(pts.length - 1, Math.max(0, Math.round((x - padL) / step)));
    const p = series[best];
    const [px, py] = pts[best];
    const d = latest.v - p.v;
    const dPct = p.v ? (d / p.v * 100) : 0;
    readoutDate.textContent = `${pointLabel(p)} → ${pointLabel(latest)}`;
    readoutVal.textContent = `${fmtCcy(p.v)} → ${fmtCcy(latest.v)}`;
    readoutDlbl.textContent = '이 날 → 최신';
    readoutDelta.classList.remove('up', 'down', 'flat');
    readoutDelta.classList.add(dirClass(d));
    readoutDelta.innerHTML = `${fmtCcySigned(d)} <span class="muted">(${fmtSigned(dPct, 2)}%)</span>`;
    hoverGroup.style.display = '';
    hoverLine.setAttribute('x1', px);
    hoverLine.setAttribute('x2', px);
    hoverDot.setAttribute('cx', px);
    hoverDot.setAttribute('cy', py);
  }
  function onLeave() {
    hoverGroup.style.display = 'none';
    readoutDate.textContent = `${pointLabel(defaultRef)} → ${pointLabel(latest)}`;
    readoutVal.textContent = `${fmtCcy(defaultRef.v)} → ${fmtCcy(latest.v)}`;
    readoutDlbl.textContent = '최신까지 변동 · vs latest';
    readoutDelta.classList.remove('up', 'down', 'flat');
    readoutDelta.classList.add(dirClass(initDelta));
    readoutDelta.innerHTML = `${fmtCcySigned(initDelta)} <span class="muted">(${fmtSigned(initDeltaPct, 2)}%)</span>`;
  }
  svg.addEventListener('mousemove', onMove);
  svg.addEventListener('mouseleave', onLeave);
  svg.addEventListener('touchstart', onMove, { passive: false });
  svg.addEventListener('touchmove', onMove, { passive: false });
  svg.addEventListener('touchend', onLeave);

  // Marker click → popover
  if (opts.markers && opts.markers.length) {
    overlay.querySelectorAll('.chart-mk').forEach(g => {
      g.addEventListener('click', (e) => {
        e.stopPropagation();
        const idx = parseInt(g.dataset.mkIdx, 10);
        const mk = opts.markers[idx];
        if (!mk) return;
        const existing = overlay.querySelector('.chart-mk-pop');
        if (existing) existing.remove();
        const pop = document.createElement('div');
        pop.className = 'chart-mk-pop';
        const sentLbl = mk.kind === 'news'
          ? (mk.sentiment > 0 ? '↑ 상승' : mk.sentiment < 0 ? '↓ 하락' : '· 중립')
          : `${mk.type || 'event'} ${mk.magnitude != null ? '· ' + Math.round(mk.magnitude).toLocaleString() + 't' : ''}`;
        pop.innerHTML = `<div class="chart-mk-pop__head mono">${esc(mk.date)} · ${esc(sentLbl)}</div>
          <div class="chart-mk-pop__title">${esc(mk.title || '')}</div>
          ${mk.url ? `<a class="chart-mk-pop__link" href="${esc(mk.url)}" target="_blank" rel="noopener">원문 보기 →</a>` : ''}
          <button class="chart-mk-pop__close" aria-label="close">✕</button>`;
        overlay.querySelector('.chart-overlay__panel').appendChild(pop);
        pop.querySelector('.chart-mk-pop__close').addEventListener('click', () => pop.remove());
      });
    });
  }

  document.body.appendChild(overlay);
  overlay.querySelector('.chart-overlay__close').focus({ preventScroll: true });
  return overlay;
}

// --- Loaders ---
const yearCache = {}; // {metal}__{year} → entries[] (nested)

async function loadLatest(metal) {
  const url = `${DATA_BASE}/series/${metal}/latest.parquet`;
  const rows = await loadParquet(url);
  return rows.map(unflatten).sort((a, b) => (a.date < b.date ? 1 : -1));
}

async function loadYear(metal, year) {
  const key = `${metal}__${year}`;
  if (yearCache[key]) return yearCache[key];
  const url = `${DATA_BASE}/series/${metal}/${year}.parquet`;
  try {
    const rows = await loadParquet(url);
    const entries = rows.map(unflatten).sort((a, b) => (a.date < b.date ? 1 : -1));
    if (entries.length) yearCache[key] = entries;
    return entries;
  } catch {
    return null;
  }
}

async function loadFullSeries(metal, manifest) {
  const years = (manifest?.metals?.[metal]?.years || []).slice().sort((a, b) => b - a);

  const chunks = await Promise.all(years.map(y => loadYear(metal, y)));
  // Each annual chunk and the requested years are already newest first.
  const data = chunks.filter(Boolean).flat();
  return { data, missing: years.filter((_, i) => !chunks[i]?.length) };
}

function unpackPrices({ latest, history }) {
  const columns = Object.entries(history);
  return [unflatten(latest), ...history.date.map((_, i) =>
    unflatten(Object.fromEntries(columns.map(([key, values]) => [key, values[i]]))))];
}

async function loadAll(snapshot) {
  const manifest = snapshot?.manifest ?? await fetch(`${DATA_BASE}/manifest.json`, { cache: 'no-cache' }).then(r => r.json());
  CACHE_BUST = manifest.last_updated || '';
  METALS = manifest.metals;
  METAL_ORDER = Object.keys(METALS);
  MINOR_METALS = manifest.minor_metals || {};
  MINOR_ORDER = Object.keys(MINOR_METALS);

  async function series(metadata, load) {
    return Object.fromEntries(await Promise.all(Object.entries(metadata).map(async ([metal, meta]) => {
      let data;
      if (snapshot) {
        const rows = snapshot.prices[metal];
        data = METALS[metal] ? unpackPrices(rows) : rows;
      } else {
        data = await load(metal).catch(err => { console.warn(metal, err); return []; });
      }
      return [metal, { metal, symbol: meta.symbol, unit: meta.unit, data }];
    })));
  }
  const [metals, minors] = await Promise.all([
    series(METALS, loadLatest), series(MINOR_METALS, loadMinorLatest),
  ]);
  return { manifest, metals, minors };
}

async function fetchFeed(manifest, bundled) {
  if (bundled) {
    try {
      const response = await fetch(`${DATA_BASE}/feed.json`, { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
      if (!response.ok) throw new Error('Feed HTTP ' + response.status);
      const feed = await response.json();
      if (!Array.isArray(feed.news) || !feed.news.length || !Array.isArray(feed.events)) throw new Error('Invalid feed');
      return feed;
    } catch (error) {
      console.warn('Using archived feed', error);
    }
  }
  return readFeed(manifest);
}

async function init() {
  const tweaks = loadTweaks();
  const seed = document.getElementById('snapshot');
  const snapshot = seed && JSON.parse(seed.textContent);
  seed?.remove();
  const { manifest, metals, minors } = await loadAll(snapshot);
  const news = snapshot?.preview || [];
  const events = [];
  let complete = false;
  let pending;

  const root = document.getElementById('root');
  const latest0 = metals.copper?.data?.[0];
  const latestDate = manifest?.last_updated || latest0?.date;
  const krw = latest0?.krw || {};
  const seenAt = lastSeenAt();
  const unseen = snapshot && !seenAt ? snapshot.newsCount : unseenCount(news, seenAt);
  let currentMetal = 'overview';

  root.outerHTML = `<div class="app" id="root" data-density="compact" data-lang="ko" data-accent="muted">
    ${renderHeader(latestDate, krw.rate, krw.source, unseen)}
    <nav class="app__nav nav--pricepct">
      <div class="identity"><b>MB</b><div>Metal Bulletin<small>Market Intelligence</small></div></div>
      <button class="nav-pill is-active" data-metal="overview"><svg width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M2 2h5v5H2zM11 2h5v5h-5zM2 11h5v5H2zM11 11h5v5h-5z"/></svg>시장 개요</button>${renderNav(metals, minors)}</nav>
    <div class="app__scroller">
      <section class="metal-section overview" data-metal="overview">
        <main><div class="focus"></div><div class="cards"></div></main>
        <aside class="feed"></aside>
      </section>
      ${METAL_ORDER.map(m => renderMetalSection(m, metals[m])).join('')}
      ${MINOR_ORDER.map(m => renderMinorMetalSection(m, minors[m], MINOR_METALS[m])).join('')}
      <footer class="app__footer">
        <div class="mono">END · 데이터 끝</div>
        <div class="lbl">Source: NH선물 · LME · SHFE · BOK · KOMIS / Asian Metal (Sb) · 철강금속신문 (RSS) · 마감 기준</div>
        <div class="lbl">Format: Apache Parquet · ${manifest?.total_days || '—'}일 · ${manifest?.years?.[0] || '—'}~${manifest?.years?.[manifest.years.length - 1] || '—'}</div>
      </footer>
    </div>

    ${renderTweaksPanel(tweaks)}
  </div>`;

  const app = document.getElementById('root');
  const sb = MINOR_METALS.antimony || {};
  const region = sb.benchmark || 'fob_china';
  const exportMetals = {
    ...METALS,
    antimony: { ...sb, name_ko: '안티몬 Sb · ' + REGION_LABEL[region].ko },
  };
  bindExcel(app, exportMetals, latestDate, async (metal, year) => {
    if (metal !== 'antimony') return loadYear(metal, year);
    const rows = await loadParquet(`${DATA_BASE}/series/${sb.series_dir || metal}/${year}.parquet?asof=${sb.latest_date}`);
    return rows.map(row => ({ date: row.date, settlement: { cash: num(row[region]) } }));
  }, manifest.cash_revision
    ? () => loadParquet(`${DATA_BASE}/cash.parquet?rev=${manifest.cash_revision}`)
    : null, manifest.lme_cash_gaps);
  const scroller = app.querySelector('.app__scroller');
  const nav = app.querySelector('.app__nav');

  const overview = bindOverview(app, manifest, metals, minors, news, tweaks);
  for (const [metal, ts] of Object.entries({ ...metals, ...minors })) {
    const plot = scroller.querySelector(`.metal-section[data-metal="${metal}"] .plot`);
    const points = metals[metal] ? priceSeries(ts.data)
      : minorPriceSeries(ts.data, MINOR_METALS[metal].benchmark || 'fob_china');
    bindInspection(plot, points, ts.data);
  }
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const overlay = document.querySelector('.chart-overlay');
    if (overlay) overlay.remove();
    else app.querySelectorAll('.plot').forEach(p => p.dispatchEvent(new Event('reset-price')));
  });
  bindLongPress(app);

  const refreshBell = () => {
    app.querySelector('#news-bell').outerHTML = renderBell(unseenCount(news, lastSeenAt()));
  };

  let drawer, drawerMetal;
  const rerenderDrawer = (opening = false) => {
    const old = app.querySelector('#news-drawer');
    if (!opening && !old?.classList.contains('is-open')) return;
    old?.remove();
    app.querySelector('#news-drawer-backdrop')?.remove();
    if (!tweaks.showNews) return;
    const seen = lastSeenAt();
    app.insertAdjacentHTML('beforeend', renderDrawer(news, drawerMetal, tweaks, seen));
    drawer = bindDrawer(app, news, drawerMetal, tweaks, seen);
    drawer.open();
    if (complete) {
      markSeen();
      refreshBell();
    } else {
      app.querySelector('.news-drawer__sub').textContent += ' · 최근 기사 미리보기';
    }
  };

  app.addEventListener('click', event => {
    if (!event.target.closest('#news-bell, .more')) return;
    if (!complete) refreshFeed();
    drawerMetal = currentMetal === 'overview' ? overview.filter() : currentMetal;
    if (app.querySelector('#news-drawer.is-open')) drawer.close();
    else rerenderDrawer(true);
  });
  bindTweaks(app, tweaks, () => { overview.refreshNews(); rerenderDrawer(); });

  nav.querySelectorAll('.nav-pill').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.metal;
      const sec = scroller.querySelector(`.metal-section[data-metal="${m}"]`);
      sec?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });

  const sections = scroller.querySelectorAll('.metal-section');
  const obs = new IntersectionObserver(entries => {
    entries.forEach(e => {
      if (e.isIntersecting) {
        e.target.classList.add('is-entering');
        if (e.intersectionRatio > 0.6) {
          const m = e.target.dataset.metal;
          if (m && m !== currentMetal) {
            currentMetal = m;
            drawerMetal = m === 'overview' ? overview.filter() : m;
            nav.querySelectorAll('.nav-pill').forEach(b => b.classList.toggle('is-active', b.dataset.metal === m));
            const activePill = nav.querySelector(`.nav-pill[data-metal="${m}"]`);
            activePill?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
            rerenderDrawer();  // 활성 metal 바뀌면 drawer 필터 업데이트
          }
        }
      }
    });
  }, { root: scroller, threshold: [0, 0.6, 1] });
  sections.forEach(s => obs.observe(s));

  // Hero expand → chart overlay with markers (LME 6종)
  // Request token: each click owns a unique overlay; async load only swaps if its own overlay is still mounted.
  let chartReqId = 0;
  app.querySelectorAll('[data-expand]').forEach(el => {
    el.addEventListener('click', async () => {
      const m = el.dataset.expand;
      const latestData = metals[m]?.data;
      if (!latestData?.length) return;
      const reqId = ++chartReqId;
      const quickSeries = priceSeries(latestData);
      const title = `${METALS[m].name_ko} · ${METALS[m].symbol} 3M`;
      const dates = quickSeries.map(p => p.date);
      const markers = chartMarkersFor(m, dates, news, events, tweaks);
      const overlay = openChart(title, quickSeries, { markers });
      if (overlay) overlay.dataset.reqId = String(reqId);
      const years = manifest?.metals?.[m]?.years || [];
      if (years.length) {
        const { data: full, missing } = await loadFullSeries(m, manifest);
        const cur = document.querySelector('.chart-overlay');
        if (missing.length && overlay?.isConnected) {
          overlay.querySelector('.chart-overlay__sub').textContent += ' · 일부 연도 누락 ' + missing.join(', ');
          return;
        }
        if (full.length > latestData.length && cur && cur.dataset.reqId === String(reqId)) {
          const fullSeries = priceSeries(full, full.length);
          const fullDates = fullSeries.map(p => p.date);
          function showFull(previous) {
            const markers = chartMarkersFor(m, fullDates, news, events, tweaks);
            previous.remove();
            return openChart(title + ' · 전체', fullSeries, { markers });
          }
          const next = showFull(cur);
          if (next && !complete) {
            await refreshFeed();
            if (complete && next.isConnected) showFull(next);
          }
        }
      }
    });
  });

  // Minor metal expand (Sb)
  app.querySelectorAll('[data-expand-minor]').forEach(el => {
    el.addEventListener('click', async () => {
      const m = el.dataset.expandMinor;
      const data = minors[m]?.data;
      if (!data?.length) return;
      const meta = MINOR_METALS[m];
      const region = meta.benchmark || 'fob_china';
      const series = minorPriceSeries(data, region, data.length);
      const title = `${meta.name_ko} · ${meta.symbol} ${REGION_LABEL[region].en}`;
      const overlay = openChart(title, series);
      if (!overlay || !meta.series_dir || !meta.years?.length) return;
      try {
        const years = await Promise.all(meta.years.map(y =>
          loadParquet(`${DATA_BASE}/series/${meta.series_dir}/${y}.parquet?asof=${meta.latest_date}`)
        ));
        const rows = years.flat().sort((a, b) => b.date.localeCompare(a.date));
        const full = minorPriceSeries(rows, region, rows.length);
        if (overlay.isConnected && full.length > series.length) {
          overlay.remove();
          openChart(title + ' · 전체', full);
        }
      } catch (err) {
        if (overlay.isConnected) overlay.querySelector('.chart-overlay__sub').textContent += ' · 최근 자료만 표시';
        console.warn('Sb archive unavailable', err);
      }
    });
  });

  function refreshFeed() {
    if (pending) return pending;
    pending = fetchFeed(manifest, !!snapshot).then(fresh => {
      events.splice(0, events.length, ...fresh.events);
      if (complete && JSON.stringify(fresh.news) === JSON.stringify(news)) return;
      news.splice(0, news.length, ...fresh.news);
      complete = true;
      refreshBell();
      overview.refreshNews();
      overview.refreshSearch();
      rerenderDrawer();
    }).catch(error => console.warn('Feed unavailable', error))
      .finally(() => { pending = null; });
    return pending;
  }

  requestAnimationFrame(() => requestAnimationFrame(refreshFeed));
  setInterval(refreshFeed, newsConstants.POLL_MS);
}

init().catch(err => {
  console.error(err);
  document.getElementById('root').innerHTML = `<pre style="color:#c87a6a;padding:20px">${esc(err.message || err)}</pre>`;
});
