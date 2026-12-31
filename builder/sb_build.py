"""Yearly and recent KOMIS antimony ingot prices in USD/mt, FOB China."""
from pathlib import Path

import pyarrow as pa
import pyarrow.parquet as pq

from builder.build import write_parquet

LATEST_WINDOW = 90
SCHEMA = pa.schema([("date", pa.string()), ("fob_china", pa.float64()), ("_source", pa.string())])


def load_existing(metal_dir: Path) -> dict[str, dict]:
    rows = {}
    for path in sorted(metal_dir.glob("[0-9][0-9][0-9][0-9].parquet")):
        table = pq.read_table(path)
        if table.schema != SCHEMA:
            raise ValueError(f"unexpected Sb schema in {path}")
        for row in table.to_pylist():
            day = row["date"]
            if day in rows or day[:4] != path.stem:
                raise ValueError("invalid Sb archive date")
            rows[day] = row
    return rows


def write_series(rows_by_date: dict[str, dict], metal_dir: Path):
    rows = [rows_by_date[d] for d in sorted(rows_by_date, reverse=True)]
    years = {}
    for row in rows:
        years.setdefault(row["date"][:4], []).append(row)
    for year, group in years.items():
        write_parquet(pa.Table.from_pylist(group, schema=SCHEMA), metal_dir / f"{year}.parquet")
    write_parquet(pa.Table.from_pylist(rows[:LATEST_WINDOW], schema=SCHEMA), metal_dir / "latest.parquet")
