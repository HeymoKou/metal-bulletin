import json
from datetime import date

import pytest

from builder.nh_inbox import merge
from parser.parse import METALS_ORDER
from scraper import nh_collect


def packet(day):
    quote = dict.fromkeys(["open", "high", "low", "close"], 10)
    metals = {name: {"lme": {"3m": quote, "cash": quote}, "inventory": {"current": 10},
                     "settlement": {"cash": 1, "3m": 2}} for name in METALS_ORDER}
    return {"data": {"date": day, "metals": metals}, "file_id": "FILE_123",
            "parser": "a" * 64, "sha256": "b" * 64}


def test_upgrade_and_replay_across_year(tmp_path):
    inbox = tmp_path / "incoming"
    inbox.mkdir()
    source = inbox / "2026-12-30.json"
    target = tmp_path / source.name
    target.write_text('{"_source":"westmetall"}')
    source.write_text(json.dumps(packet(source.stem)))
    today = date(2027, 1, 2)
    assert not merge(inbox, tmp_path, today)
    saved = target.read_bytes()
    assert "_source" not in json.loads(saved)
    assert not merge(inbox, tmp_path, today)
    changed = packet(source.stem)
    changed["data"]["metals"]["tin"]["inventory"]["current"] = 42
    source.write_text(json.dumps(changed))
    assert merge(inbox, tmp_path, today) == ["2026-12-30 conflict"]
    assert target.read_bytes() == saved


def test_corrupt_record_does_not_block_valid_date(tmp_path):
    inbox = tmp_path / "incoming"
    inbox.mkdir()
    for day in ("2026-12-29", "2026-12-30"):
        (inbox / f"{day}.json").write_text(json.dumps(packet(day)))
    (inbox / "2026-12-29.json").write_text("{")
    assert merge(inbox, tmp_path, date(2026, 12, 30)) == ["2026-12-29 invalid"]
    assert not (tmp_path / "2026-12-29.json").exists()
    assert (tmp_path / "2026-12-30.json").exists()
    with pytest.raises(ValueError):
        merge(tmp_path / "missing", tmp_path, date(2026, 12, 30))


def test_listing_outage_preserves_last_success(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(nh_collect, "create_session", lambda: None)
    monkeypatch.setattr(nh_collect, "fetch_page", lambda *args, **kwargs: "<html></html>")
    nh_collect.STATUS.write_text('{"success":"previous"}')
    for n in (1, 2):
        assert nh_collect.main() == 1
        state = json.loads(nh_collect.STATUS.read_text())
        assert state["empty"] == n and state["success"] == "previous"
