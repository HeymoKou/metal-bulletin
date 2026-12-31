from builder.sb_build import load_existing


def test_unreadable_year_must_not_be_replaced(tmp_path):
    import pyarrow as pa
    import pytest

    archive = tmp_path / "2026.parquet"
    archive.write_bytes(b"incomplete")
    with pytest.raises(pa.ArrowInvalid):
        load_existing(tmp_path)
    assert archive.read_bytes() == b"incomplete"


def test_fob_history_matches_latest():
    from pathlib import Path

    import pyarrow.parquet as pq

    from builder.sb_build import LATEST_WINDOW
    from builder.sb_inbox import SOURCE

    root = Path(__file__).parents[1] / "data/series/antimony"
    rows = load_existing(root)
    assert min(rows) == "2001-01-05"
    assert all(r["_source"] == SOURCE and r["fob_china"] > 0 for r in rows.values())
    recent = sorted(rows, reverse=True)[:LATEST_WINDOW]
    assert pq.read_table(root / "latest.parquet").to_pylist() == [rows[d] for d in recent]
