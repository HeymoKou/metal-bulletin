from exchange.fetch_krw import parse_bok_response

SAMPLE_RESPONSE = {
    "StatisticSearch": {
        "row": [
            {"TIME": "20260501", "DATA_VALUE": "1365.2"},
            {"TIME": "20260430", "DATA_VALUE": "1370.5"},
            {"TIME": "20260429", "DATA_VALUE": "1368.0"},
        ]
    }
}


def test_parse_bok_response():
    rates = parse_bok_response(SAMPLE_RESPONSE)
    assert len(rates) == 3
    assert rates[0]["date"] == "2026-05-01"
    assert rates[0]["rate"] == 1365.2
    assert rates[2]["date"] == "2026-04-29"


def test_parse_bok_response_empty():
    rates = parse_bok_response({"StatisticSearch": {"row": []}})
    assert rates == []


def test_key_never_logged(tmp_path, monkeypatch, capsys):
    from exchange import fetch_krw

    def fail(*args):
        raise RuntimeError("url/secret-token/json")

    monkeypatch.setattr(fetch_krw, "fetch_currency", fail)
    fetch_krw.run(tmp_path, "")
    assert not (tmp_path / "exchange.bok.json").exists()
    fetch_krw.run(tmp_path, "secret-token")
    assert "secret-token" not in capsys.readouterr().out
