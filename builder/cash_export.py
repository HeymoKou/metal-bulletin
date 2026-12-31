"""Add a compact Excel source to the staged Pages bundle only."""
import hashlib
import json
import sys
from datetime import date, timedelta
from itertools import pairwise
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq


def long_gaps(days):
    """Flag prolonged absences without assuming a particular holiday calendar."""
    dates = sorted(date.fromisoformat(day) for day in days)
    return [
        [(a + timedelta(days=1)).isoformat(), (b - timedelta(days=1)).isoformat()]
        for a, b in pairwise(dates) if (b - a).days > 14
    ]


def build(root: Path):
    manifest = root / "manifest.json"
    meta = json.loads(manifest.read_text())
    columns = {}
    metals = {**meta["metals"], "antimony": meta["minor_metals"]["antimony"]}
    for key, info in metals.items():
        field = info.get("benchmark", "sett_cash")
        prices = {}
        for year in info["years"]:
            path = root / "series" / info.get("series_dir", key) / f"{year}.parquet"
            rows = pq.read_table(path, columns=["date", field]).to_pylist()
            for row in rows:
                day = row["date"]
                if day in prices or not day.startswith(f"{year}-"):
                    raise ValueError(f"Invalid or duplicate date {day} in {path}")
                prices[day] = row[field]
        columns[key] = prices
    days = sorted(set().union(*columns.values()), reverse=True)
    table = pa.table({
        "date": days,
        **{k: pa.array([v.get(d) for d in days], type=pa.float64()) for k, v in columns.items()},
    })
    lme_days = {day for key in meta["metals"] for day, value in columns[key].items() if value is not None}
    meta["lme_cash_gaps"] = long_gaps(lme_days)
    output = root / "cash.parquet"
    pq.write_table(table, output, compression="zstd", compression_level=9)
    meta["cash_revision"] = hashlib.sha256(output.read_bytes()).hexdigest()[:20]
    manifest.write_text(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    build(Path(sys.argv[1]))
