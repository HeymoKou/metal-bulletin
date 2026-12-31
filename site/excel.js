function periodKey(date, interval) {
  if (interval === '연도별') return date.slice(0, 4);
  if (interval === '월별') return date.slice(0, 7);
  if (interval === '분기별') return date.slice(0, 4) + 'Q' + Math.ceil(Number(date.slice(5, 7)) / 3);
  if (interval === '주별') {
    const monday = new Date(date);
    monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
    return monday.toISOString().slice(0, 10);
  }
  return date;
}

export async function cashRows(metals, start, end, interval, loadYear) {
  const groups = new Map();
  const keys = Object.keys(metals);
  await Promise.all(keys.map(async (metal, index) => {
    for (const year of metals[metal].years) {
      if (year < Number(start.slice(0, 4)) || year > Number(end.slice(0, 4))) continue;
      const rows = await loadYear(metal, year);
      if (!rows) throw new Error('시세를 불러오지 못했습니다. 다시 시도해 주세요.');
      for (const { date, settlement } of rows) {
        const price = settlement.cash;
        if (date < start || date > end || !Number.isFinite(price)) continue;
        const key = periodKey(date, interval);
        if (!groups.has(key)) {
          groups.set(key, { date, prices: keys.map(() => []) });
        }
        const group = groups.get(key);
        if (date > group.date) group.date = date;
        group.prices[index].push(price);
      }
    }
  }));
  return Array.from(groups.values())
    .sort((a, b) => b.date.localeCompare(a.date))
    .map(({ date, prices }) => [new Date(date), ...prices.map(values =>
      values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null
    )]);
}

// Keep the same grouping, null handling and date bounds as the yearly reader.
export async function exportRows(metals, start, end, interval, loadYear, loadCash) {
  if (loadCash) {
    try {
      const years = new Map();
      const rows = await loadCash();
      if (!rows.length || !Object.keys(metals).every(key => Object.hasOwn(rows[0], key))) {
        throw new Error('Incomplete Cash export');
      }
      for (const row of rows) {
        if (row.date < start || row.date > end) continue;
        const year = Number(row.date.slice(0, 4));
        if (!years.has(year)) years.set(year, []);
        years.get(year).push(row);
      }
      return await cashRows(metals, start, end, interval, (metal, year) =>
        (years.get(year) || []).map(row => ({ date: row.date, settlement: { cash: row[metal] } })));
    } catch (error) {
      console.warn('Cash export unavailable, using yearly data', error);
    }
  }
  return cashRows(metals, start, end, interval, loadYear);
}

async function excelLibrary() {
  if (!window.ExcelJS) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js';
      script.integrity = 'sha384-Pqp51FUN2/qzfxZxBCtF0stpc9ONI6MYZpVqmo8m20SoaQCzf+arZvACkLkirlPz';
      script.crossOrigin = 'anonymous';
      script.onload = resolve;
      script.onerror = () => reject(new Error('엑셀 모듈을 불러오지 못했습니다. 다시 시도해 주세요.'));
      document.head.append(script);
    });
  }
  return window.ExcelJS;
}

export async function workbook(ExcelJS, metals, interval, rows) {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet('LME Cash ' + interval, {
    views: [{ state: 'frozen', xSplit: 1, ySplit: 1 }],
  });
  sheet.columns = [
    { header: '날짜', width: 16, style: { numFmt: 'yyyy-mm-dd' } },
    ...Object.values(metals).map(metal => ({
      header: metal.name_ko + ' (USD/t)', width: 32, style: { numFmt: '#,##0.00' },
    })),
  ];
  sheet.getRow(1).font = { bold: true };
  sheet.addRows(rows);
  return book.xlsx.writeBuffer();
}

export function rangeStart(end, months, metals) {
  if (!months) return Math.min(...Object.values(metals).flatMap(m => m.years)) + '-01-01';
  const date = new Date(end);
  const day = date.getUTCDate();
  date.setUTCMonth(date.getUTCMonth() - months + 1, 0);
  date.setUTCDate(Math.min(day, date.getUTCDate()) + 1);
  return date.toISOString().slice(0, 10);
}

export function bindExcel(app, metals, latest, loadYear, loadCash, gaps = []) {
  const dialog = document.createElement('dialog');
  dialog.className = 'excel';
  dialog.innerHTML = `<form>
    <strong>엑셀 다운로드</strong>
    <fieldset>
      <legend>데이터 기간</legend>
      <label><input type="radio" name="months" value="0" checked>전체기간</label>
      <label><input type="radio" name="months" value="3">최근 3개월</label>
      <label><input type="radio" name="months" value="6">최근 6개월</label>
      <label><input type="radio" name="months" value="12">최근 1년</label>
    </fieldset>
    <fieldset>
      <legend>취합 기간</legend>
      <label><input type="radio" name="interval" value="일별" checked>일별</label>
      <label><input type="radio" name="interval" value="주별">주별</label>
      <label><input type="radio" name="interval" value="월별">월별</label>
      <label><input type="radio" name="interval" value="분기별">분기별</label>
      <label><input type="radio" name="interval" value="연도별">연도별</label>
    </fieldset>
    <small>LME 현금 정산가와 ${metals.antimony.name_ko} 시세 (USD/t, 최근 공시 ${metals.antimony.latest_date}) · 최신 기준일 ${latest} · 시세가 없는 칸은 비워 둡니다. 주별(월~일) 이상은 선택 범위 내 거래일 평균을 마지막 거래일로 표시합니다.</small>
    <small class="coverage" hidden></small>
    <output role="status"></output>
    <div><button type="button">닫기</button> <button type="submit">다운로드</button></div>
  </form>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const coverage = form.querySelector('.coverage');
  function showCoverage() {
    const start = rangeStart(latest, Number(form.elements.months.value), metals);
    const missing = gaps.filter(([a, b]) => b >= start && a <= latest);
    coverage.hidden = !missing.length;
    coverage.textContent = missing.length
      ? 'LME 자료 공백 ' + missing.map(pair => pair.join(' ~ ')).join(', ') + ' · 이 기간을 제외한 평균입니다.'
      : '';
  }
  form.addEventListener('change', showCoverage);
  showCoverage();
  const status = form.querySelector('output');
  const submit = form.querySelector('[type=submit]');
  app.querySelector('#excel').onclick = () => {
    status.textContent = '';
    dialog.showModal();
  };
  form.querySelector('[type=button]').onclick = () => dialog.close();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const { months, interval } = Object.fromEntries(new FormData(form));
    const end = latest;
    const start = rangeStart(end, Number(months), metals);
    submit.disabled = true;
    status.textContent = '시세를 취합하고 있습니다…';
    try {
      const [lib, rows] = await Promise.all([excelLibrary(), exportRows(metals, start, end, interval, loadYear, loadCash)]);
      if (!rows.length) throw new Error('선택한 기간에 시세가 없습니다.');
      const buffer = await workbook(lib, metals, interval, rows);
      if (!dialog.open) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      link.download = `LME_Cash_${interval}_${start}_${end}.xlsx`;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      dialog.close();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  };
}
