from datetime import date

import pytest

from builder.sb_build import load_existing
from builder.sb_inbox import build
from scraper import sb_collect as sb


def chart():
    return {
        "mnrlInfo": sb.INFO.copy(),
        "xaxis": ["2024.01.02", "2024.01.03"],
        "series": [{"spid": "MNRL0019", "data": ["10000", "10500"]}],
    }


@pytest.mark.parametrize("bad", ["grade", "duplicate", "missing", "nonfinite", "future"])
def test_reject_invalid_chart(bad):
    raw = chart()
    if bad == "grade":
        raw["mnrlInfo"]["prcCrtr"] = "99.5%min FOB China"
    elif bad == "duplicate":
        raw["xaxis"][1] = raw["xaxis"][0]
    elif bad == "missing":
        raw["series"][0]["data"].pop()
    elif bad == "nonfinite":
        raw["series"][0]["data"][0] = "NaN"
    else:
        raw["xaxis"][1] = "2024.01.05"
    with pytest.raises(ValueError):
        sb.parse(raw, date(2024, 1, 4))


def test_sb_refresh(tmp_path, monkeypatch):
    monkeypatch.setattr(sb, "START", date(2024, 1, 1))
    packet = tmp_path / "sb.json"
    today = date(2024, 1, 4)
    raw = chart()
    monkeypatch.setattr(sb, "fetch", lambda start, end: raw)
    sb.collect(packet, today)
    build(packet, tmp_path, today)
    build(packet, tmp_path, today, audit=True)
    before = packet.read_bytes()
    raw["series"][0]["data"].pop()
    raw["xaxis"].pop()
    with pytest.raises(ValueError):
        sb.collect(packet, today)
    assert packet.read_bytes() == before
    rows = load_existing(tmp_path / "series" / "antimony")
    assert rows["2024-01-03"]["fob_china"] == 10500
    assert set(rows["2024-01-03"]) == {"date", "fob_china", "_source"}
    with pytest.raises(ValueError):
        build(packet, tmp_path, date(2024, 2, 1))
