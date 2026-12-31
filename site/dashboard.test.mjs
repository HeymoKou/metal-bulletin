import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';

// Run the browser modules offline, excluding remote imports and DOM bootstrap.
async function source(name) {
  const js = await readFile(new URL(name, import.meta.url), 'utf8');
  return js.replace(/import \{[^}]+\} from .*?;/g, '').replace(/^export /gm, '').split('init().catch')[0];
}

const context = vm.createContext({ console });
vm.runInContext(await source('news.js'), context);
vm.runInContext(await source('app.js') + `
  METALS = { copper: { symbol: 'Cu', monthly_6m: [{ month: '2025-12', cash: 1234 }] } };
  METAL_ORDER = ['copper'];
`, context);

test('3M settlement fallback never borrows Cash or its change', () => {
  const row = context.unflatten({ date: '2026-01-02', lme_cash_close: 999, lme_cash_change: 33,
    lme_cash_high: 888, sett_3m: 777, sett_prev_mavg_cash: 555 });
  const series = context.priceSeries([row]);
  assert.equal(series[0].v, 777);
  assert.match(context.pointLabel(series[0]), /정산/);
  const hero = context.renderHero('copper', row, series);
  assert.match(hero, /3M 정산/);
  assert.doesNotMatch(hero, /999|888|33\.00/);
  const metals = { copper: { data: [row] } };
  assert.match(context.renderNav(metals, {}), /3M 정산/);
  const section = context.renderMetalSection('copper', metals.copper);
  assert.match(section, /1,234/);
  assert.doesNotMatch(section, /555/);
  row.lme['3m'].close = 700;
  assert.equal(context.quote(row).close, 700);
});

test('publication date controls markers and first seen controls unread', () => {
  const date = '2026-01-01';
  const item = { date, fetchedAt: '2026-01-02T12:01:00Z', confidence: 1 };
  assert.equal(context.unseenCount([item], '2026-01-02T12:00:00Z'), 1);
  assert.equal(context.unseenCount([item], item.fetchedAt), 0);
  const events = [4999, -5000].map(magnitude => ({ date, magnitude, metal: 'tin', type: 'lme_stock' }));
  const markers = context.chartMarkersFor('tin', [date], [item], events, { bigMoveTons: 5000 });
  assert.equal(markers.length, 2);
  assert.equal(markers[1].magnitude, -5000);
  const drawer = context.renderDrawer(Array(51).fill(item), null, {}, '');
  assert.equal(drawer.match(/class="news-row /g).length, 50);
  assert.match(drawer, /더 보기/);
});

test('overview windows use the latest trading date and preserve settlement flags', () => {
  const rows = ['2026-12-30', '2026-12-23', '2026-12-22'].map((date, i) =>
    context.unflatten({ date, sett_3m: 100 + i, lme_cash_close: 888 }));
  const points = context.overviewSeries(rows, 7);
  assert.equal(points.length, 2);
  assert.equal(points[0].v, 101);
  assert.equal(points[1].settlement, true);
  assert.equal(context.overviewSeries(rows, Infinity).length, 3);
  assert.doesNotMatch(context.overviewPlot(points, 7), /NaN|Infinity/);
  assert.equal(context.deltaBadge(context.quote(rows[0])), '');
  assert.match(context.deltaBadge({ change: -2, prev_close: 200 }), /−1.00%/);
});

test('price tips describe the selected quote and omit unavailable fields', () => {
  const row = context.unflatten({ date: '2026-12-14', sett_3m: 777, lme_cash_close: 999,
    inv_current: 0, lme_cash_change: 33, lme_cash_high: 888 });
  const tip = context.priceTip(context.priceSeries([row])[0], row, true);
  assert.match(tip, /2026-12-14 · 고정/);
  assert.match(tip, /3M 정산/);
  assert.match(tip, /0 t/);
  assert.doesNotMatch(tip, /999|888|전일 대비|고가|저가/);
  Object.assign(row.lme['3m'], { close: 101, change: 1, prev_close: 100, high: 110, low: 90 });
  const close = context.priceTip(context.priceSeries([row])[0], row, false);
  assert.match(close, /3M 종가/);
  assert.match(close, /\+1.00%/);
  assert.match(close, /110.00/);
  assert.doesNotMatch(close, /고정|정산/);
});

test('embedded quotes preserve inspection data, inventory and settlement fallback', () => {
  const latest = { date: '2027-01-04', lme_3m_close: 200, sett_cash: 185, krw_rate: 1400 };
  const history = {
    date: ['2026-12-31', '2026-12-30'],
    lme_3m_close: [null, 181], sett_3m: [190, 187], inv_current: [0, 12345],
    lme_3m_high: [null, 195], lme_3m_low: [null, 175],
    lme_3m_change: [null, 1], lme_3m_prev: [null, 180],
  };
  const rows = context.unpackPrices({ latest, history });
  assert.deepEqual(rows[0], context.unflatten(latest));
  const points = context.priceSeries(rows);
  assert.equal(points[1].v, 190);
  assert.equal(points[1].settlement, true);
  assert.equal(points[0].v, 181);
  assert.equal(context.invSeries(rows)[1].v, 0);
  const tip = context.priceTip(points[0], rows[2], false);
  for (const item of ['195.00', '175.00', '12,345', '+0.56%']) assert.ok(tip.includes(item));
});

test('feed only loads published years and preserves news ordering', async () => {
  const paths = [];
  const feed = await context.readFeed({
    news: { available_years: [2024, 2026, 2025] }, events: { available_years: [2026] },
  }, async path => {
    paths.push(path);
    return [{ date: path.slice(-12, -8) + '-03-15', title: 'sample' }];
  });
  assert.deepEqual(paths.sort(), ['events/2026.parquet', 'news/2025.parquet', 'news/2026.parquet']);
  assert.equal(feed.news[0].date, '2026-03-15');
  assert.equal(feed.events.length, 1);
});
