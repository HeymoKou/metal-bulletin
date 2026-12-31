"""Lightweight manifest updater for news pipeline.

Reads existing data/manifest.json, augments with news/events sections,
writes back. Does NOT touch price-pipeline keys (metals, years, latest_window, etc).

Called from news.yml workflow after news_build, so manifest reflects fresh data
without re-running the price pipeline.
"""
from __future__ import annotations

import json
import logging
from pathlib import Path

import pyarrow.compute as pc
import pyarrow.parquet as pq

logger = logging.getLogger(__name__)


def update_manifest(data_dir: Path = Path("data")) -> None:
    manifest_path = data_dir / "manifest.json"
    if not manifest_path.exists():
        logger.warning("manifest.json missing, skip news manifest update")
        return

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    augment_news(manifest, data_dir)
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")


def augment_news(manifest: dict, data_dir: Path) -> None:
    news_dir = data_dir / "news"
    if news_dir.exists():
        years = sorted(int(p.stem) for p in news_dir.glob("*.parquet") if p.stem.isdigit())
        if years:
            total = 0
            latest = None
            for year in years:
                table = pq.read_table(news_dir / f"{year}.parquet", columns=["fetched_at"])
                total += table.num_rows
                column = table["fetched_at"]
                if column.null_count < table.num_rows:
                    stamp = pc.max(column).as_py()
                    latest = max(latest, stamp) if latest else stamp
            manifest["news"] = {
                "available_years": years,
                "last_updated": latest.isoformat() if latest else None,
                "total_records": total,
            }
            logger.info("manifest.news updated: %d records, years=%s", total, years)

    events_dir = data_dir / "events"
    if events_dir.exists():
        years = sorted(int(p.stem) for p in events_dir.glob("*.parquet") if p.stem.isdigit())
        if years:
            manifest["events"] = {"available_years": years}


def main() -> None:
    logging.basicConfig(level=logging.INFO)
    update_manifest()


if __name__ == "__main__":
    main()
