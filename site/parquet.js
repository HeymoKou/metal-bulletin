// Source checkouts use the CDN. The Pages build resolves these to locked npm packages.
import { parquetReadObjects } from 'https://cdn.jsdelivr.net/npm/hyparquet@1.25.6/+esm';
import { compressors } from 'https://cdn.jsdelivr.net/npm/hyparquet-compressors@1.1.1/+esm';

export function decode(file) {
  return parquetReadObjects({ file, compressors });
}
