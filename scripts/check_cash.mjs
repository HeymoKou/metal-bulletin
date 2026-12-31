// Verify the staged Pages export against the original yearly reader before publishing.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { cashRows, exportRows, rangeStart } from '../site/excel.js';

const root = process.argv[2];
const manifest = JSON.parse(await readFile(`${root}/manifest.json`));
const metals = { ...manifest.metals, antimony: manifest.minor_metals.antimony };
const end = manifest.last_updated;
let files, bytes;

async function read(path) {
  const buf = await readFile(`${root}/${path}`);
  files++;
  bytes += buf.length;
  return parquetReadObjects({
    file: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), compressors,
  });
}

async function loadYear(key, year) {
  const info = metals[key];
  const rows = await read(`series/${info.series_dir || key}/${year}.parquet`);
  return rows.sort((a, b) => b.date.localeCompare(a.date)).map(row => ({
    date: row.date, settlement: { cash: row[info.benchmark || 'sett_cash'] },
  }));
}

for (const months of [0, 3, 6, 12]) {
  const start = rangeStart(end, months, metals);
  for (const interval of ['일별', '주별', '월별', '분기별', '연도별']) {
    files = bytes = 0;
    const t0 = performance.now();
    const expected = await cashRows(metals, start, end, interval, loadYear);
    const baseline = [files, bytes, (performance.now() - t0).toFixed(1)];
    files = bytes = 0;
    const t1 = performance.now();
    const actual = await exportRows(metals, start, end, interval,
      () => assert.fail('Unexpected fallback'), () => read('cash.parquet'));
    const elapsed = performance.now() - t1;
    assert.equal(files, 1);
    assert.deepEqual(actual, expected);
    console.log(months || 'all', interval, 'files/bytes/ms', baseline, '→', [files, bytes, elapsed.toFixed(1)]);
  }
}
