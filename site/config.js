// Pages bundles the app at the repository root. Source checkouts serve /site/.
export const DATA_BASE = typeof __PAGES__ !== 'undefined' ? './data' : '../data';

export async function readParquet(url) {
  const [resp, { decode }] = await Promise.all([
    fetch(url, { cache: 'no-cache' }),
    import('./parquet.js'),
  ]);
  if (!resp.ok) throw new Error(`fetch ${url}: ${resp.status}`);
  return decode(await resp.arrayBuffer());
}
