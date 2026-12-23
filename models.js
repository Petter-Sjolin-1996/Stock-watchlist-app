/* Mr. Market – reading transfer sheets.
   Reads an .xlsx file directly in the browser (no external libraries), finds the
   "Transfer sheet" tab, reads every line by its label and recalculates the valuation. */
(function () {
  "use strict";

  /* ---------- 1. unzip (xlsx files are zip archives) ---------- */
  async function inflateRaw(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  async function readZip(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf), dec = new TextDecoder();
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("This is not an Excel (.xlsx) file.");
    const count = dv.getUint16(eocd + 10, true);
    let p = dv.getUint32(eocd + 16, true);
    const files = {};
    for (let k = 0; k < count; k++) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const method = dv.getUint16(p + 10, true), size = dv.getUint32(p + 20, true);
      const nlen = dv.getUint16(p + 28, true), xlen = dv.getUint16(p + 30, true), clen = dv.getUint16(p + 32, true);
      const offset = dv.getUint32(p + 42, true);
      files[dec.decode(u8.subarray(p + 46, p + 46 + nlen))] = { method, size, offset };
      p += 46 + nlen + xlen + clen;
    }
    return {
      names: Object.keys(files),
      async text(name) {
        const f = files[name];
        if (!f) return null;
        const start = f.offset + 30 + dv.getUint16(f.offset + 26, true) + dv.getUint16(f.offset + 28, true);
        const data = u8.subarray(start, start + f.size);
        return dec.decode(f.method === 8 ? await inflateRaw(data) : data);
      }
    };
  }

  /* ---------- 2. workbook and cells ---------- */
  const xml = s => new DOMParser().parseFromString(s, "application/xml");
  const tags = (node, name) => Array.from(node.getElementsByTagNameNS("*", name));
  const first = (node, name) => tags(node, name)[0] || null;
  const colNum = letters => letters.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const colLetters = n => { let s = ""; while (n > 0) { const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

  async function readWorkbook(buf) {
    const zip = await readZip(buf);
    const wbText = await zip.text("xl/workbook.xml");
    if (!wbText) throw new Error("This file has no Excel workbook inside.");
    const wb = xml(wbText);
    const rels = xml((await zip.text("xl/_rels/workbook.xml.rels")) || "<Relationships/>");
    const target = {};
    tags(rels, "Relationship").forEach(r => { target[r.getAttribute("Id")] = r.getAttribute("Target"); });
    const sheets = tags(wb, "sheet").map(s => ({
      name: s.getAttribute("name"),
      rid: s.getAttribute("r:id") || s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id")
    }));
    const shared = [];
    const sst = await zip.text("xl/sharedStrings.xml");
    if (sst) tags(xml(sst), "si").forEach(si => shared.push(tags(si, "t").map(t => t.textContent).join("")));
    // Mr. Market's edits set fullCalcOnLoad: the saved formula results are from before the edit until Excel
    // (or another spreadsheet app) opens the file, recalculates and saves it again
    const calcPr = /<(?:\w+:)?calcPr\b[^>]*>/.exec(wbText);
    return {
      recalcPending: !!calcPr && /\sfullCalcOnLoad="(1|true)"/.test(calcPr[0]),
      sheetNames: sheets.map(s => s.name),
      async sheet(name) {
        const s = sheets.find(x => x.name.trim().toLowerCase() === name.toLowerCase());
        if (!s) return null;
        let path = target[s.rid] || "";
        path = path.startsWith("/") ? path.slice(1) : "xl/" + path.replace(/^\.\//, "");
        const doc = xml(await zip.text(path));
        const cells = {};
        let maxRow = 0;
        tags(doc, "c").forEach(c => {
          const ref = c.getAttribute("r"), t = c.getAttribute("t"), v = first(c, "v"), f = first(c, "f");
          let val;
          const empty = !v || v.textContent === "";
          if (t !== "inlineStr" && empty) val = undefined;
          else if (t === "s") val = v ? shared[+v.textContent] : undefined;
          else if (t === "inlineStr") val = tags(c, "t").map(x => x.textContent).join("");
          else if (t === "str") val = v ? v.textContent : undefined;
          else if (t === "b") val = v ? v.textContent === "1" : undefined;
          else if (t === "e") val = { error: v ? v.textContent : "#ERR" };
          else val = v ? Number(v.textContent) : undefined;
          const m = /^([A-Z]+)(\d+)$/.exec(ref);
          if (m) maxRow = Math.max(maxRow, +m[2]);
          cells[ref] = { v: val, formula: !!f };
        });
        return {
          maxRow,
          cell: (col, row) => cells[(typeof col === "number" ? colLetters(col) : col) + row] || { v: undefined, formula: false },
        };
      }
    };
  }

  /* ---------- 3. transfer sheet → model ---------- */
  const norm = s => String(s == null ? "" : s).replace(/\s+/g, " ").trim().toLowerCase();
  const num = v => (typeof v === "number" && isFinite(v) ? v : null);
  const SECTIONS = {
    "net sales": "sales", "ebitda": "ebitda", "ebitda to net profit": "pnl", "cash flow items": "cash",
    "calculated cells (do not link)": "calc", "valuation inputs (link or type)": "inputs", "valuation": "valuation"
  };

  // P&L rows between EBITDA and net profit. "Depreciation & amortisation" (or "D&A") is one combined line (Nvidia);
  // other sheets have "Depreciation" and "Amortisation of intangibles" as two lines
  function pnlKey(lab) {
    if (/^(depreciation (&|and) amorti[sz]ation|d&a)\b/.test(lab)) return "da";
    return lab.startsWith("depreciation") ? "dep" : lab.startsWith("amortisation") || lab.startsWith("amortization") ? "amort"
      : lab.startsWith("net financial") ? "fin" : lab === "income tax" ? "tax" : null;
  }
  async function parseTransferSheet(buf, expectedTicker) {
    const errors = [], warnings = [];
    const wb = await readWorkbook(buf);
    const ws = await wb.sheet("Transfer sheet");
    if (!ws) {
      return { errors: [`No sheet called "Transfer sheet" was found. Sheets in this file: ${wb.sheetNames.join(", ")}.`], warnings };
    }
    const B = r => norm(ws.cell("B", r).v);
    const D = r => ws.cell("D", r).v;

    // settings and header rows
    let headerRow = 0, statusRow = 0, fiscalYear = null, latestQuarter = null, checkCell = null, version = null, tickerCell = null;
    const titleCell = ws.cell("A", 1).v;
    for (let r = 1; r <= ws.maxRow; r++) {
      const lab = B(r);
      if (lab === "line item" && !headerRow) headerRow = r;
      else if (lab === "status" && headerRow && !statusRow) statusRow = r;
      else if (lab === "fiscal year") fiscalYear = num(D(r));
      else if (lab === "latest reported quarter") latestQuarter = D(r);
      else if ((lab === "company ticker" || lab === "ticker") && !headerRow) tickerCell = D(r);
      else if (lab.startsWith("check: any numbers in reported quarters")) checkCell = num(D(r));
      if (r <= 2) {
        for (let c = 1; c <= 20; c++) {
          const v = ws.cell(c, r).v;
          const m = typeof v === "string" && /template version\s*([\d.]+)/i.exec(v);
          if (m) version = m[1];
        }
      }
    }
    if (!headerRow || !statusRow) return { errors: ["Could not find the 'Line item' and 'Status' rows in the transfer sheet."], warnings };

    const firstHead = ws.cell(4, headerRow);
    if (firstHead.formula && firstHead.v === undefined)
      return { errors: ["The values in this file were not saved. Open it in Excel (or Numbers), save it, and upload again."], warnings };
    // A file Mr. Market changed and nobody has opened in Excel since still holds the old formula results.
    // The quarter statuses are formulas of "Latest reported quarter", so Mr. Market works them out the same way;
    // the sheet's own totals and value per share are left out because they are from before the change.
    const stale = wb.recalcPending;
    const latestText = String(latestQuarter == null ? "" : latestQuarter).trim();
    const latestFull = /^Q([1-4])\s+(\d{4})$/.exec(latestText), latestShort = /^Q([1-4])$/i.exec(latestText);
    const qIdx = lab => { const m = /^Q([1-4])\s+(\d{4})$/.exec(String(lab || "").trim()); return m ? +m[2] * 4 + +m[1] : null; };
    const STALE_ERR = "This file was updated by Mr. Market and has not been opened in Excel since. Open it in Excel (or Numbers), save it, and upload again.";
    const periods = [];
    let restated = 0;
    for (let c = 4; c < 40; c++) {
      const head = ws.cell(c, headerRow), label = head.v;
      if (label == null || norm(label) === "note" || norm(label) === "") break;
      const sCell = ws.cell(c, statusRow);
      let status = String(sCell.v || "");
      const L = String(label).trim(), kind = /^Q[1-4]/i.test(L) ? "Q" : "FY";
      if (stale && kind === "Q" && sCell.formula) {
        let now = null;
        if (latestFull && qIdx(L) != null) now = qIdx(L) <= qIdx(latestText) ? "Actual" : "Forecast";            // template 1.2
        else if (latestShort && +latestShort[1] < 4) now = +L[1] <= +latestShort[1] ? "Reported" : "Forecast"; // older templates
        if (now == null) return { errors: [STALE_ERR], warnings };
        if (now !== status) restated++;
        status = now;
      }
      periods.push({ col: c, label: L, status, kind, q: /^Q([1-4])/i.test(L) ? +L[1] : null });
    }
    if (!periods.length) return { errors: ["The period columns (Q1 … FY) could not be read."], warnings };
    const isFc = p => norm(p.status) === "forecast";

    // read lines by section and label
    const sales = [], ebitda = [], lines = {}, inputs = {}, sheetVals = {}, keyRow = {};
    let missingValues = 0;
    const rowValues = r => periods.map(p => {
      const cell = ws.cell(p.col, r);
      if (cell.formula && cell.v === undefined && isFc(p)) missingValues++;
      return num(cell.v);
    });
    let section = null;
    for (let r = statusRow + 1; r <= ws.maxRow; r++) {
      const raw = ws.cell("B", r).v, lab = norm(raw);
      if (!lab) continue;
      if (SECTIONS[lab] !== undefined) { section = SECTIONS[lab]; continue; }
      if (section === "sales") {
        if (lab === "total net sales") lines.totalSales = rowValues(r);
        else if (lab.startsWith("eliminations")) { lines.elim = rowValues(r); keyRow.elim = r; }
        else { sales.push({ name: String(raw).trim(), values: rowValues(r) }); keyRow["sales|" + String(raw).trim()] = r; }
      } else if (section === "ebitda") {
        if (lab === "total ebitda") lines.totalEbitda = rowValues(r);
        else if (lab.startsWith("central")) { lines.central = rowValues(r); keyRow.central = r; }
        else { ebitda.push({ name: String(raw).trim(), values: rowValues(r) }); keyRow["ebitda|" + String(raw).trim()] = r; }
      } else if (section === "pnl") {
        const k = pnlKey(lab);
        if (k) { lines[k] = rowValues(r); keyRow[k] = r; }
      } else if (section === "cash") {
        const k = lab === "capex" ? "capex" : lab.startsWith("increase in working capital") ? "nwc" : null;
        if (k) { lines[k] = rowValues(r); keyRow[k] = r; }
      } else if (section === "inputs") {
        const v = D(r);
        if (lab === "wacc") inputs.wacc = num(v);
        else if (lab === "terminal value method") inputs.method = v;
        else if (lab === "terminal growth") inputs.growth = num(v);
        else if (lab.startsWith("exit ev/ebitda")) inputs.multiple = num(v);
        else if (lab.startsWith("net debt")) inputs.netDebt = num(v);
        else if (lab.startsWith("lease liabilities")) inputs.leases = num(v);
        else if (lab.startsWith("earn-outs")) inputs.other = num(v);
        else if (lab.startsWith("equity investments")) inputs.investments = num(v);   // Nvidia: stakes in other companies, added to the value
        else if (lab.startsWith("shares outstanding")) inputs.shares = num(v);
        else if (lab.startsWith("share price")) inputs.price = num(v);
      } else if (section === "valuation") {
        if (lab === "value per share") sheetVals.vps = num(D(r));
        else if (lab === "enterprise value") sheetVals.ev = num(D(r));
      }
    }

    const tm = typeof titleCell === "string" && /\(([^)]+)\)\s*$/.exec(titleCell);
    const ticker = tickerCell != null && String(tickerCell).trim() ? String(tickerCell).trim() : tm ? tm[1].trim() : null;
    const company = typeof titleCell === "string" ? titleCell.replace(/^.*\u00b7\s*/, "").replace(/\s*\([^)]*\)\s*$/, "").trim() : null;
    // template 1.2: "Latest reported quarter" holds the full quarter (e.g. "Q3 2026"); older templates use a quarter + fiscal year
    const full = /^Q([1-4])\s+(\d{4})$/.exec(String(latestQuarter || "").trim());
    let basis;
    if (full) { basis = `Q${full[1]} ${full[2]}`; latestQuarter = `Q${full[1]}`; fiscalYear = +full[2]; }
    else {
      const firstQ = periods.find(p => p.kind === "Q" && norm(p.status) !== "actual");
      basis = latestQuarter && fiscalYear ? `${latestQuarter} ${firstQ ? firstQ.label.slice(3) : fiscalYear}` : null;
    }
    const model = {
      schema: 1, ticker, company, templateVersion: version, fiscalYear, latestQuarter, basis,
      periods: periods.map(({ label, status, kind, q }) => ({ label, status, kind, q })),
      segments: sales.map(s => s.name), sales, ebitda, lines, inputs, sheet: stale ? {} : sheetVals
    };

    // the first forecast year as quarters, where it is linked as a sum of four quarters of your model (=SUM(Valuation!H6:K6)):
    // used when the model moves into that year, so the quarters follow your model
    try {
      const fyP = periods.find(p => p.kind === "FY");
      if (fyP && Object.keys(keyRow).length) {
        const x = await sheetXmlText(buf, "Transfer sheet"), F = x ? sheetFormulas(x) : {}, rows = {};
        for (const [k, r] of Object.entries(keyRow)) {
          const f = F[colLetters(fyP.col) + r], q4 = f ? quarterLinks(f) : null;
          if (!q4) continue;
          const vals = await linkValues(wb, q4), fy = num(ws.cell(fyP.col, r).v);
          if (vals.every(v => v != null) && (fy == null || Math.abs(vals.reduce((a, b) => a + b, 0) - fy) <= Math.max(1, Math.abs(fy) * 0.001))) rows[k] = vals;
        }
        if (Object.keys(rows).length) model.fyQuarters = { label: fyP.label, rows };
      }
    } catch (e) { /* the even split is used instead */ }

    // ---------- checks ----------
    if (missingValues) errors.push("Some values were not saved in the file. Open it in Excel (or Numbers), save it, and upload again.");
    if (!sales.length) errors.push("No business areas were found under NET SALES.");
    const need = [...(lines.da ? [["da", "Depreciation & amortisation"]] : [["dep", "Depreciation"], ["amort", "Amortisation of intangibles"]]),
      ["tax", "Income tax"], ["capex", "Capex"], ["nwc", "Increase in working capital"]];
    const emptyCells = [];
    periods.forEach((p, i) => {
      if (!isFc(p)) return;
      sales.forEach(s => { if (s.values[i] == null) emptyCells.push(`${s.name} sales, ${p.label}`); });
      ebitda.forEach(s => { if (s.values[i] == null) emptyCells.push(`${s.name} EBITDA, ${p.label}`); });
      need.forEach(([k, n]) => { if (!lines[k] || lines[k][i] == null) emptyCells.push(`${n}, ${p.label}`); });
    });
    if (emptyCells.length) errors.push(`${emptyCells.length} forecast cell${emptyCells.length > 1 ? "s are" : " is"} empty, e.g. ${emptyCells.slice(0, 3).join("; ")}.`);
    if (inputs.wacc == null) errors.push("WACC is missing.");
    else if (inputs.wacc < 0.01 || inputs.wacc > 0.3) errors.push(`WACC of ${(inputs.wacc * 100).toFixed(1)}% looks wrong. Enter it as a percentage, e.g. 9%.`);
    const growthMethod = norm(inputs.method) === "terminal growth";
    if (!inputs.method) errors.push("The terminal value method is not chosen.");
    else if (growthMethod && inputs.growth == null) errors.push("Terminal growth is missing.");
    else if (growthMethod && inputs.wacc != null && inputs.growth >= inputs.wacc) errors.push("Terminal growth must be lower than the WACC.");
    else if (!growthMethod && inputs.multiple == null) errors.push("The exit EV/EBITDA multiple is missing.");
    if (!inputs.shares) errors.push("Shares outstanding is missing.");

    if (!version) warnings.push("No template version found. This may be an older transfer sheet.");
    if (expectedTicker && ticker && ticker.toUpperCase() !== expectedTicker.toUpperCase())
      warnings.push(`The sheet is for ${ticker}, but you are uploading it to ${expectedTicker}.`);
    if (checkCell && !stale) warnings.push(`${checkCell} reported-quarter cell${checkCell > 1 ? "s contain" : " contains"} numbers. Mr. Market ignores them.`);

    let result = null;
    if (!errors.length) {
      result = computeValuation(model);
      // totals in the sheet should match what Mr. Market calculates
      const off = (arr, calc) => !stale && arr && periods.some((p, i) => isFc(p) && arr[i] != null && Math.abs(arr[i] - calc[i]) > 1);
      if (off(lines.totalSales, result.sales)) warnings.push("Total net sales in the sheet differ from the sum of the business areas.");
      if (off(lines.totalEbitda, result.ebitda)) warnings.push("Total EBITDA in the sheet differs from the sum of the business areas.");
      if (!stale && sheetVals.vps != null && Math.abs(result.vps - sheetVals.vps) > Math.max(0.01, Math.abs(sheetVals.vps) * 0.005))
        warnings.push(`The sheet's own value per share (${sheetVals.vps.toFixed(2)}) differs from Mr. Market's (${result.vps.toFixed(2)}). Check that the valuation formulas are unchanged.`);
    }
    // recalc: the file still waits for Excel to recalculate; restated: quarter statuses Mr. Market corrected
    return { errors, warnings, model, result, recalc: stale ? { restated } : null };
  }

  /* ---------- 4. valuation (same method as the transfer sheet) ---------- */
  function computeValuation(model) {
    const P = model.periods, L = model.lines, I = model.inputs;
    const v = (arr, i) => (arr && arr[i] != null ? arr[i] : 0);
    const fq = P.filter(p => p.kind === "Q" && norm(p.status) === "forecast");
    const rep = fq.length ? Math.min(...fq.map(p => p.q)) - 1 : 4;
    const out = { sales: [], ebitda: [], ebit: [], fcf: [], t: [], df: [], pv: [], taxRate: [], capex: [], forecast: [] };
    let year = 0;
    P.forEach((p, i) => {
      const fc = norm(p.status) === "forecast";
      out.forecast.push(fc);
      const sales = model.sales.reduce((s, x) => s + v(x.values, i), 0) - v(L.elim, i);
      const ebitda = model.ebitda.reduce((s, x) => s + v(x.values, i), 0) - v(L.central, i);
      const da = v(L.dep, i) + v(L.amort, i) + v(L.da, i);
      const ebit = ebitda - da;
      const pbt = ebit - v(L.fin, i);
      const rate = pbt <= 0 ? 0 : v(L.tax, i) / pbt;
      const fcf = ebit * (1 - rate) + da - v(L.capex, i) - v(L.nwc, i);
      const t = p.kind === "Q" ? (p.q - rep - 0.5) / 4 : (4 - rep) / 4 + (year++) + 0.5;
      const df = 1 / Math.pow(1 + I.wacc, t);
      out.sales.push(fc ? sales : null); out.ebitda.push(fc ? ebitda : null); out.ebit.push(fc ? ebit : null);
      out.taxRate.push(fc ? rate : null); out.capex.push(fc ? v(L.capex, i) : null);
      out.fcf.push(fc ? fcf : null); out.t.push(fc ? t : null); out.df.push(fc ? df : null); out.pv.push(fc ? fcf * df : null);
    });
    const last = P.length - 1;
    out.sumPv = out.pv.reduce((s, x) => s + (x || 0), 0);
    const growth = norm(I.method) === "terminal growth";
    out.tv = growth ? out.fcf[last] * (1 + I.growth) / (I.wacc - I.growth) : out.ebitda[last] * I.multiple;
    out.tvYears = growth ? out.t[last] : out.t[last] + 0.5;
    out.pvTv = out.tv / Math.pow(1 + I.wacc, out.tvYears);
    out.ev = out.sumPv + out.pvTv;
    out.netDebt = I.netDebt || 0; out.leases = I.leases || 0; out.other = I.other || 0; out.investments = I.investments || 0;
    out.equity = out.ev - out.netDebt - out.leases - out.other + out.investments;
    out.vps = out.equity / I.shares;
    return out;
  }

  /* ---------- 5. historical data file (actuals/<TICKER>_actuals.xlsx) ---------- */
  // Returns {annual:{periods:[...], get(label)}, quarterly:{...}} with lines found by their label in column B.
  async function readActuals(buf) {
    const wb = await readWorkbook(buf);
    const out = {};
    for (const name of ["Annual", "Quarterly", "Segments"]) {
      const ws = await wb.sheet(name);
      if (!ws) continue;
      let hdr = 0;
      for (let r = 1; r <= Math.min(ws.maxRow, 10); r++) if (norm(ws.cell("B", r).v) === "line item") { hdr = r; break; }
      if (!hdr) continue;
      const periods = [];
      for (let c = 4; c < 60; c++) {
        const v = ws.cell(c, hdr).v;
        if (v == null || v === "" || /source|note/i.test(String(v))) break;
        periods.push(String(v).trim());
      }
      const rows = {};
      let section = "";
      for (let r = hdr + 1; r <= ws.maxRow; r++) {
        const raw = ws.cell("B", r).v, lab = norm(raw);
        if (!lab) continue;
        // section headers: upper-case text without a unit (e.g. "NET SALES BY BUSINESS AREA")
        if (ws.cell("C", r).v == null && String(raw) === String(raw).toUpperCase()) { section = lab; continue; }
        const key = name === "Segments" ? section + "|" + lab : lab;
        if (rows[key]) continue;
        rows[key] = periods.map((_, i) => num(ws.cell(4 + i, r).v));
      }
      out[name.toLowerCase()] = {
        periods,
        get(label) {
          const n = norm(label), keys = Object.keys(rows);
          const k = keys.find(x => x === n) || keys.find(x => x.startsWith(n));
          return k ? rows[k] : periods.map(() => null);
        },
        value(label, period) { const i = periods.indexOf(period); return i < 0 ? null : this.get(label)[i]; },
        // Segments: value("net sales by business area", "Fiber Solutions", "Q3 2026")
        seg(section, label, period) {
          const i = periods.indexOf(period); if (i < 0) return null;
          const sec = norm(section), lab = norm(label);
          const k = Object.keys(rows).find(x => x.startsWith(sec) && x.endsWith("|" + lab));
          return k ? rows[k][i] : null;
        }
      };
    }
    return out;
  }

  /* ---------- history (the 4 reported quarters in template 1.2) ---------- */
  function quartersBack(Q, n) {
    let q = +Q[1], y = +Q.slice(3); const out = [];
    for (let k = 0; k < n; k++) { out.unshift(`Q${q} ${y}`); if (q > 1) q--; else { q = 4; y--; } }
    return out;
  }
  // official figures for one quarter, in transfer-sheet terms
  function historyRow(A, Q) {
    const qv = k => (A && A.quarterly ? A.quarterly.value(k, Q) : null), S = A && A.segments;
    const sg = (sec, name) => (S ? S.seg(sec, name, Q) : null);
    return {
      sales: name => sg("net sales by business area", name), ebitda: name => sg("adjusted ebitda by business area", name),
      elim: sg("net sales by business area", "eliminations"), central: sg("adjusted ebitda by business area", "central costs & eliminations"),
      dep: qv("depreciation"), amort: qv("amortisation"), da: qv("d&a, total"), fin: qv("net financial costs"), tax: qv("income tax"),
      capex: qv("capex"), nwc: qv("increase in working capital (cash flow)"), hasData: qv("net sales") != null
    };
  }
  // fill every reported (actual) quarter of a model (JSON) with the official figures
  function refreshHistory(m, A) {
    m.periods.forEach((p, i) => {
      if (norm(p.status) !== "actual" || p.kind !== "Q") return;
      const h = historyRow(A, p.label);
      if (!h.hasData) return;
      m.sales.forEach(sg => { sg.values[i] = h.sales(sg.name); });
      m.ebitda.forEach(sg => { sg.values[i] = h.ebitda(sg.name); });
      ["elim", "central", "dep", "amort", "da", "fin", "tax", "capex", "nwc"].forEach(k2 => { if (m.lines[k2]) m.lines[k2][i] = h[k2]; });
    });
    return m;
  }
  // option 1 check: does the history in the user's sheet match the reported figures?
  function compareHistory(model, A) {
    const out = { diffs: [], empty: 0 };
    if (!A) return out;
    const f = x => Math.round(x).toLocaleString("en-US");
    model.periods.forEach((p, i) => {
      if (norm(p.status) !== "actual" || p.kind !== "Q") return;
      const Q = p.label, h = historyRow(A, Q);
      if (!h.hasData) return;
      const check = (what, u, o) => {
        if (u == null) { if (o != null) out.empty++; return; }
        if (o != null && Math.abs(u - o) > Math.max(1, Math.abs(o) * 0.01)) out.diffs.push(`${Q} ${what}: ${f(u)} in your sheet, ${f(o)} reported`);
      };
      model.sales.forEach(sg => check(`${sg.name} sales`, sg.values[i], h.sales(sg.name)));
      model.ebitda.forEach(sg => check(`${sg.name} EBITDA`, sg.values[i], h.ebitda(sg.name)));
      [["dep", "depreciation"], ["amort", "amortisation"], ["da", "depreciation & amortisation"], ["fin", "net financial costs"], ["tax", "income tax"], ["capex", "capex"], ["nwc", "working capital"]]
        .forEach(([k, n]) => model.lines[k] && check(n, model.lines[k][i], h[k]));
    });
    return out;
  }

  /* ---------- 6. roll a model forward with a reported quarter ----------
     Only facts change: the quarter becomes reported (actual figures), the balance sheet moves to the quarter end
     and the valuation date with it. All forecasts and valuation assumptions stay exactly as the user set them. */
  function rollForward(model, A, Q) {
    let i = model.periods.findIndex(p => p.label === Q && norm(p.status) === "forecast"), preRolled = null;
    // a model still in last year's layout moves into the new year first (when it was not moved at the year-end report)
    if (i < 0 && +Q[1] === 1) {
      const ry = yearRollInfo(model);
      if (ry && ry.year + 1 === +Q.slice(3)) {
        model = refreshHistory(rollYear(model), A); preRolled = +Q.slice(3);
        i = model.periods.findIndex(p => p.label === Q && norm(p.status) === "forecast");
      }
    }
    if (i < 0) {
      const ry = yearRollInfo(model, true);
      return { error: ry && ry.why ? `The model has no forecast for ${Q}. ${ry.why}` : `The model has no forecast for ${Q}` };
    }
    const layoutB = model.periods.some(p => norm(p.status) === "actual");
    if (+Q[1] === 4 && !layoutB) return { error: "At year-end this older transfer sheet needs to be updated by you", yearEnd: true };
    if (!A || !A.quarterly) return { error: "No historical data" };
    const qv = k => A.quarterly.value(k, Q), S = A.segments;
    const bs = { netDebt: qv("net debt"), leases: qv("lease liabilities"), other: qv("earn-outs"), shares: qv("shares outstanding") };
    if (model.inputs.investments != null) bs.investments = qv("equity investments");
    if (Object.values(bs).some(v => v == null)) return { error: `Balance sheet for ${Q} is missing in the historical data` };
    if (qv("net sales") == null) return { error: `Net sales for ${Q} are missing` };
    const clone = x => JSON.parse(JSON.stringify(x));
    // value bridge, one change at a time
    const base = computeValuation(model), sh0 = model.inputs.shares;
    const mA = clone(model); mA.periods[i].status = layoutB ? "Actual" : "Reported";
    const v1 = computeValuation(mA).vps;
    const cashRemoved = -(base.pv[i] || 0) / sh0, time = v1 - base.vps - cashRemoved;
    const mB = clone(mA); mB.inputs.netDebt = bs.netDebt;
    const v2 = computeValuation(mB).vps;
    const m = clone(mA); Object.assign(m.inputs, bs);
    // actual figures in the reported column (for reference; the valuation only uses forecast periods)
    m.sales.forEach(sg => { sg.values[i] = S ? S.seg("net sales by business area", sg.name, Q) : null; });
    m.ebitda.forEach(sg => { sg.values[i] = S ? S.seg("adjusted ebitda by business area", sg.name, Q) : null; });
    const set = (k, v) => { if (m.lines[k]) m.lines[k][i] = v == null ? null : v; };
    set("elim", S ? S.seg("net sales by business area", "eliminations", Q) : null);
    set("central", S ? S.seg("adjusted ebitda by business area", "central costs & eliminations", Q) : null);
    set("dep", qv("depreciation")); set("amort", qv("amortisation")); set("da", qv("d&a, total")); set("fin", qv("net financial costs"));
    set("tax", qv("income tax")); set("capex", qv("capex")); set("nwc", qv("increase in working capital (cash flow)"));
    m.latestQuarter = layoutB ? Q : "Q" + m.periods[i].q; m.basis = Q;
    refreshHistory(m, A);
    // after the year-end report the model moves into the new year (as the transfer sheet does)
    let out = m, rolledInto = preRolled;
    if (+Q[1] === 4 && layoutB && yearRollInfo(m)) { out = refreshHistory(rollYear(m), A); rolledInto = +Q.slice(3) + 1; }
    const fin = computeValuation(out);
    out.valueBridge = { quarter: Q, base: base.vps, time, cash: cashRemoved + (v2 - v1), other: fin.vps - v2, final: fin.vps };
    return { model: out, result: fin, rolledInto };
  }

  /* ---------- 6b. move a model into the next year ----------
     Template 1.2 has last year's four quarters, this year's four quarters and seven forecast years. Once all four
     quarters of this year are reported, the layout moves one year on: this year's quarters become last year, your
     forecast for next year is split evenly over its four quarters, the forecast years after it move one column
     left, and one forecast year is added at the end: the last year grown at your terminal growth rate (0% if none).
     Under the terminal growth method that leaves the value unchanged; your quarterly split can be relinked later. */
  const QRE = /^Q([1-4])\s+(\d{4})$/, FYRE = /^FY\s+(\d{4})$/;
  function yearRollInfo(model, explain) {
    const P = model.periods || [], no = why => (explain ? { why } : null);
    if (P.length !== 15) return no("Its transfer sheet does not have the template 1.2 layout: download the transfer sheet for the new year and link it to your model");
    const qm = P.slice(0, 8).map(p => QRE.exec(p.label)), fm = P.slice(8).map(p => FYRE.exec(p.label));
    if (qm.some(x => !x) || fm.some(x => !x)) return no("Its transfer sheet does not have the template 1.2 layout: download the transfer sheet for the new year and link it to your model");
    const Y = +qm[4][2];
    const ok = qm.every((x, k) => +x[1] === k % 4 + 1 && +x[2] === (k < 4 ? Y - 1 : Y)) && fm.every((x, k) => +x[1] === Y + 1 + k);
    if (!ok) return no("Its period columns are not in the usual order");
    if (P.slice(4, 8).some(p => norm(p.status) !== "actual")) return no(`Not all quarters of ${Y} are reported in it yet`);
    return { year: Y };
  }
  function rollYear(model) {
    const Y = yearRollInfo(model).year, m = JSON.parse(JSON.stringify(model)), I = m.inputs || {};
    const g = typeof I.growth === "number" && isFinite(I.growth) ? I.growth : 0;
    // your own quarters for the year, when the sheet linked it as a sum of four quarters of your model
    const own = m.fyQuarters && m.fyQuarters.label === `FY ${Y + 1}` ? m.fyQuarters.rows : {};
    const roll = (a, key) => {
      if (!Array.isArray(a) || a.length !== 15) return a;
      const fy = a[8], last = a[14], q = own[key];
      return [...a.slice(4, 8), ...[0, 1, 2, 3].map(j => (q ? q[j] : fy == null ? null : fy / 4)), ...a.slice(9, 15), last == null ? null : last * (1 + g)];
    };
    m.periods = [
      ...[1, 2, 3, 4].map(q => ({ label: `Q${q} ${Y}`, status: "Actual", kind: "Q", q })),
      ...[1, 2, 3, 4].map(q => ({ label: `Q${q} ${Y + 1}`, status: "Forecast", kind: "Q", q })),
      ...[2, 3, 4, 5, 6, 7, 8].map(k => ({ label: `FY ${Y + k}`, status: "Forecast", kind: "FY", q: null }))];
    m.sales.forEach(x => { x.values = roll(x.values, "sales|" + x.name); });
    m.ebitda.forEach(x => { x.values = roll(x.values, "ebitda|" + x.name); });
    Object.keys(m.lines || {}).forEach(k => { m.lines[k] = roll(m.lines[k], k); });
    m.yearRolled = { from: Y, to: Y + 1, growth: g };
    if (Object.keys(own).length) m.yearRolled.split = Object.keys(own).length;
    delete m.fyQuarters;
    return m;
  }


  // use the quarterly split read from your file (rollSheetYear's split: {"sales|Fiber Solutions": [q1..q4], "dep": [...]})
  function applySplit(model, split) {
    if (!split || !Object.keys(split).length) return model;
    const m = JSON.parse(JSON.stringify(model)), Y = m.yearRolled && m.yearRolled.to;
    const idx = [1, 2, 3, 4].map(q => m.periods.findIndex(p => p.label === `Q${q} ${Y}` && norm(p.status) === "forecast"));
    if (!Y || idx.every(i => i < 0)) return model;
    Object.entries(split).forEach(([key, vals]) => {
      const [k, name] = key.split("|"), list = k === "sales" ? m.sales : k === "ebitda" ? m.ebitda : null;
      const arr = list ? (list.find(x => norm(x.name) === norm(name)) || {}).values : m.lines[k];
      if (arr) idx.forEach((i, j) => { if (i >= 0) arr[i] = vals[j]; });
    });
    m.yearRolled.split = Object.keys(split).length;
    return m;
  }

  /* ---------- 7. writing: change a few cells in an .xlsx, keep everything else as it is ---------- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  const crc32 = u8 => { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  async function deflateRaw(u8) {
    const stream = new Blob([u8]).stream().pipeThrough(new CompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }
  function zipEntries(buf) {
    const dv = new DataView(buf), u8 = new Uint8Array(buf), dec = new TextDecoder();
    let eocd = -1;
    for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error("Not a zip file");
    const n = dv.getUint16(eocd + 10, true); let p = dv.getUint32(eocd + 16, true); const out = [];
    for (let k = 0; k < n; k++) {
      const e = { flags: dv.getUint16(p + 8, true), method: dv.getUint16(p + 10, true), time: dv.getUint16(p + 12, true), date: dv.getUint16(p + 14, true),
        crc: dv.getUint32(p + 16, true), csize: dv.getUint32(p + 20, true), size: dv.getUint32(p + 24, true) };
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      e.nameBytes = u8.slice(p + 46, p + 46 + nl); e.name = dec.decode(e.nameBytes);
      const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
      e.data = u8.slice(start, start + e.csize);
      out.push(e); p += 46 + nl + xl + cl;
    }
    return out;
  }
  async function entryText(e) { return new TextDecoder().decode(e.method === 8 ? await inflateRaw(e.data) : e.data); }
  async function setEntryText(e, text) {
    const raw = new TextEncoder().encode(text);
    e.crc = crc32(raw); e.size = raw.length; e.data = await deflateRaw(raw); e.csize = e.data.length; e.method = 8;
  }
  function writeZip(entries) {
    const parts = [], central = []; let off = 0;
    entries.forEach(e => {
      const flags = e.flags & ~0x0008, h = new DataView(new ArrayBuffer(30));
      h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, flags, true); h.setUint16(8, e.method, true);
      h.setUint16(10, e.time, true); h.setUint16(12, e.date, true); h.setUint32(14, e.crc, true); h.setUint32(18, e.csize, true);
      h.setUint32(22, e.size, true); h.setUint16(26, e.nameBytes.length, true); h.setUint16(28, 0, true);
      parts.push(new Uint8Array(h.buffer), e.nameBytes, e.data);
      const c = new DataView(new ArrayBuffer(46));
      c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, flags, true); c.setUint16(10, e.method, true);
      c.setUint16(12, e.time, true); c.setUint16(14, e.date, true); c.setUint32(16, e.crc, true); c.setUint32(20, e.csize, true); c.setUint32(24, e.size, true);
      c.setUint16(28, e.nameBytes.length, true); c.setUint32(42, off, true);
      central.push(new Uint8Array(c.buffer), e.nameBytes);
      off += 30 + e.nameBytes.length + e.data.length;
    });
    const cdSize = central.reduce((s2, x) => s2 + x.length, 0), end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, entries.length, true); end.setUint16(10, entries.length, true);
    end.setUint32(12, cdSize, true); end.setUint32(16, off, true);
    return new Blob([...parts, ...central, new Uint8Array(end.buffer)]);
  }
  const escXml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const refParts = ref => { const m = /^([A-Z]+)(\d+)$/.exec(ref); return { col: colNum(m[1]), row: +m[2] }; };
  function inRange(ref, range) {
    const [a, b] = range.split(":"); const r = refParts(ref), A1 = refParts(a), B1 = refParts(b || a);
    return r.col >= A1.col && r.col <= B1.col && r.row >= A1.row && r.row <= B1.row;
  }
  // move the relative references of a formula by (dc, dr), as Excel does when a formula is copied
  function shiftFormula(f, dc, dr) {
    if (/\[/.test(f)) throw new Error("external or table reference");
    const bare = f.replace(/"[^"]*"|'[^']*'/g, "");
    if (/(^|[^A-Za-z0-9_$])\$?[A-Z]{1,3}:\$?[A-Z]{1,3}(?![A-Za-z0-9_(])|(^|[^A-Za-z0-9_$:])\$?\d+:\$?\d+(?![0-9])/.test(bare)) throw new Error("whole-column or whole-row reference");
    return f.replace(/("[^"]*"|'[^']*')|(\$?)([A-Z]{1,3})(\$?)(\d{1,7})(?![A-Za-z0-9_(])/g, (m0, quoted, c$, col, r$, row, off, str) => {
      if (quoted) return quoted;
      const prev = off > 0 ? str[off - 1] : "";
      if (/[A-Za-z0-9_.$]/.test(prev)) return m0;
      const nc = c$ ? colNum(col) : colNum(col) + dc, nr = r$ ? +row : +row + dr;
      if (nc < 1 || nr < 1) throw new Error("reference out of range");
      return `${c$}${colLetters(nc)}${r$}${nr}`;
    });
  }
  // edits: { "D22": {s: "Q3 2026"} | {v: 123} | {v: null} | {f: "DCF!F20/4"} (a formula, without "=") }
  function editSheetXml(xmlText, edits) {
    const pm = /<(\w+:)?sheetData[\s>/]/.exec(xmlText); if (!pm) throw new Error("Unexpected sheet format");
    const P = pm[1] || "", refs = Object.keys(edits);
    const cellsOf = x => { const o = {}; for (const m of x.matchAll(new RegExp(`<${P}c r="([A-Z]+\\d+)"(?=[\\s>/])[^>]*?(?:/>|>[\\s\\S]*?</${P}c>)`, "g"))) o[m[1]] = m[0]; return o; };
    const before = cellsOf(xmlText), expanded = new Set();
    const cellRe = ref => new RegExp(`<${P}c r="${ref}"(?=[\\s>/])[^>]*?(?:/>|>[\\s\\S]*?</${P}c>)`);
    const build = (ref, style, e) => {
      const s = style ? ` s="${style}"` : "";
      if (e.s != null) return `<${P}c r="${ref}"${s} t="inlineStr"><${P}is><${P}t>${escXml(e.s)}</${P}t></${P}is></${P}c>`;
      if (e.f != null) return `<${P}c r="${ref}"${s}><${P}f>${escXml(e.f)}</${P}f></${P}c>`;
      if (e.v == null || !isFinite(e.v)) return `<${P}c r="${ref}"${s}/>`;
      return `<${P}c r="${ref}"${s}><${P}v>${+(+e.v).toFixed(6)}</${P}v></${P}c>`;
    };
    // a shared formula is stored once (in its first cell) and reused by the cells next to it:
    // before that first cell is overwritten, every other cell of the group gets its own formula
    const unshare = (masterRef, masterXml) => {
      const fm = new RegExp(`<${P}f\\b([^>]*)>([\\s\\S]*?)</${P}f>`).exec(masterXml);
      const si = (/\bsi="(\d+)"/.exec(fm[1]) || [])[1], text = fm[2].replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      if (/\bt="array"/.test(fm[1])) throw new Error(`Cell ${masterRef} holds an array formula; the file was not changed`);
      const M = refParts(masterRef);
      for (const [ref, x] of Object.entries(cellsOf(xmlText))) {
        if (ref === masterRef || edits[ref]) continue;
        if (!new RegExp(`<${P}f\\b[^>]*\\bt="shared"[^>]*\\bsi="${si}"`).test(x) && !new RegExp(`<${P}f\\b[^>]*\\bsi="${si}"[^>]*\\bt="shared"`).test(x)) continue;
        const R = refParts(ref), nf = shiftFormula(text, R.col - M.col, R.row - M.row);
        const nx = x.replace(new RegExp(`<${P}f\\b[^>]*?(?:/>|>[\\s\\S]*?</${P}f>)`), `<${P}f>${escXml(nf)}</${P}f>`);
        xmlText = xmlText.replace(x, nx); expanded.add(ref);
      }
    };
    for (const ref of refs) {
      const m = cellRe(ref).exec(xmlText);
      if (m) {
        const old = m[0], sm = / s="(\d+)"/.exec(old.slice(0, old.indexOf(">") + 1));
        if (new RegExp(`<${P}f\\b[^>]*\\bref="`).test(old)) unshare(ref, old);
        xmlText = xmlText.replace(cellRe(ref), build(ref, edits[ref].style != null ? edits[ref].style : sm && sm[1], edits[ref]));
      } else {
        const { row, col } = refParts(ref);
        const rowRe = new RegExp(`<${P}row r="${row}"(?=[\\s>/])[^>]*?(/>|>[\\s\\S]*?</${P}row>)`);
        const rm = rowRe.exec(xmlText), cell = build(ref, edits[ref].style != null ? edits[ref].style : null, edits[ref]);
        if (rm) {
          let rowXml = rm[0];
          if (rm[1] === "/>") rowXml = rowXml.replace(/\/>$/, `>${cell}</${P}row>`);
          else {
            const cells = [...rowXml.matchAll(new RegExp(`<${P}c r="([A-Z]+)\\d+"`, "g"))];
            const next = cells.find(x => colNum(x[1]) > col);
            rowXml = next ? rowXml.replace(next[0], cell + next[0]) : rowXml.replace(new RegExp(`</${P}row>$`), cell + `</${P}row>`);
          }
          xmlText = xmlText.replace(rm[0], rowXml);
        } else {
          const rows = [...xmlText.matchAll(new RegExp(`<${P}row r="(\\d+)"`, "g"))], nxt = rows.find(x => +x[1] > row);
          const newRow = `<${P}row r="${row}">${cell}</${P}row>`;
          if (nxt) xmlText = xmlText.replace(nxt[0], newRow + nxt[0]);
          else if (new RegExp(`<${P}sheetData/>`).test(xmlText)) xmlText = xmlText.replace(`<${P}sheetData/>`, `<${P}sheetData>${newRow}</${P}sheetData>`);
          else xmlText = xmlText.replace(`</${P}sheetData>`, newRow + `</${P}sheetData>`);
        }
      }
    }
    // integrity check: every cell Mr. Market did not set must be exactly as before
    const after = cellsOf(xmlText);
    for (const [ref, x] of Object.entries(before)) {
      if (edits[ref] || expanded.has(ref)) continue;
      if (after[ref] !== x) throw new Error(`Cell ${ref} would have changed; the file was not changed`);
    }
    return { xml: xmlText, expanded: [...expanded] };
  }
  // every formula of a sheet as text (without "="), shared formulas written out for each cell
  const unXml = t => t.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
  function sheetFormulas(xmlText) {
    const out = {}, masters = {}, members = [];
    for (const m of xmlText.matchAll(/<(?:\w+:)?c r="([A-Z]+\d+)"(?=[\s>/])[^>]*?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g)) {
      const fm = m[2] && /<(?:\w+:)?f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?f>)/.exec(m[2]);
      if (!fm) continue;
      const attrs = fm[1], text = fm[2] != null ? unXml(fm[2]) : "", si = (/\bsi="(\d+)"/.exec(attrs) || [])[1];
      if (/\bt="shared"/.test(attrs) && si != null) { if (text) { masters[si] = { ref: m[1], text }; out[m[1]] = text; } else members.push([m[1], si]); }
      else out[m[1]] = text;
    }
    members.forEach(([ref, si]) => {
      const M = masters[si]; if (!M) return;
      const a = refParts(M.ref), b = refParts(ref);
      try { out[ref] = shiftFormula(M.text, b.col - a.col, b.row - a.row); } catch (e) { out[ref] = null; }
    });
    return out;
  }
  async function sheetXmlText(buf, sheetName) {
    const entries = zipEntries(buf), get = name => entries.find(e => e.name === name);
    const wbX = await entryText(get("xl/workbook.xml")), relX = await entryText(get("xl/_rels/workbook.xml.rels"));
    const sm = new RegExp(`<(?:\\w+:)?sheet [^>]*name="${sheetName}"[^>]*>`, "i").exec(wbX); if (!sm) return null;
    const rid = (/r:id="([^"]+)"/.exec(sm[0]) || /\bid="([^"]+)"/.exec(sm[0]) || [])[1];
    const tm = new RegExp(`<Relationship [^>]*Id="${rid}"[^>]*>`).exec(relX), target = tm && /Target="([^"]+)"/.exec(tm[0])[1];
    if (!target) return null;
    const e = get(target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, ""));
    return e ? entryText(e) : null;
  }
  async function editWorkbookCells(buf, sheetName, edits) {
    const entries = zipEntries(buf), get = name => entries.find(e => e.name === name);
    const wbE = get("xl/workbook.xml"), relE = get("xl/_rels/workbook.xml.rels");
    if (!wbE || !relE) throw new Error("This file has no Excel workbook inside");
    let wbX = await entryText(wbE); const relX = await entryText(relE);
    const sm = new RegExp(`<(?:\\w+:)?sheet [^>]*name="${sheetName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"[^>]*>`, "i").exec(wbX);
    if (!sm) throw new Error(`No sheet called "${sheetName}"`);
    const rid = (/r:id="([^"]+)"/.exec(sm[0]) || /\bid="([^"]+)"/.exec(sm[0]) || [])[1];
    const tm = new RegExp(`<Relationship [^>]*Id="${rid}"[^>]*>`).exec(relX), target = tm && /Target="([^"]+)"/.exec(tm[0])[1];
    if (!target) throw new Error("Sheet not found in the workbook");
    const path = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
    const shE = get(path); if (!shE) throw new Error("Sheet data not found");
    const res = editSheetXml(await entryText(shE), edits);
    await setEntryText(shE, res.xml);
    // Excel recalculates everything when the file is opened
    if (/<(\w+:)?calcPr\b/.test(wbX)) wbX = wbX.replace(/<((?:\w+:)?calcPr)\b([^>]*?)(\/?)>/, (m0, tag, attrs, sl) => `<${tag}${attrs.replace(/\sfullCalcOnLoad="[^"]*"/, "")} fullCalcOnLoad="1"${sl}>`);
    else wbX = wbX.replace(/(<(?:\w+:)?extLst|<\/(?:\w+:)?workbook>)/, `<calcPr fullCalcOnLoad="1"/>$1`);
    await setEntryText(wbE, wbX);
    // the calculation chain would point at cells that are no longer formulas: let Excel rebuild it
    const cc = entries.findIndex(e => e.name === "xl/calcChain.xml");
    if (cc >= 0) {
      entries.splice(cc, 1);
      await setEntryText(relE, relX.replace(/<Relationship [^>]*Target="[^"]*calcChain\.xml"[^>]*\/>/, ""));
      const ctE = get("[Content_Types].xml");
      if (ctE) await setEntryText(ctE, (await entryText(ctE)).replace(/<Override [^>]*PartName="\/xl\/calcChain\.xml"[^>]*\/>/, ""));
    }
    return { blob: writeZip(entries), expanded: res.expanded };
  }

  /* ---------- 8. put a reported quarter into a transfer sheet (Mr. Market's cells only) ----------
     Apply (default): the reported quarter's cells get the official figures (your links in that quarter are replaced,
       the quarter is done), "Latest reported quarter" and the balance sheet move to the quarter end, and any empty
       earlier reported cells are filled in.
     opts.historyOnly: only the reported cells up to Q (used when you upload your own update).
     Reported cells that are empty or differ from the reported figures get the reported figures. */
  // balance sheet items Mr. Market keeps up to date in a transfer sheet, from the historical file's quarter
  const BS_NAMES = { netDebt: "Net debt", leases: "Lease liabilities", other: "Earn-outs & options", shares: "Shares outstanding", investments: "Equity investments" };
  function balanceAt(A, Q) {
    const qv = k => A.quarterly.value(k, Q);
    return { netDebt: qv("net debt"), leases: qv("lease liabilities"), other: qv("earn-outs"), shares: qv("shares outstanding"), investments: qv("equity investments") };
  }
  // the quarter's last day for the date in the notes: calendar quarter ends, or the company's own (opts.quarterEnd, e.g. Nvidia "25 Oct 2026")
  const quarterDay = (Q, opts) => opts && opts.quarterEnd ? opts.quarterEnd(Q) : { 1: "31 Mar", 2: "30 Jun", 3: "30 Sep", 4: "31 Dec" }[+Q[1]] + " " + Q.slice(3);
  async function applyQuarterCore(buf, A, Q, opts = {}) {
    const wb = await readWorkbook(buf), ws = await wb.sheet("Transfer sheet");
    if (!ws) return { error: 'No sheet called "Transfer sheet"' };
    const B = r => norm(ws.cell("B", r).v);
    let headerRow = 0, statusRow = 0, latestRow = 0, fyRow = 0, stampRow = 0, section = null;
    const rows = { sales: {}, ebitda: {} }, inputs = {};
    for (let r = 1; r <= ws.maxRow; r++) {
      const lab = B(r), raw = String(ws.cell("B", r).v || "").trim();
      if (!lab) continue;
      if (lab === "line item" && !headerRow) { headerRow = r; continue; }
      if (lab === "status" && headerRow && !statusRow) { statusRow = r; continue; }
      if (lab === "latest reported quarter") { latestRow = r; continue; }
      if (lab === "fiscal year") { fyRow = r; continue; }
      if (lab.startsWith("actuals filled in by mr. market")) { stampRow = r; continue; }
      if (SECTIONS[lab] !== undefined) { section = SECTIONS[lab]; continue; }
      if (section === "sales") { if (lab.startsWith("eliminations")) rows.elim = r; else if (lab !== "total net sales") rows.sales[raw] = r; }
      else if (section === "ebitda") { if (lab.startsWith("central")) rows.central = r; else if (lab !== "total ebitda") rows.ebitda[raw] = r; }
      else if (section === "pnl") {
        const k = pnlKey(lab); if (k) rows[k] = r;
      } else if (section === "cash") { if (lab === "capex") rows.capex = r; else if (lab.startsWith("increase in working capital")) rows.nwc = r; }
      else if (section === "inputs") {
        if (lab.startsWith("net debt")) inputs.netDebt = r; else if (lab.startsWith("lease liabilities")) inputs.leases = r;
        else if (lab.startsWith("earn-outs")) inputs.other = r; else if (lab.startsWith("shares outstanding")) inputs.shares = r;
        else if (lab.startsWith("equity investments")) inputs.investments = r;
      }
    }
    if (!headerRow || !latestRow) return { error: "The transfer sheet layout was not recognised" };
    const qi = lab => { const m = /^Q([1-4])\s+(\d{4})$/.exec(String(lab || "").trim()); return m ? +m[2] * 4 + +m[1] : null; };
    const full = qi(ws.cell("D", latestRow).v) != null;
    const edits = {}, replaced = [], bsChanged = {}, corrected = [];
    if (!opts.historyOnly && +Q[1] === 4 && !full) return { error: "At year-end this older transfer sheet needs to be updated by you", yearEnd: true };
    if (opts.historyOnly && full) {
      // the balance sheet belongs to Mr. Market: make it match the sheet's latest reported quarter
      const bs = balanceAt(A, Q), day = quarterDay(Q, opts);
      Object.entries(inputs).forEach(([k, r]) => {
        if (bs[k] == null) return;
        const cur = ws.cell("D", r);
        if (!cur.formula && num(cur.v) != null && Math.abs(num(cur.v) - bs[k]) < (k === "shares" ? 0.005 : 0.5)) return;
        if (cur.formula) replaced.push(BS_NAMES[k]);
        edits["D" + r] = { v: bs[k] }; bsChanged[k] = bs[k];
        const note = ws.cell("E", r).v;
        if (typeof note === "string" && /\d{1,2} [A-Z][a-z]{2} \d{4}/.test(note)) edits["E" + r] = { s: note.replace(/\d{1,2} [A-Z][a-z]{2} \d{4}/, day) };
      });
    }
    if (!opts.historyOnly) {
      if (full) edits["D" + latestRow] = { s: Q };
      else {
        const fy = num(ws.cell("D", fyRow).v);
        if (fy !== +Q.slice(3)) return { error: `The sheet's fiscal year (${fy}) does not match ${Q}` };
        edits["D" + latestRow] = { s: Q.slice(0, 2) };
      }
      const bs = balanceAt(A, Q), day = quarterDay(Q, opts);
      if (Object.keys(inputs).some(k => bs[k] == null)) return { error: `The balance sheet for ${Q} is missing in the historical data` };
      Object.entries(inputs).forEach(([k, r]) => {
        if (ws.cell("D", r).formula) replaced.push(BS_NAMES[k]);
        edits["D" + r] = { v: bs[k] };
        const note = ws.cell("E", r).v;
        if (typeof note === "string" && /\d{1,2} [A-Z][a-z]{2} \d{4}/.test(note)) edits["E" + r] = { s: note.replace(/\d{1,2} [A-Z][a-z]{2} \d{4}/, day) };
      });
    }
    if (full) {
      if (stampRow) edits["D" + stampRow] = { s: Q };
      let found = false;
      for (let c = 4; c < 40; c++) {
        const lab = ws.cell(c, headerRow).v; if (lab == null) break;
        const k = qi(lab); if (k == null || k > qi(Q)) continue;
        const col = colLetters(c), isNew = !opts.historyOnly && k === qi(Q);
        if (k === qi(Q)) found = true;
        const h = historyRow(A, String(lab).trim());
        if (!h.hasData) continue;
        const put = (r, val) => {
          if (!r) return;
          const cur = ws.cell(c, r), has = cur.formula || cur.v != null;
          if (!isNew && has) {
            // reported figures come from Mr. Market: keep a cell only when it already matches what was reported
            const cv = num(cur.v);
            if (val == null || (cv != null && Math.abs(cv - val) <= Math.max(1, Math.abs(val) * 0.01))) return;
            corrected.push(`${String(lab).trim()} ${B(r) ? String(ws.cell("B", r).v).trim() : ""}`.trim());
          }
          edits[col + r] = val == null ? { s: "n/a" } : { v: val };
        };
        Object.entries(rows.sales).forEach(([n, r]) => put(r, h.sales(n)));
        Object.entries(rows.ebitda).forEach(([n, r]) => put(r, h.ebitda(n)));
        ["elim", "central", "dep", "amort", "da", "fin", "tax", "capex", "nwc"].forEach(k2 => put(rows[k2], h[k2]));
      }
      if (!found) return { error: `The sheet has no column for ${Q}` };
    }
    if (!Object.keys(edits).length) return { bytes: null, unchanged: true };
    try { const r = await editWorkbookCells(buf, "Transfer sheet", edits); return { bytes: r.blob, edits: Object.keys(edits).length, replaced, expanded: r.expanded, bsChanged, corrected }; }
    catch (e) { return { error: e.message || String(e) }; }
  }

  /* ---------- 9. move a transfer sheet into the next year (Mr. Market's cells and the period columns) ----------
     Same move as rollYear for the model: headers +1 year, this year's reported quarters become last year,
     the next year's forecast cell (your link) is split over the new year's quarters as "=(your link)/4", the later
     forecast years keep your links one column further left, and the new last year is "=previous year × (1 + terminal
     growth)". A blank template just gets the new headers and the reported quarters. Your own DCF sheets are not touched. */
  async function rollSheetYear(buf, A) {
    const wb = await readWorkbook(buf), ws = await wb.sheet("Transfer sheet");
    if (!ws) return { error: 'No sheet called "Transfer sheet"' };
    const B = r => norm(ws.cell("B", r).v);
    let headerRow = 0, statusRow = 0, latestRow = 0, tgRow = 0, section = null;
    const inputRows = [];                                   // forecast rows: Mr. Market fills their reported quarters
    const rowKey = {};
    for (let r = 1; r <= ws.maxRow; r++) {
      const lab = B(r), raw = String(ws.cell("B", r).v || "").trim();
      if (!lab) continue;
      if (lab === "line item" && !headerRow) { headerRow = r; continue; }
      if (lab === "status" && headerRow && !statusRow) { statusRow = r; continue; }
      if (lab === "latest reported quarter") { latestRow = r; continue; }
      if (SECTIONS[lab] !== undefined) { section = SECTIONS[lab]; continue; }
      if (section === "sales" && lab !== "total net sales") { inputRows.push(r); rowKey[r] = lab.startsWith("eliminations") ? ["elim"] : ["sales", raw]; }
      else if (section === "ebitda" && lab !== "total ebitda") { inputRows.push(r); rowKey[r] = lab.startsWith("central") ? ["central"] : ["ebitda", raw]; }
      else if (section === "pnl") {
        const k = pnlKey(lab);
        if (k) { inputRows.push(r); rowKey[r] = [k]; }
      } else if (section === "cash") {
        const k = lab === "capex" ? "capex" : lab.startsWith("increase in working capital") ? "nwc" : null;
        if (k) { inputRows.push(r); rowKey[r] = [k]; }
      } else if (section === "inputs" && lab === "terminal growth") tgRow = r;
    }
    if (!headerRow || !statusRow || !latestRow) return { error: "The transfer sheet layout was not recognised" };
    // template 1.2: D–G last year's quarters, H–K this year's, L–R seven forecast years
    const labs = []; for (let c = 4; c <= 18; c++) labs.push(String(ws.cell(c, headerRow).v || "").trim());
    const qm = labs.slice(0, 8).map(l => QRE.exec(l)), fm = labs.slice(8).map(l => FYRE.exec(l));
    if (qm.some(x => !x) || fm.some(x => !x)) return { error: "This transfer sheet does not have the template 1.2 columns, so Mr. Market cannot move it into the new year" };
    const Y = +qm[4][2];
    if (String(ws.cell("D", latestRow).v || "").trim() !== `Q4 ${Y}`) return { error: `${Y} is not fully reported in this transfer sheet yet` };
    const xmlText = await sheetXmlText(buf, "Transfer sheet"), F = xmlText ? sheetFormulas(xmlText) : {};
    const L = colLetters, edits = {};
    // a cell's style number in the sheet XML (to give the new year's quarters the forecast colour of your forecast years)
    const styleOf = ref => { const m = xmlText && new RegExp(`<(?:\\w+:)?c r="${ref}"(?=[\\s>/])([^>]*)>`).exec(xmlText); const s2 = m && / s="(\d+)"/.exec(m[1]); return s2 ? s2[1] : null; };
    // a link that points at the transfer sheet itself would point at the wrong year once moved
    const local = f => /(^|[^A-Za-z0-9_.!$'\]])\$?[A-Z]{1,3}\$?\d+(?![A-Za-z0-9_(!])/.test(
      f.replace(/"[^"]*"/g, "").replace(/(?:'[^']*'|\[[^\]]*\][A-Za-z0-9_.]*|[A-Za-z0-9_.]+)!\$?[A-Z]{1,3}\$?\d+(?::\$?[A-Z]{1,3}\$?\d+)?/g, ""));
    const content = (c, r) => {                                // what a cell holds: {f} | {v} | {s} | null
      const ref = L(c) + r, cell = ws.cell(c, r);
      if (cell.formula) { const f = F[ref]; if (f == null) throw new Error(`Cell ${ref} could not be read`); return { f }; }
      if (typeof cell.v === "number") return { v: cell.v };
      if (cell.v != null && String(cell.v).trim() !== "") return { s: String(cell.v) };
      return null;
    };
    try {
      // headers and the company's own fiscal periods (rows between the header and Status)
      for (let c = 4; c <= 18; c++) {
        const l = labs[c - 4];
        edits[L(c) + headerRow] = { s: l.replace(/\d{4}/, y => String(+y + 1)) };
        for (let r = headerRow + 1; r < statusRow; r++) {
          const v = ws.cell(c, r).v;
          if (typeof v === "string" && /\d{4}/.test(v)) edits[L(c) + r] = { s: v.replace(/\d{4}/, y => String(+y + 1)) };
        }
      }
      // the note on the company's own fiscal year (Nvidia) names example years
      for (let r = 1; r < headerRow; r++) {
        const v = ws.cell("B", r).v;
        if (typeof v === "string" && /columns use calendar years/i.test(v)) edits["B" + r] = { s: v.replace(/\d{4}/g, y => String(+y + 1)) };
      }
      const linked = [], split = {};
      for (const r of inputRows) {
        const [k, name] = rowKey[r];
        // D–G: the reported quarters of the year just ended, from the historical data (else as they were in H–K)
        for (let j = 0; j < 4; j++) {
          const h = historyRow(A, `Q${j + 1} ${Y}`), v = h.hasData ? (name ? h[k](name) : h[k]) : undefined;
          const was = content(8 + j, r);
          edits[L(4 + j) + r] = v === undefined ? (was && !was.f ? was : { v: null }) : v == null ? { s: "n/a" } : { v };
        }
        // H–K: next year's forecast over its quarters. A link that sums four quarters in your model
        // (=SUM(Valuation!H6:K6)) becomes one link per quarter; any other link or number is split evenly
        const nx = content(12, r), q4 = nx && nx.f != null ? quarterLinks(nx.f) : null;
        if (q4) {
          // the four quarters as your model has them now (the values Excel saved), so Mr. Market's copy matches the file
          const vals = await linkValues(wb, q4);
          const fy = num(ws.cell(12, r).v);
          if (vals.every(v => v != null) && (fy == null || Math.abs(vals.reduce((a, b) => a + b, 0) - fy) <= Math.max(1, Math.abs(fy) * 0.001)))
            split[rowKey[r].join("|")] = vals;
        }
        for (let j = 0; j < 4; j++) {
          edits[L(8 + j) + r] = !nx ? { v: null } : q4 ? { f: q4[j] } : nx.f != null ? { f: `(${nx.f})/4` } : nx.v != null ? { v: nx.v / 4 } : { v: null };
          const st = styleOf("L" + r); if (st != null) edits[L(8 + j) + r].style = st;
        }
        if (nx && nx.f != null && local(nx.f)) throw new Error(`L${r} refers to a cell in the transfer sheet itself`);
        // L–Q: the later forecast years, one column left; R: the new last year
        for (let c = 12; c <= 17; c++) {
          const x = content(c + 1, r);
          if (x && x.f != null && local(x.f)) throw new Error(`${L(c + 1)}${r} refers to a cell in the transfer sheet itself`);
          edits[L(c) + r] = x || { v: null };
          if (x && x.f != null) linked.push(r);
        }
        const last = content(18, r);
        edits["R" + r] = last ? { f: `Q${r}*(1+N($D$${tgRow || 1}))` } : { v: null };
        if (last && !tgRow) edits["R" + r] = { f: `Q${r}` };
      }
      const res = await editWorkbookCells(buf, "Transfer sheet", edits);
      return { bytes: res.blob, year: Y + 1, split };
    } catch (e) {
      return { error: `This transfer sheet could not be moved into ${Y + 1} (${e.message || e}). Download the ${Y + 1} transfer sheet and link it to your model` };
    }
  }
  // cached values of single-cell links such as "Valuation!H6" or "-'My DCF'!$H$6" (null where unknown)
  async function linkValues(wb, links) {
    return Promise.all(links.map(async lk => {
      const m = /^(-?)(?:'([^']*)'|([A-Za-z0-9_.]+))!\$?([A-Z]{1,3})\$?(\d+)$/.exec(lk); if (!m) return null;
      const sh = await wb.sheet(m[2] != null ? m[2].replace(/''/g, "'") : m[3]); if (!sh) return null;
      const v = num(sh.cell(m[4], +m[5]).v); return v == null ? null : m[1] ? -v : v;
    }));
  }
  // "SUM(Valuation!H6:K6)" or "-SUM('My DCF'!$H$6:$K$6)" → the four single-cell links, else null
  function quarterLinks(f) {
    const m = /^\s*(-?)\s*SUM\(\s*((?:'[^']*'|[A-Za-z0-9_.]+)!)(\$?)([A-Z]{1,3})(\$?)(\d+):\$?([A-Z]{1,3})\$?(\d+)\s*\)\s*$/i.exec(f);
    if (!m || m[6] !== m[8]) return null;
    const c0 = colNum(m[4].toUpperCase()), c1 = colNum(m[7].toUpperCase());
    if (c1 - c0 !== 3) return null;
    return [0, 1, 2, 3].map(k => `${m[1]}${m[2]}${m[3]}${colLetters(c0 + k)}${m[5]}${m[6]}`);
  }
  // read the sheet's year: { thisYear, latest } (template 1.2: "this year" = the year of column H)
  async function sheetYear(buf) {
    const wb = await readWorkbook(buf), ws = await wb.sheet("Transfer sheet");
    if (!ws) return null;
    let headerRow = 0, latest = null;
    for (let r = 1; r <= ws.maxRow; r++) {
      const lab = norm(ws.cell("B", r).v);
      if (lab === "line item" && !headerRow) headerRow = r;
      else if (lab === "latest reported quarter") latest = String(ws.cell("D", r).v || "").trim();
    }
    const h = headerRow && QRE.exec(String(ws.cell("H", headerRow).v || "").trim());
    return h ? { thisYear: +h[2], latest } : null;
  }
  // apply a reported quarter, moving the sheet into the new year where needed (after Q4, or before a Q1 if not yet done)
  async function applyQuarterToSheet(buf, A, Q, opts = {}) {
    let rolledBefore = null, splitBefore = null;
    if (!opts.historyOnly && +Q[1] === 1) {
      const sy = await sheetYear(buf);
      if (sy && sy.thisYear + 1 === +Q.slice(3)) {
        const rr = await rollSheetYear(buf, A);
        if (rr.error) return { error: rr.error };
        buf = await rr.bytes.arrayBuffer(); rolledBefore = rr.year; splitBefore = rr.split;
      }
    }
    const res = await applyQuarterCore(buf, A, Q, opts);
    if (res.error) return res;
    if (rolledBefore) { res.rolledInto = rolledBefore; res.split = splitBefore; if (!res.bytes) res.bytes = new Blob([buf]); }
    if (!opts.historyOnly && +Q[1] === 4) {
      const sy = await sheetYear(buf);
      if (sy && sy.thisYear === +Q.slice(3)) {
        const rr = await rollSheetYear(res.bytes ? await res.bytes.arrayBuffer() : buf, A);
        if (rr.error) res.rollError = rr.error; else { res.bytes = rr.bytes; res.rolledInto = rr.year; res.split = rr.split; }
      }
    }
    return res;
  }

  window.MMModels = { VERSION: "0.44", readWorkbook, parseTransferSheet, computeValuation, readActuals, rollForward, refreshHistory, compareHistory, applyQuarterToSheet, rollSheetYear, rollYear, applySplit, yearRollInfo, quartersBack };
})();
