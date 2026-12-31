# 비철금속 데스크 · LME Non-Ferrous

NH선물 PDF + westmetall fallback + 철강금속신문 RSS → Apache Parquet → 서버리스 GitHub Pages 대시보드.
매일 자동 갱신. 10년+ 시계열. 한국어 비철 산업 뉴스 LLM 요약 통합.

**Live:** https://heymokou.github.io/metal-bulletin/

## 데이터

### 가격 (LME 6종 + minor)
- **Primary:** NH선물 Daily Metal Bulletin (https://www.futures.co.kr) — full schema (LME Cash/3M OHLC, bid/ask, OI, 정산가 + 선물커브, 재고 반입/반출/CW, SHFE 프리미엄, KRW 환산)
- **Fallback:** westmetall.com — KR 공휴일/NH 미발행 시 자동 (settlement + inventory minimal)
- **광물:** Cu, Al, Zn, Ni, Pb, Sn (LME) + Sb (KOMIS 중국 FOB 99.65% 잉곳, 2001년부터 공시일 기준)
- **이력:** 2008-01-02 ~ 현재 (NH 종가 이력은 2015-10-01부터)
- **환율:** 한국은행 ECOS (USD/EUR/CNY) → PDF 내장 → null (`krw.source` 추적)

### 뉴스
- **소스** — 철강금속신문 RSS를 하루 두 번 수집합니다.
- **분류** — 관련 기사 중 요약이 없는 URL만 처리합니다. Gemini가 빠뜨린 기사는 Groq가 설정된 경우 재시도합니다.
- **날짜** — 새 기사는 한국 발행일로 표시하고 최초 수집 시각으로 읽음 여부를 판단합니다.
- **재고** — 가격 빌드 후 거래일별 재고 변화량을 계산합니다. 변화량이 없으면 직전 평일 자료가 있을 때만 재고 차이를 사용합니다.
- **시세** — 3개월물 종가가 없는 날은 3개월물 정산가로 표시하며 차트에는 주황색으로 표시합니다.

## 아키텍처

→ 자세한 다이어그램은 [docs/architecture.md](docs/architecture.md).

## 사용

### 소급 수집
```bash
uv sync
uv run python -m scraper.download --mode backfill --max-pages 212
uv run python -m parser.parse --mode backfill
uv run python -m builder.build
uv run python -m builder.events_build
uv run python -m builder.news_manifest
```

### 일일 갱신 (Actions 자동)
```bash
uv run python -m scraper.download --mode latest
uv run python -m parser.parse --mode latest
uv run python -m builder.lme_backfill --mode fallback   # KR 공휴일 cover
uv run python -m builder.build
uv run python -m builder.events_build
uv run python -m builder.news_manifest
```

### 뉴스 파이프라인 (Actions 자동, 일 2회 KST 9시/21시)
```bash
uv run python -m scraper.news.run
uv run python -m parser.news.run
uv run python -m summarizer.run  # GEMINI_API_KEY 또는 GROQ_API_KEY 환경변수 필요
uv run python -m builder.news_build
uv run python -m builder.news_manifest
```

### 환율 (선택)
```bash
ECOS_API_KEY=xxx uv run python -m exchange.fetch_krw
```

### 로컬 프론트엔드
```bash
python3 -m http.server 8080
# http://localhost:8080/site/
```

### 테스트
```bash
uv run --frozen ruff check .
uv run --frozen pytest -q
npm ci --ignore-scripts
npm test
npm run smoke
```

## NH선물 운영 수집

[수집 서버 운영 및 장애 복구](docs/ytdl-collection.md) 참고. NH_SOURCE=inbox 설정 시 GitHub Actions는 비공개 저장소에서 원본을 검증하고 병합한다.

## GitHub 배포

1. repo push
2. Settings → Pages → Source: **GitHub Actions**
3. Settings → Secrets:
   - `GEMINI_API_KEY`, `GROQ_API_KEY` (뉴스 요약용으로 하나 이상)
   - `ECOS_API_KEY` (환율, 선택)
4. `pages.yml`은 Python 및 JavaScript 검사가 통과하면 배포합니다. 구형 `site/desk` 샘플은 배포에서 제외합니다.
5. `collect.yml` KST 평일 9~19시 매시 폴링 및 토요일 10:10 보충
6. `news.yml` UTC 0/12 (KST 9/21시) 일 2회

## 절대 변경 금지

- `data/series/` 스키마 (Parquet 컬럼명) — 변경 시 manifest schema bump + FE unflatten 동기화
- `data/manifest.json` 키 (`metals`, `years`, `latest_window`)
- 광물 키 이름 (`copper`, `aluminum`, `zinc`, `nickel`, `lead`, `tin`)

## 추가 문서
- [docs/architecture.md](docs/architecture.md) — 시스템 다이어그램 (mermaid)
- [CLAUDE.md](CLAUDE.md) — 다음 세션용 컨텍스트

### 수집 최적화와 엑셀 검증

평일 KST 09시·19시, 토요일 및 수동 수집은 Westmetall에서 최근 45일의 공백을 확인합니다. 평일 10~18시에는 직전 7일 중 평일 5일의 일별 파일이 모두 있으면 Westmetall 조회만 생략합니다. 휴장일도 파일이 없으면 재시도합니다. NH, 환율 및 KOMIS 작업은 그대로 실행합니다.

Pages 빌드는 배포용 복사본에 6종 Cash 정산가와 Sb 공시가를 담은 `cash.parquet`을 생성합니다. 14일 이상 연속으로 6종 모두 관측값이 없는 내부 구간은 엑셀 대화상자에서 안내합니다. 개별 휴장일을 판정하지 않으며 누락된 가격은 임의로 채우지 않습니다. 통합 파일이 없거나 로드에 실패하면 연도별 파일을 사용합니다.

로컬에서 다음 명령으로 기간 4종과 집계 단위 5종의 전체 결과를 대조할 수 있습니다. 측정 시간은 파일 읽기와 집계까지입니다.

```bash
stage=$(mktemp -d)
cp -R data/series data/manifest.json "$stage/"
uv run --frozen python -m builder.cash_export "$stage"
node scripts/check_cash.mjs "$stage"
```

### 첫 화면 빌드

Pages는 `scripts/build_dashboard.mjs`로 시세, 차트 검사에 쓰는 최근 관측값, 뉴스 미리보기 12건, CSS와 실행 코드를 HTML에 넣습니다. 글꼴은 설치된 폰트를 사용합니다. 첫 화면 이후 `data/feed.json`에서 전체 기사와 재고 이벤트를 불러오며, 실패하면 manifest에 있는 최근 2개 연도의 Parquet를 조회합니다. 장기 차트와 엑셀은 별도 모듈에서 Parquet를 해석합니다.

배포와 같은 첫 화면을 로컬에서 확인하려면 프로젝트 루트에서 다음 명령을 실행합니다. `/site/`를 직접 열면 기존 개발용 경로로 Parquet를 읽습니다.

```bash
npm ci --ignore-scripts
stage=$(mktemp -d)
mkdir "$stage/data"
cp -R data/series data/news data/events data/manifest.json "$stage/data/"
cp site/*.svg site/*.png "$stage/"
uv run --frozen python -m builder.cash_export "$stage/data"
node scripts/build_dashboard.mjs "$stage"
python3 -m http.server 8080 --bind 127.0.0.1 --directory "$stage"
```
