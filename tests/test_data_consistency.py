"""Release checks against the actual artifacts that will be served by Pages."""
import json
from datetime import date, timedelta
from pathlib import Path

import pyarrow.parquet as pq

DATA = Path(__file__).resolve().parents[1] / "data"


def test_stock_markers_match_daily_inventory():
    events = {}
    for path in (DATA / "events").glob("*.parquet"):
        for row in pq.read_table(path).to_pylist():
            if row["type"] != "lme_stock":
                continue
            key = row["metal"], row["date"]
            assert key not in events
            assert row["date"].weekday() < 5
            events[key] = row["magnitude"]
    assert events
    first = min(day for _, day in events)
    manifest = json.loads((DATA / "manifest.json").read_text())
    expected = {}
    for metal, meta in manifest["metals"].items():
        series = {}
        for year in meta["years"]:
            if year < first.year - 1:
                continue
            path = DATA / "series" / metal / f"{year}.parquet"
            table = pq.read_table(path, columns=["date", "inv_current", "inv_change"])
            series.update({date.fromisoformat(r["date"]): r for r in table.to_pylist()})
        for day, row in series.items():
            if day < first or day.weekday() >= 5:
                continue
            delta = row["inv_change"]
            if delta is None:
                prior = day - timedelta(days=1)
                while prior.weekday() >= 5:
                    prior -= timedelta(days=1)
                previous = series.get(prior, {}).get("inv_current")
                if previous is None or row["inv_current"] is None:
                    continue
                delta = row["inv_current"] - previous
            expected[metal, day] = delta
    assert events == expected


def test_manifest_matches_archives():
    manifest = json.loads((DATA / "manifest.json").read_text())
    days = [day for path in (DATA / "raw").glob("*.parquet")
            for day in pq.read_table(path, columns=["date"])["date"].to_pylist()]
    assert len(days) == len(set(days)) == manifest["total_days"]
    assert max(days) == manifest["last_updated"]
    times = [stamp for path in (DATA / "news").glob("*.parquet")
             for stamp in pq.read_table(path, columns=["fetched_at"])["fetched_at"].to_pylist()]
    assert len(times) == manifest["news"]["total_records"]
    assert max(times).isoformat() == manifest["news"]["last_updated"]
