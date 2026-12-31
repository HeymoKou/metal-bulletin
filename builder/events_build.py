"""Rebuild LME stock events from local annual series."""
from __future__ import annotations

import logging
from datetime import datetime
from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq

from parser.news.models import EventItem
from scraper.lme.stocks import fetch_lme_stocks

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
logger = logging.getLogger(__name__)

EVENTS_SCHEMA = pa.schema([
    pa.field("date", pa.date32()),
    pa.field("type", pa.string()),
    pa.field("metal", pa.string()),
    pa.field("magnitude", pa.float32()),
    pa.field("title", pa.string()),
    pa.field("url", pa.string()),
    pa.field("source", pa.string()),
])


def _to_table(items: list[EventItem]) -> pa.Table:
    rows = {f.name: [] for f in EVENTS_SCHEMA}
    for it in items:
        d = it.date if hasattr(it.date, "year") else datetime.fromisoformat(str(it.date)).date()
        rows["date"].append(d)
        rows["type"].append(it.type)
        rows["metal"].append(it.metal)
        rows["magnitude"].append(it.magnitude)
        rows["title"].append(it.title)
        rows["url"].append(it.url)
        rows["source"].append(it.source)
    return pa.Table.from_pydict(rows, schema=EVENTS_SCHEMA)


def build_events_parquet(items: list[EventItem], out_dir: Path, year: int) -> None:
    """Append events, dedupe by (date, type, metal). Last write wins on dup."""
    if not items:
        logger.info("events_build: empty input, no-op")
        return

    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / f"{year}.parquet"
    new_table = _to_table(items)

    if out_file.exists():
        existing = pq.read_table(out_file)
        combined = pa.concat_tables([existing, new_table], promote_options="default")
        df = combined.to_pandas()
        # last-wins (newer fetch overwrites same-day metal stock)
        df = df.drop_duplicates(subset=["date", "type", "metal"], keep="last")
        combined = pa.Table.from_pandas(df, schema=EVENTS_SCHEMA, preserve_index=False)
    else:
        combined = new_table

    pq.write_table(combined, out_file, compression="zstd")
    logger.info("events_build: wrote %d rows to %s", combined.num_rows, out_file)


def main() -> None:
    out_dir = Path("data/events")
    existing = {
        int(path.stem): pq.read_table(path).cast(EVENTS_SCHEMA)
        for path in sorted(out_dir.glob("[0-9][0-9][0-9][0-9].parquet"))
    }
    start = min(
        (day for table in existing.values() for day in table["date"].to_pylist()),
        default=datetime.now().date().replace(month=1, day=1),
    )
    events = fetch_lme_stocks(Path("data/series"), start)
    if not events:
        raise RuntimeError("No LME inventory changes available in annual series")
    available = {(event.date.year, event.metal) for event in events}
    for year, table in existing.items():
        for row in table.to_pylist():
            if row["type"] == "lme_stock" and (year, row["metal"]) not in available:
                raise RuntimeError(f"Missing inventory series for {year} {row['metal']}")
    by_year: dict[int, list[EventItem]] = {}
    for event in events:
        by_year.setdefault(event.date.year, []).append(event)
    out_dir.mkdir(parents=True, exist_ok=True)
    for year in sorted(existing.keys() | by_year.keys()):
        table = existing.get(year, _to_table([]))
        others = table.filter(pc.not_equal(table["type"], "lme_stock"))
        combined = pa.concat_tables([others, _to_table(by_year.get(year, []))])
        combined = combined.sort_by([("date", "ascending"), ("metal", "ascending")])
        pq.write_table(combined, out_dir / f"{year}.parquet", compression="zstd")


if __name__ == "__main__":
    main()
