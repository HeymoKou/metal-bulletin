"""One run on the NH host, with the private inbox checkout as cwd."""
import hashlib
import json
import re
import tempfile
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from parser.parse import complete_prices, parse_pdf
from scraper.download import create_session, download_pdf, extract_pdf_links, fetch_page

DAILY = Path("daily")
STATUS = Path("status.json")


def write(path, data):
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False))
    tmp.replace(path)


def collect(session, link, folder):
    day = link["date"]
    path = DAILY / f"{day}.json"
    if path.exists() and json.loads(path.read_text())["file_id"] == link["file_id"]:
        return
    if not re.fullmatch(r"/common/BbsFileDown\.do\?atchFileId=FILE_\d+&FileNm=NHF\+Daily\+Metal\+Bulletin\+\d{8}\.pdf", link["url"]):
        raise ValueError("unexpected attachment URL")
    pdf = folder / f"{day}.pdf"
    if not download_pdf(session, link["url"], pdf):
        raise ValueError("invalid PDF")
    data = parse_pdf(pdf)
    if data["date"] != day or not complete_prices(data):
        raise ValueError("mismatched or incomplete PDF")
    write(path, {"data": data, "file_id": link["file_id"], "parser": parser_id(),
                 "sha256": hashlib.sha256(pdf.read_bytes()).hexdigest()})
    print("parsed", day, flush=True)


def parser_id():
    src = Path(__file__).resolve().parents[1] / "parser"
    return hashlib.sha256(b"".join(p.read_bytes() for p in sorted(src.glob("*.py")))).hexdigest()


def main():
    now = datetime.now(ZoneInfo("Asia/Seoul"))
    today = now.date().isoformat()
    since = (now.date() - timedelta(days=45)).isoformat()
    DAILY.mkdir(exist_ok=True)
    state = json.loads(STATUS.read_text()) if STATUS.exists() else {}
    full = state.get("scan") != today
    state.update(attempt=now.isoformat(), links=0, errors=[])
    try:
        session = create_session()
        with tempfile.TemporaryDirectory() as folder:
            for page in range(1, 8 if full else 2):
                links = extract_pdf_links(fetch_page(session, page))
                if page == 1 and not links:
                    links = extract_pdf_links(fetch_page(session, page, search=True))
                if not links:
                    state["errors"].append("empty_listing")
                    break
                state["links"] += len(links)
                for link in links:
                    if since <= link["date"] <= today:
                        try:
                            collect(session, link, Path(folder))
                        except Exception as exc:
                            print(link["date"], exc)
                            state["errors"].append(link["date"])
                if min(x["date"] for x in links) <= since:
                    if not state["errors"]:
                        state["scan"] = today
                    break
    except Exception as exc:
        print(exc)
        state["errors"].append("request")
    state["empty"] = 0 if state["links"] else state.get("empty", 0) + 1
    if not state["errors"]:
        state["success"] = now.isoformat()
    state["latest"] = max((f.stem for f in DAILY.glob("*.json")), default=None)
    write(STATUS, state)
    print(state)
    return int(bool(state["errors"]))


if __name__ == "__main__":
    raise SystemExit(main())
