"""Collect KOMIS Sb ingot quotes into the private ytdl queue."""

import json
import math
import subprocess
from datetime import date, datetime, timedelta
from pathlib import Path
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

URL = "https://komis.or.kr/Komis/RsrcPrice/ajax/getChartData"
INFO = {
    "prcCrtr": "99.65%min FOB China",
    "archNm": "AsianMetal",
    "prcUnitCdNm": "USD",
    "weigUnitCd": "mt",
}
START = date(2001, 1, 1)


def fetch(start, end):
    body = urlencode(
        dict(
            mnrkndUnqRadioCd="MNRL0019",
            srchMnrkndUnqCd="MNRL0019",
            srchPrcCrtr=819,
            spcfct="99.65%",
            srchAvgOpt="DAY",
            srchField="year",
            srchStartDate=start,
            srchEndDate=end,
            srchCompareMnrkndUnqCd="",
            srchComparePrcCrtr="[선택]",
            lmeInvt="Y",
            HP000="HP002",
        )
    )
    raw = subprocess.check_output(
        ["curl", "-q", "-fsS", "--retry", "2", "--max-time", "20", "--data-raw", body, URL], timeout=75
    )
    return json.loads(raw)["data"]


def validate(rows, today):
    if not isinstance(rows, dict) or not rows:
        raise ValueError("empty Sb series")
    for day, price in rows.items():
        d = date.fromisoformat(day)
        if d.isoformat() != day or not START <= d <= today:
            raise ValueError("invalid Sb date")
        if type(price) not in (int, float) or not math.isfinite(price) or not 0 < price < 1e7:
            raise ValueError("invalid Sb price")
    return rows


def parse(chart, today):
    (series,) = chart["series"]
    if series["spid"] != "MNRL0019" or not INFO.items() <= chart["mnrlInfo"].items():
        raise ValueError("wrong Sb benchmark")
    rows = {d.replace(".", "-"): float(v) for d, v in zip(chart["xaxis"], series["data"], strict=True)}
    if len(rows) != len(chart["xaxis"]):
        raise ValueError("duplicate Sb dates")
    return validate(rows, today)


def read(path, today):
    if path.is_symlink() or not path.is_file() or path.stat().st_size > 1_000_000:
        raise ValueError("invalid Sb packet")
    packet = json.loads(path.read_bytes())
    if packet["info"] != INFO or packet["code"] != 819:
        raise ValueError("wrong Sb packet")
    return validate(packet["prices"], today)


def check_history(prices, today):
    # Older KOMIS records were published weekly, then several times per week.
    for year in range(START.year, today.year):
        minimum = 45 if year <= 2003 else 80 if year <= 2010 else 200
        if sum(day.startswith(str(year)) for day in prices) < minimum:
            raise ValueError(f"incomplete Sb year {year}")


def collect(path, today):
    prices = read(path, today) if path.exists() else {}
    start = START.year
    if prices and min(prices).startswith(str(START.year)):
        start = max(start, min(int(max(prices)[:4]), today.year - 1))
    for year in range(start, today.year + 1, 3):
        end = min(year + 2, today.year)
        fresh = parse(fetch(year, end), today)
        if any(not year <= int(day[:4]) <= end for day in fresh):
            raise ValueError("unexpected Sb window")
        if any(day not in fresh for day in prices if year <= int(day[:4]) <= end):
            raise ValueError("incomplete Sb refresh")
        prices.update(fresh)
    check_history(prices, today)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(code=819, info=INFO, prices=prices), sort_keys=True))
    tmp.replace(path)
    print(f"Sb verified={len(prices)} latest={max(prices)}")
    if date.fromisoformat(max(prices)) < today - timedelta(days=10):
        raise ValueError("stale Sb data")


if __name__ == "__main__":
    collect(Path("sb.json"), datetime.now(ZoneInfo("Asia/Seoul")).date())
