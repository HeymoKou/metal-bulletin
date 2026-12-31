from datetime import date
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from builder.events_build import build_events_parquet, main
from parser.news.models import EventItem
from scraper.lme.stocks import fetch_lme_stocks


def test_stock_changes(tmp_path):
    folder = tmp_path / "copper"
    folder.mkdir()
    pq.write_table(pa.table({"date": ["2025-12-31"], "inv_current": [100],
                             "inv_change": [None]}), folder / "2025.parquet")
    pq.write_table(pa.table({
        "date": ["2026-01-07", "2026-01-05", "2026-01-02", "2026-01-01"],
        "inv_current": [200, 105, 106, 110],
        "inv_change": [None, None, 0, None],
    }), folder / "2026.parquet")
    events = fetch_lme_stocks(tmp_path, date(2026, 1, 1))
    assert [e.magnitude for e in events] == [10, 0, -1]


def test_rebuild_preserves_macro(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    folder = Path("data/series/copper")
    folder.mkdir(parents=True)
    pq.write_table(pa.table({"date": ["2026-01-02"], "inv_current": [100],
                             "inv_change": [-5]}), folder / "2026.parquet")
    build_events_parquet([
        EventItem(date="2026-01-01", type=kind, metal="copper", title="old", magnitude=999)
        for kind in ["macro", "lme_stock"]
    ], Path("data/events"), 2026)
    main()
    main()
    table = pq.read_table("data/events/2026.parquet")
    assert table["magnitude"].to_pylist() == [999, -5]
