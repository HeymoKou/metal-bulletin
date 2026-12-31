"""Import only validated NH records. Monitoring never modifies the archive."""
import argparse
import json
import math
import re
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from parser.parse import METALS_ORDER, complete_prices


def read(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 131072:
        raise ValueError("invalid file")
    return json.loads(path.read_bytes())


def valid_tree(node, depth=0):
    if depth > 7:
        return False
    if isinstance(node, dict):
        return all(re.fullmatch(r"[a-z0-9_]+", k) and valid_tree(v, depth + 1) for k, v in node.items())
    return node is None or (type(node) in (float, int) and math.isfinite(node) and abs(node) < 1e12)


def record(path):
    packet = read(path)
    data = packet["data"]
    if (data["date"] != path.stem or set(data["metals"]) != set(METALS_ORDER)
            or not complete_prices(data) or "_source" in data
            or not re.fullmatch(r"FILE_\d+", packet["file_id"])
            or not all(re.fullmatch("[a-f0-9]{64}", packet[k]) for k in ("sha256", "parser"))):
        raise ValueError("invalid bulletin")
    result = {"date": path.stem}
    for key in ("metals", "ev_metals", "market", "precious", "fx"):
        obj = data.get(key, {})
        if not isinstance(obj, dict) or not valid_tree(obj):
            raise ValueError("invalid numeric fields")
        result[key] = obj
    for name, metal in result["metals"].items():
        for contract in (("cash", "3m") if name in ("copper", "aluminum") else ("3m",)):
            for field in ("open", "high", "low", "close"):
                if not metal["lme"][contract][field] > 0:
                    raise ValueError("missing OHLC")
        if not isinstance(metal.get("shfe", {}), dict):
            raise ValueError("invalid SHFE")
    return result


def merge(inbox, daily, today, *, audit=False):
    if inbox.is_symlink() or not inbox.is_dir():
        raise ValueError("missing daily directory")
    updated, valid, errors = 0, 0, []
    for offset in range(46):
        day = (today - timedelta(days=offset)).isoformat()
        src = inbox / f"{day}.json"
        if not src.exists():
            continue
        try:
            data = record(src)
            target = daily / src.name
            old = read(target) if target.exists() else None
            valid += 1
            if old and old.get("_source") != "westmetall":
                if old["metals"] != data["metals"]:
                    errors.append(f"{day} conflict")
                continue
            if audit:
                errors.append(f"{day} pending")
                continue
            target.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False))
            updated += 1
        except (ValueError, AttributeError, TypeError, KeyError, OSError, OverflowError, RecursionError):
            errors.append(f"{day} invalid")
    print(f"NH verified={valid}, imported={updated}, exceptions={len(errors)}")
    if not valid:
        errors.append("no valid records")
    return errors


def monitor(root, today):
    import tempfile

    import pyarrow.parquet as pq

    from builder.lme_backfill import _by_date, _load_all_histories

    state = read(root / "status.json")
    errors = []
    if (datetime.fromisoformat(state["success"]).date() < today or state["empty"] >= 2
            or any(e != "empty_listing" for e in state["errors"])):
        errors.append("NH collector unhealthy")
    since = today - timedelta(days=45)
    rows = {}
    with tempfile.TemporaryDirectory() as tmp:
        for year in range(since.year, today.year + 1):
            path = Path(f"data/raw/{year}.parquet")
            if not path.exists():
                continue
            for row in pq.read_table(path, filters=[("date", ">=", since.isoformat())]).to_pylist():
                rows[row["date"]] = json.loads(row["json"])
                (Path(tmp) / f"{row['date']}.json").write_text(row["json"])
        errors.extend(merge(root / "daily", Path(tmp), today, audit=True))
    nh = sorted(d for d, r in rows.items() if r.get("_source") != "westmetall")
    if not nh or sum(d > nh[-1] for d in rows) >= 2:
        errors.append("NH trailing fallback")
    if not rows or date.fromisoformat(max(rows)) < today - timedelta(days=5):
        errors.append("stale prices")
    # Also check the first three new trading days after cutover against Westmetall.
    check = sorted(set(nh[-3:] + [d for d in nh if d > "2026-12-30"][:3]))
    history = _by_date(_load_all_histories())
    matched = 0
    for day in check:
        prices = history.get(date.fromisoformat(day), {})
        if len(prices) != 6:
            print(f"{day}: independent quotes pending")
            continue
        for metal, p in prices.items():
            block = rows[day]["metals"][metal]
            if (abs(p.sett_cash - block["settlement"]["cash"]) > 0.01
                    or abs(p.sett_3m - block["settlement"]["3m"]) > 0.01
                    or p.inv_current != block["inventory"]["current"]):
                errors.append(f"{day} {metal} mismatch")
        matched += 1
    print(f"NH independent comparison: {matched}/{len(check)} days")
    return errors


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("root", type=Path)
    ap.add_argument("--monitor", action="store_true")
    args = ap.parse_args()
    today = datetime.now(ZoneInfo("Asia/Seoul")).date()
    issues = monitor(args.root, today) if args.monitor else merge(args.root / "daily", Path("data/daily"), today)
    for issue in issues:
        print(f"::warning::{issue}")
    raise SystemExit(bool(issues))
