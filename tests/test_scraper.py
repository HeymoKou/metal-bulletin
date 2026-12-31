from scraper.download import extract_pdf_links

SAMPLE_HTML = """
<td class="fileDown">
    <a href="/common/BbsFileDown.do?atchFileId=FILE_000000000032340&FileNm=NHF+Daily+Metal+Bulletin+20260501.pdf"
       class="iconSty file" title="NHF Daily Metal Bulletin 20260501.pdf 첨부파일 다운로드">첨부파일</a>
    <a href="/common/BbsFileDown.do?atchFileId=FILE_000000000032340&FileNm=LME+Valuation+20260501.pdf"
       class="iconSty file" title="LME Valuation 20260501.pdf 첨부파일 다운로드">첨부파일</a>
</td>
<td class="fileDown">
    <a href="/common/BbsFileDown.do?atchFileId=FILE_000000000032338&FileNm=NHF+Daily+Metal+Bulletin+20260430.pdf"
       class="iconSty file" title="NHF Daily Metal Bulletin 20260430.pdf 첨부파일 다운로드">첨부파일</a>
    <a href="/common/BbsFileDown.do?atchFileId=FILE_000000000032338&FileNm=LME+Valuation+20260430.pdf"
       class="iconSty file" title="LME Valuation 20260430.pdf 첨부파일 다운로드">첨부파일</a>
</td>
<td class="fileDown">
    <a href="/common/BbsFileDown.do?atchFileId=FILE_000000000032319&FileNm=NHF+Weekly+Metal+Data+20260424.pdf"
       class="iconSty file" title="NHF Weekly Metal Data 20260424.pdf 첨부파일 다운로드">첨부파일</a>
</td>
"""


def test_extract_pdf_links_filters_daily_only():
    links = extract_pdf_links(SAMPLE_HTML)
    assert len(links) == 2
    assert links[0]["date"] == "2026-05-01"
    assert links[0]["file_id"] == "FILE_000000000032340"
    assert "NHF+Daily+Metal+Bulletin" in links[0]["url"]
    assert links[1]["date"] == "2026-04-30"


def test_extract_pdf_links_skips_weekly_and_valuation():
    links = extract_pdf_links(SAMPLE_HTML)
    for link in links:
        assert "Weekly" not in link["url"]
        assert "Valuation" not in link["url"]


def test_retry_empty_listing_and_upgrade_only_fallback(tmp_path, monkeypatch):
    from parser import parse
    from scraper import download

    daily = tmp_path / "daily"
    daily.mkdir()
    (daily / "2026-05-01.json").write_text('{"_source":"westmetall"}')
    import json

    metals = {m: {"inventory": {"current": 50}, "lme": {"3m": {"close": 100}}, "settlement": {"cash": 99, "3m": 101}}
              for m in parse.METALS_ORDER}
    (daily / "2026-04-30.json").write_text(json.dumps({"date": "2026-04-30", "metals": metals}))
    monkeypatch.setattr(download, "create_session", lambda: None)
    monkeypatch.setattr(download, "fetch_page", lambda s, p, search=False: SAMPLE_HTML if search else "")
    monkeypatch.setattr(download, "download_pdf", lambda s, url, dest: dest.write_bytes(b"%PDF-"))
    monkeypatch.setattr(parse, "parse_pdf", lambda path: {"date": path.stem, "metals": metals})
    entries = download.run("latest", tmp_path, tmp_path)
    assert [e["date"] for e in entries] == ["2026-05-01"]
    incomplete = dict(metals, copper=dict(metals["copper"], inventory={}))
    with monkeypatch.context() as patch:
        patch.setattr(parse, "parse_pdf", lambda path: {"date": path.stem, "metals": incomplete})
        parse.run("latest", tmp_path, tmp_path)
        assert "westmetall" in (daily / "2026-05-01.json").read_text()
        assert "2026-05-01" not in download.existing_dates(tmp_path)
    parse.run("latest", tmp_path, tmp_path)
    assert "westmetall" not in (daily / "2026-05-01.json").read_text()
