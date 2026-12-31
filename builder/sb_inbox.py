"""Validate the private Sb packet before building the FOB China series."""

import argparse
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from builder.sb_build import load_existing, write_series
from scraper.sb_collect import check_history, read

SOURCE = "KOMIS / Asian Metal"


def verified_prices(packet, today):
    prices = read(packet, today)
    latest = max(prices)
    if date.fromisoformat(latest) < today - timedelta(days=10):
        raise ValueError("Sb quotes stale")
    check_history(prices, today)
    return prices


def build(packet, data_dir, today, *, audit=False):
    prices = verified_prices(packet, today)
    latest = max(prices)
    target = data_dir / "series" / "antimony"
    existing = load_existing(target)
    if existing.keys() - prices.keys():
        raise ValueError("Sb packet missing archived dates")
    rows = {d: {"date": d, "fob_china": v, "_source": SOURCE} for d, v in prices.items()}
    changed = sum(existing.get(d) != row for d, row in rows.items())
    if audit and changed:
        raise ValueError("Sb archive behind inbox")
    if not audit and (changed or not (target / "latest.parquet").exists()):
        write_series(rows, target)
    print(f"Sb verified={len(prices)} changed={changed} latest={latest}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("packet", type=Path)
    ap.add_argument("--data-dir", type=Path, default=Path("data"))
    ap.add_argument("--monitor", action="store_true")
    ap.add_argument("--private-check", action="store_true")
    args = ap.parse_args()
    today = datetime.now(ZoneInfo("Asia/Seoul")).date()
    if args.private_check:
        verified_prices(args.packet, today)
        print("Sb private packet verified")
    else:
        build(args.packet, args.data_dir, today, audit=args.monitor)
