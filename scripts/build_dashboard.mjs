// Build a self-contained first view from the same files shipped to Pages.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build, transform } from 'esbuild';
import { parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import { readFeed } from '../site/news.js';

const root = process.argv[2];
const data = join(root, 'data');
const manifest = JSON.parse(await readFile(join(data, 'manifest.json')));
async function readRows(path) {
  const buf = await readFile(join(data, path));
  const file = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return parquetReadObjects({ file, compressors });
}

const prices = {};
for (const [key, meta] of Object.entries({ ...manifest.metals, ...manifest.minor_metals })) {
  const rows = await readRows(`series/${meta.series_dir || key}/latest.parquet`);
  rows.sort((a, b) => b.date.localeCompare(a.date));
  assert.equal(rows[0].date, meta.latest_date || manifest.last_updated, key);
  // The latest row drives the detail section. Older quotes drive lines and inspection tips.
  if (!manifest.metals[key]) {
    prices[key] = rows.map(row => ({ date: row.date, [meta.benchmark]: row[meta.benchmark], _source: row._source }));
    continue;
  }
  const [latest, ...history] = rows;
  const columns = ['date', 'lme_3m_close', 'lme_3m_change', 'lme_3m_prev', 'lme_3m_high', 'lme_3m_low', 'inv_current'];
  if (history.some(row => row.lme_3m_close == null)) columns.push('sett_3m');
  prices[key] = { latest, history: Object.fromEntries(columns.map(k => [k, history.map(row => row[k])])) };
}

function json(value) {
  return JSON.stringify(value, (_, v) => {
    if (typeof v !== 'bigint') return v;
    assert(Number.isSafeInteger(Number(v)));
    return Number(v);
  });
}

const feed = await readFeed(manifest, readRows);
await writeFile(join(data, 'feed.json'), json(feed));
const preview = feed.news.slice(0, 12).map(({ titleEn, summary, ...item }) => item);
// Raw-text HTML elements must never contain a literal closing tag from a source article.
const snapshot = json({ manifest, prices, preview, newsCount: feed.news.length }).replaceAll('<', '\\u003c');

const { outputFiles } = await build({
  entryPoints: ['site/app.js'], bundle: true, minify: true, splitting: true,
  format: 'esm', target: 'es2022', outdir: root, write: false, define: { __PAGES__: 'true' },
  plugins: [{
    name: 'locked-parquet',
    setup(builder) {
      builder.onResolve({ filter: /^https:\/\/cdn\.jsdelivr\.net\/npm\/hyparquet/ }, async args => {
        const name = args.path.split('/npm/')[1].split('@')[0];
        return builder.resolve(name, { kind: 'import-statement', resolveDir: args.resolveDir });
      });
    },
  }],
});
const entry = outputFiles.find(file => basename(file.path) === 'app.js');
assert(!entry.text.includes('</script>'));
assert(!/^import\s*[{*'"]/m.test(entry.text), 'Unexpected blocking import');
for (const file of outputFiles) {
  if (file !== entry) await writeFile(file.path, file.contents);
}

const styles = await Promise.all(['style', 'overview'].map(name => readFile(`site/${name}.css`, 'utf8')));
const css = await transform(styles.join('\n'), { loader: 'css', minify: true });
const html = (await readFile('site/index.html', 'utf8'))
  .replace(/  <link rel="stylesheet" href="style.css">\s*<link rel="stylesheet" href="overview.css">/,
    () => `  <style>${css.code}</style>`)
  .replace('<script type="module" src="app.js"></script>',
    () => `<script type="application/json" id="snapshot">${snapshot}</script>\n  <script type="module">${entry.text}</script>`);
assert(html.includes('id="snapshot"') && !html.includes('rel="stylesheet"'));
const bytes = gzipSync(html).length;
console.log('Dashboard gzip bytes:', bytes, 'Feed:', feed.news.length, feed.events.length);
assert(bytes < 48 * 1024, 'First view exceeds 48 KiB compressed');
await writeFile(join(root, 'index.html'), html);
