"""News parquet builder.

Append + dedupe by url_hash. Yearly partitioned files.
"""
from __future__ import annotations

import json
import logging
from pathlib import Path
from zoneinfo import ZoneInfo

import pyarrow as pa
import pyarrow.parquet as pq

from parser.news.models import EnrichedNewsItem

logger = logging.getLogger(__name__)

NEWS_SCHEMA = pa.schema([
    pa.field("date", pa.date32()),
    pa.field("fetched_at", pa.timestamp("us", tz="UTC")),
    pa.field("source", pa.string()),
    pa.field("url", pa.string()),
    pa.field("url_hash", pa.string()),
    pa.field("title", pa.string()),
    pa.field("title_ko", pa.string()),
    pa.field("summary_ko", pa.string()),
    pa.field("metals", pa.list_(pa.string())),
    pa.field("sentiment", pa.int8()),
    pa.field("event_type", pa.string()),
    pa.field("confidence", pa.float32()),
    pa.field("lang", pa.string()),
])


def _to_table(items: list[EnrichedNewsItem]) -> pa.Table:
    rows = {f.name: [] for f in NEWS_SCHEMA}
    for it in items:
        rows["date"].append((it.published_at or it.fetched_at).astimezone(ZoneInfo("Asia/Seoul")).date())
        rows["fetched_at"].append(it.fetched_at)
        rows["source"].append(it.source)
        rows["url"].append(it.url)
        rows["url_hash"].append(it.url_hash)
        rows["title"].append(it.title)
        rows["title_ko"].append(it.title_ko)
        rows["summary_ko"].append(it.summary_ko)
        rows["metals"].append(list(it.metals))
        rows["sentiment"].append(it.sentiment)
        rows["event_type"].append(it.event_type)
        rows["confidence"].append(it.confidence)
        rows["lang"].append(it.lang)
    return pa.Table.from_pydict(rows, schema=NEWS_SCHEMA)


def annual_files(out_dir: Path) -> list[Path]:
    return sorted(out_dir.glob("[0-9][0-9][0-9][0-9].parquet"))


def summarized_hashes(out_dir: Path) -> set[str]:
    return {
        row["url_hash"]
        for path in annual_files(out_dir)
        for row in pq.read_table(path, columns=["url_hash", "summary_ko"]).to_pylist()
        if (row["summary_ko"] or "").strip()
    }


def build_news_parquet(items: list[EnrichedNewsItem], out_dir: Path, year: int | None = None) -> None:
    """Keep the first observation and repair missing enrichment in its original partition."""
    if not items:
        return
    out_dir.mkdir(parents=True, exist_ok=True)
    incoming = _to_table(items).to_pylist()
    wanted = {row["url_hash"] for row in incoming}
    partitions = {}
    records = {}
    destinations = {year or row["date"].year for row in incoming}

    for path in annual_files(out_dir):
        keys = pq.read_table(path, columns=["url_hash"])["url_hash"].to_pylist()
        if int(path.stem) not in destinations and wanted.isdisjoint(keys):
            continue
        partition = int(path.stem)
        partitions[partition] = []
        for row in pq.read_table(path).cast(NEWS_SCHEMA).to_pylist():
            if row["url_hash"] in wanted:
                incoming.append(row)
            else:
                partitions[partition].append(row)

    for row in sorted(incoming, key=lambda r: r["fetched_at"]):
        key = row["url_hash"]
        first = records.setdefault(key, row)
        if not (first["summary_ko"] or "").strip() and (row["summary_ko"] or "").strip():
            for field in ("summary_ko", "title_ko", "metals", "sentiment", "event_type", "confidence"):
                first[field] = row[field]

    for row in records.values():
        partition = year or row["date"].year
        partitions.setdefault(partition, []).append(row)
    for partition in sorted(partitions):
        table = pa.Table.from_pylist(partitions[partition], schema=NEWS_SCHEMA)
        pq.write_table(table, out_dir / f"{partition}.parquet", compression="zstd")


def main() -> None:
    enriched_path = Path("data/news_enriched.json")
    if not enriched_path.exists():
        logger.warning("no enriched file, skip")
        return

    raw = json.loads(enriched_path.read_text(encoding="utf-8"))
    items = [EnrichedNewsItem.model_validate(r) for r in raw]
    if not items:
        return

    build_news_parquet(items, Path("data/news"))


if __name__ == "__main__":
    main()
