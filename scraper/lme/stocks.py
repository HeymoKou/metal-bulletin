"""Derive LME inventory events from the annual price series."""
from datetime import date, timedelta
from pathlib import Path
from typing import get_args

import pyarrow.parquet as pq

from parser.news.models import EventItem, Metal


def fetch_lme_stocks(series: Path, start: date) -> list[EventItem]:
    events = []
    for metal in get_args(Metal):
        rows = {}
        for path in sorted((series / metal).glob("[0-9][0-9][0-9][0-9].parquet")):
            if int(path.stem) < start.year - 1:
                continue
            table = pq.read_table(path, columns=["date", "inv_current", "inv_change"])
            for row in table.to_pylist():
                rows[date.fromisoformat(str(row["date"]))] = row

        for day, row in sorted(rows.items()):
            if day < start or day.weekday() >= 5:
                continue
            stock = row["inv_current"]
            delta = row["inv_change"]
            if delta is None:
                # Require the preceding weekday, even across annual partitions.
                previous = day - timedelta(days=3 if day.weekday() == 0 else 1)
                prior = rows.get(previous, {}).get("inv_current")
                if stock is None or prior is None:
                    continue
                delta = stock - prior
            level = f" {stock:,} t" if stock is not None else ""
            events.append(EventItem(
                date=day, type="lme_stock", metal=metal, magnitude=delta,
                title=f"LME {metal} stock:{level} (Δ{delta:+,} t)",
                url=None,
                source="series",
            ))
    return events
