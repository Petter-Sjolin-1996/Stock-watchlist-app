/* Mr. Market – company page (rendering only; app.js handles data and actions) */
(function () {
  "use strict";
  const SEG_COLORS = ["#1B5FAA", "#5B8FD1", "#9CC0EA", "#7A4FB5", "#B79BDB", "#2E7D6B"];

  function niceStep(v) {
    if (v <= 0) return 1;
    const p = Math.pow(10, Math.floor(Math.log10(v)));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }
  // axis maximum that is a whole number of nice steps (4 or fewer gridlines)
  function niceMax(v) { const st = niceStep(v / 4); return Math.max(st, Math.ceil(v / st) * st); }
  const k = v => Math.abs(v) >= 1000 ? (v / 1000).toFixed(1).replace(/\.0$/, "") + "k" : Math.round(v).toString();

  /* ================= shared chart style ================= */
  const NAVY = "#13307A", LIGHT = "#8FB6E8", GREY = "#B4BAC4", ACT_BG = "#F3F4F6";
  const W = 780, H = 340;
  const label = (x, y, txt, o = {}) =>
    `<text x="${x}" y="${y}" text-anchor="${o.anchor || "middle"}" font-size="${o.size || 12}" font-weight="${o.weight || 400}" fill="${o.fill || "var(--ink)"}"${o.ls ? ` letter-spacing="${o.ls}"` : ""}${o.title ? ` class="has-tip"` : ""}>${o.title ? `<title>${o.title}</title>` : ""}${txt}</text>`;

  /* companies with their own fiscal year (Nvidia's ends in late January): every label is a calendar year or quarter,
     and the company's own period shows on hover, e.g. 2026 → "Nvidia FY2027 (Feb 2026 – Jan 2027)" */
  const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  function fiscalNote(fi, lab) {
    if (!fi) return "";
    const lag = fi.lag || 0, off = fi.fyOffset || 0, span = (y, a, b) => Math.floor(a / 12) === Math.floor(b / 12)
      ? `${MON[a % 12]}–${MON[b % 12]} ${y + Math.floor(b / 12)}` : `${MON[a % 12]} ${y + Math.floor(a / 12)} – ${MON[b % 12]} ${y + Math.floor(b / 12)}`;
    let m = /^(?:FY )?(\d{4})[AEF]?$/.exec(String(lab).trim());
    if (m) { const y = +m[1]; return `${fi.name} FY${y + off} (${span(y, lag, lag + 11)})`; }
    m = /^Q([1-4]) (\d{4})$/.exec(String(lab).trim());
    if (m) { const q = +m[1], y = +m[2], a = (q - 1) * 3 + lag; return `${fi.name} Q${q} FY${y + off} (${span(y, a, a + 2)})`; }
    return "";
  }
  const fiscalFoot = fi => fi ? `Calendar years. ${fi.name}'s fiscal year ends ${fi.lag === 1 ? "in late January" : `${fi.lag} months later`}: hover a year to see ${fi.name}'s own period` : "";

  /* waterfall from cash flows to equity value (same look as the key chart) */
  // very thin line from one waterfall box to the next, at the running total, so ups and downs are easy to follow
  const connector = (x1, x2, yy) => `<line x1="${x1}" x2="${x2}" y1="${yy}" y2="${yy}" stroke="var(--muted)" stroke-width="0.35"/>`;
  function waterfall(steps, h, VW = W) {
    const W = VW, l = 10, r = 10, t = 34, b = 46, cw = W - l - r, ch = H - t - b, FS = 10; // same font size as the key chart
    let run = 0, hi = 0;
    const bars = steps.map(s => {
      if (s.total) { run = s.value; hi = Math.max(hi, run); return { ...s, from: 0, to: s.value }; }
      const bar = { ...s, from: run, to: run + s.value }; run += s.value; hi = Math.max(hi, bar.from, bar.to); return bar;
    });
    const y = v => t + ch - v / (hi * 1.05) * ch, bw = cw / bars.length;
    let g = `<line x1="${l}" x2="${W - r}" y1="${y(0)}" y2="${y(0)}" stroke="var(--line)"/>`;
    bars.forEach((s, i) => {
      const top = y(Math.max(s.from, s.to)), bot = y(Math.min(s.from, s.to)), xc = l + bw * (i + 0.5), w = bw * 0.56;
      const color = s.total ? NAVY : s.value >= 0 ? LIGHT : GREY;
      g += `<rect x="${xc - w / 2}" y="${top}" width="${w}" height="${Math.max(1, bot - top)}" fill="${color}"/>`;
      if (i < bars.length - 1) g += connector(xc + w / 2, xc + bw - w / 2, y(s.to));
      g += label(xc, top - 7, h.fmt(s.value, 0), { size: FS });
      s.label.split("\n").forEach((part, j) => { g += label(xc, H - b + 18 + j * 13, h.esc(part), { fill: "var(--muted)", size: FS }); });
    });
    return `<div class="kc-scroll"><svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="From cash flows to equity value">${g}</svg></div>`;
  }

  /* ================= key chart: actual history + your forecast ================= */
  const METRICS = {
    sales: { name: "Revenue", a: "net sales", q: "net sales", arrows: true },
    ebitda: { name: "EBITDA", a: "adjusted ebitda", q: "adjusted ebitda", bubble: "margin", pill: "EBITDA margin" },
    ebit: { name: "EBIT", a: "ebit", q: "ebit", bubble: "margin", pill: "EBIT margin", oneoff: true },
    ni: { name: "Net income", a: "net income", q: "net income", bubble: "eps", pill: "EPS, {cur}", oneoff: true },
    fcf: { name: "Free cash flow", a: "free cash flow, mr. market definition", q: "free cash flow, mr. market definition", qAlt: "free cash flow, reported", arrows: true },
    roic: { name: "ROIC", pct: true }
  };
  const NOTES = {
    sales: ["Net sales"],
    ebitda: ["Actual years: adjusted EBITDA, excluding one-offs", "Forecast: EBITDA from your model"],
    ebit: ["Actual years as reported, including one-offs"],
    ni: ["Forecast: EBIT minus financial costs and tax from your model", "EPS forecast on today's share count"],
    fcf: ["Actual years on the same definition as your forecast", "Reported quarters this year: same definition where available, otherwise operating cash flow minus capex"],
    roic: ["ROIC = EBITA after tax / operating capital, including goodwill",
           "Operating capital = working capital + tangible assets incl. right-of-use + intangible assets, at year end",
           "Forecast capital rolled forward with capex, depreciation, amortisation and working capital",
           "New leases assumed equal to lease depreciation; acquisitions after the last report not included"]
  };
  const v0 = (arr, i) => (arr && arr[i] != null ? arr[i] : 0);
  // a reported quarter: "Reported" (template 1.0/1.1) or "Actual" (template 1.2, layout B)
  const isRep = p => /^(reported|actual)$/i.test(String(p.status || "").trim());
  // the model's current year = the year of its last quarter column. Template 1.2 also carries last year's
  // four quarters, which are history (shown from the actuals file), so only this year's quarters build the split bar.
  function curYearQuarters(P) {
    const allQ = P.map((p, i) => i).filter(i => P[i].kind === "Q");
    const curYear = allQ.length ? P[allQ[allQ.length - 1]].label.slice(-4) : null;
    return { curYear, qIdx: allQ.filter(i => P[i].label.slice(-4) === curYear) };
  }
  const taxRate = (tax, pbt) => (pbt > 0 ? Math.min(0.4, Math.max(0, tax / pbt)) : 0);

  function seriesFor(key, ctx) {
    const { data, result, actuals } = ctx;
    if (key === "roic") return roicSeries(ctx);
    const M = METRICS[key], A = actuals && actuals.annual, Q = actuals && actuals.quarterly;
    const P = data ? data.periods : [], L = data ? data.lines : {};
    const { curYear, qIdx } = curYearQuarters(P);
    const fcVal = (k, i) => k === "ni" ? (result.ebit[i] == null ? null : result.ebit[i] - v0(L.fin, i) - v0(L.tax, i)) : result[k][i];
    const qVal = lab => { if (!Q) return null; const x = Q.value(M.q, lab); return x == null && M.qAlt ? Q.value(M.qAlt, lab) : x; };
    const bars = [];
    if (A) {
      const vals = A.get(M.a), sales = A.get("net sales"), eps = A.get("eps, diluted"), iac = A.get("items affecting comparability");
      A.periods.forEach((y, i) => {
        if (+y < 2021 || (curYear && +y >= +curYear) || vals[i] == null) return;
        bars.push({ label: y, actual: vals[i], forecast: null, sales: sales[i], eps: eps[i], oneoff: (iac[i] || 0) > 0 });
      });
    }
    // a full year the annual sheet doesn't have yet (e.g. last year before the year-end report is added): sum its four quarters
    if (Q && curYear) {
      const lastY = bars.length ? +bars[bars.length - 1].label : 2020;
      for (let y = lastY + 1; y < +curYear; y++) {
        const labs = [1, 2, 3, 4].map(q => `Q${q} ${y}`), xs = labs.map(qVal);
        if (xs.some(x => x == null)) continue;
        const sum = k => labs.reduce((t, l) => t + (Q.value(k, l) || 0), 0);
        bars.push({ label: String(y), actual: xs.reduce((a, b) => a + b, 0), forecast: null, sales: sum("net sales"), eps: sum("eps, diluted"),
                    oneoff: labs.some(l => (Q.value("items affecting comparability", l) || 0) > 0) });
      }
    }
    if (data && result) {
      if (qIdx.length) {
        let act = 0, actSales = 0, actEps = 0, haveAct = true, fc = 0, fcSales = 0, fcNi = 0, anyFc = false, oneoff = false;
        const hasRep = qIdx.some(i => isRep(P[i]));
        qIdx.forEach(i => {
          if (isRep(P[i])) {
            const lab = P[i].label, x = qVal(lab);
            if (x == null) haveAct = false;
            else { act += x; actSales += Q.value("net sales", lab) || 0; actEps += Q.value("eps, diluted", lab) || 0; }
            if ((Q && Q.value("items affecting comparability", lab) || 0) > 0) oneoff = true;
          } else { anyFc = true; fc += fcVal(key, i) || 0; fcSales += result.sales[i] || 0; fcNi += fcVal("ni", i) || 0; }
        });
        const okA = hasRep && haveAct;
        bars.push({ label: curYear, actual: okA ? act : null, forecast: anyFc ? fc : null, split: okA && anyFc,
                    sales: (okA ? actSales : 0) + fcSales, eps: (okA ? actEps : 0) + fcNi / data.inputs.shares, oneoff });
      }
      P.forEach((p, i) => {
        if (p.kind !== "FY" || p.status.toLowerCase() !== "forecast") return;
        bars.push({ label: p.label.replace(/^FY /, ""), actual: null, forecast: fcVal(key, i), sales: result.sales[i], eps: fcVal("ni", i) / data.inputs.shares });
      });
    }
    return bars;
  }

  /* ---------- business areas (revenue and EBITDA only): history from the actuals Segments sheet, forecast from the model ---------- */
  const SEG_SEC = { sales: "net sales by business area", ebitda: "adjusted ebitda by business area" };
  // EBITDA per business area only when the model has an EBITDA row for every area (Nvidia: group EBITDA only)
  const ebitdaByArea = ctx => { const d = ctx.data; return !!(d && d.ebitda && segNames(ctx).every(n => d.ebitda.some(e => e.name === n))); };
  // long area names on the buttons become initials, the full name shows on hover ("AI Clouds, Industrial & Enterprise" → "ACIE")
  const shortName = n => n.length <= 20 ? n : n.split(/[\s,&]+/).filter(w => /^[A-Z]/.test(w)).map(w => w[0]).join("");
  function segNames(ctx) {
    const d = ctx.data;
    return d && Array.isArray(d.segments) && d.segments.length > 1 && d.sales && d.ebitda ? d.segments : [];
  }
  // per year: { label, act: {name: value}, fc: {name: value}, central, split } for one metric
  function segYears(key, ctx) {
    const { data, actuals } = ctx, S = actuals && actuals.segments, names = segNames(ctx);
    if (!names.length) return [];
    const P = data.periods, { curYear, qIdx } = curYearQuarters(P), L = data.lines;
    const rows = key === "sales" ? data.sales : data.ebitda;
    const modelVal = (n, i) => { const r = rows.find(x => x.name === n); return r && r.values[i] != null ? r.values[i] : null; };
    const histVal = (n, lab) => S ? S.seg(SEG_SEC[key], n, lab) : null;
    const otherLab = key === "sales" ? "eliminations" : "central costs & eliminations";
    const otherHist = lab => S ? S.seg(SEG_SEC[key], otherLab, lab) : null;
    const otherFc = i => key === "sales" ? v0(L.elim, i) : v0(L.central, i);
    const out = [];
    if (S) {
      S.periods.filter(l => /^(FY )?\d{4}$/.test(l)).forEach(l => {
        const y = l.replace(/^FY /, ""); if (curYear && +y >= +curYear) return;
        const act = {}; let any = false;
        names.forEach(n => { const v = histVal(n, l); if (v != null) any = true; act[n] = v; });
        if (any) out.push({ label: y, act, fc: null, other: -(otherHist(l) || 0) });
      });
    }
    if (qIdx.length) {
      const act = {}, fc = {}; let other = 0, anyA = false, anyF = false;
      names.forEach(n => { act[n] = 0; fc[n] = 0; });
      qIdx.forEach(i => {
        const lab = P[i].label, rep = isRep(P[i]);
        names.forEach(n => {
          const h = rep ? histVal(n, lab) : null, v = h != null ? h : modelVal(n, i) || 0;
          if (rep) { act[n] += v; anyA = true; } else { fc[n] += v; anyF = true; }
        });
        const o = rep && otherHist(lab) != null ? otherHist(lab) : otherFc(i); other -= o || 0;
      });
      out.push({ label: curYear, act: anyA ? act : null, fc: anyF ? fc : null, other, split: anyA && anyF });
    }
    P.forEach((p, i) => {
      if (p.kind !== "FY" || p.status.toLowerCase() !== "forecast") return;
      const fc = {}; names.forEach(n => { fc[n] = modelVal(n, i) || 0; });
      out.push({ label: p.label.replace(/^FY /, ""), act: null, fc, other: -otherFc(i) });
    });
    return out;
  }
  // one business area: same bar format as the group chart (margin pill = the area's own EBITDA margin)
  function segSeries(key, ctx, name) {
    const s = segYears(key, ctx), sales = segYears("sales", ctx);
    return s.map((x, j) => {
      const a = x.act ? x.act[name] : null, f = x.fc ? x.fc[name] : null, sx = sales[j];
      const sv = (sx.act ? sx.act[name] : 0) + (sx.fc ? sx.fc[name] : 0);
      return { label: x.label, actual: a, forecast: f, split: x.split, sales: sv };
    });
  }
  /* ROIC, operating definition: EBITA after tax / operating capital (working capital + tangible + intangible assets).
     History from the actuals file; forecast capital rolled forward from the last year-end. */
  function roicSeries(ctx) {
    const { data, result, actuals } = ctx, A = actuals && actuals.annual, Q = actuals && actuals.quarterly;
    const bars = [];
    if (!A) return bars;
    const roic = A.get("roic"), cap = A.get("operating capital"), lp = A.get("lease payments");
    const P = data ? data.periods : [], L = data ? data.lines : {};
    const { curYear, qIdx } = curYearQuarters(P);
    let base = null, baseYear = null, leaseDep = 0;
    A.periods.forEach((y, i) => {
      if (+y < 2021 || (curYear && +y >= +curYear)) return;
      if (roic[i] != null) bars.push({ label: y, actual: roic[i], forecast: null });
      if (cap[i] != null) { base = cap[i]; baseYear = y; }
      if (lp[i] != null) leaseDep = lp[i];
    });
    if (!(data && result) || base == null) return bars;
    const nopatFc = i => (result.ebit[i] + v0(L.amort, i)) * (1 - Math.min(0.4, Math.max(0, result.taxRate[i] || 0)));
    let ic = base, nopat = 0, hasAct = false, anyFc = false, nwcPrev = A.value("working capital", baseYear);
    qIdx.forEach(i => {
      const lab = P[i].label;
      if (isRep(P[i]) && Q) {
        const ebita = Q.value("ebita (reported)", lab), tax = Q.value("income tax", lab), pbt = Q.value("profit before tax", lab);
        const capex = Q.value("capex", lab), dep = Q.value("depreciation", lab), am = Q.value("amortisation", lab), nwc = Q.value("working capital", lab);
        if (ebita != null) { nopat += ebita * (1 - taxRate(tax || 0, pbt || 0)); hasAct = true; }
        ic += (capex || 0) - (dep || 0) + leaseDep / 4 - (am || 0) + (nwc != null && nwcPrev != null ? nwc - nwcPrev : 0);
        if (nwc != null) nwcPrev = nwc;
      } else {
        anyFc = true; nopat += nopatFc(i);
        ic += v0(L.capex, i) - v0(L.dep, i) + leaseDep / 4 - v0(L.amort, i) - v0(L.da, i) + v0(L.nwc, i);
      }
    });
    if (qIdx.length) bars.push({ label: curYear, actual: null, forecast: nopat / ic, split: false, mixed: hasAct && anyFc });
    P.forEach((p, i) => {
      if (p.kind !== "FY" || p.status.toLowerCase() !== "forecast") return;
      ic += v0(L.capex, i) - v0(L.dep, i) + leaseDep - v0(L.amort, i) - v0(L.da, i) + v0(L.nwc, i);
      bars.push({ label: p.label.replace(/^FY /, ""), actual: null, forecast: nopatFc(i) / ic });
    });
    return bars;
  }

  function cagr(a, b, n) { return a > 0 && b > 0 && n > 0 ? Math.pow(b / a, 1 / n) - 1 : null; }

  function keyChart(bars, key, h, fi) {
    const M = METRICS[key], pctMode = !!M.pct, FS = 10; // one font size for totals, years, pills and CAGR labels
    const l = 14, r = 14, t = M.arrows ? 92 : M.bubble ? 90 : 50, b = 34, cw = W - l - r, ch = H - t - b;
    const tot = bars.map(x => (x.actual || 0) + (x.forecast || 0));
    const hi = Math.max(0, ...tot) * 1.08 || 1, lo = Math.min(0, ...tot) * 1.05;
    const negRoom = lo < 0 ? 24 : 0, bottom = H - b - 6 - negRoom;
    const y = v => t + (hi - v) / (hi - lo) * (bottom - t), bw = cw / bars.length, xc = i => l + bw * (i + 0.5);
    const fmtV = v => pctMode ? (v * 100).toFixed(1) + "%" : h.fmt(v, 0);
    const firstFc = bars.findIndex(x => x.forecast != null);
    let g = "";
    // light grey background behind the actual years
    if (firstFc > 0) {
      g += `<rect x="${l}" y="0" width="${bw * firstFc}" height="${H - b + 4}" fill="${ACT_BG}" rx="6"/>`;
      g += label(l + 12, 18, "ACTUAL", { anchor: "start", size: 11, weight: 600, fill: NAVY, ls: ".06em" });
      g += label(l + bw * firstFc + 12, 18, "YOUR FORECAST", { anchor: "start", size: 11, weight: 600, fill: NAVY, ls: ".06em" });
    } else if (firstFc === 0) {
      g += label(l + 12, 18, "YOUR FORECAST", { anchor: "start", size: 11, weight: 600, fill: NAVY, ls: ".06em" });
    }
    // thin line under each section heading, from the first bar's left edge to the last bar's right edge
    const bw66 = bw * 0.66, rule = (i0, i1, color) => i1 >= i0 ? `<line x1="${xc(i0) - bw66 / 2}" x2="${xc(i1) + bw66 / 2}" y1="27" y2="27" stroke="${color}" stroke-width="1"/>` : "";
    if (firstFc > 0) g += rule(0, firstFc - 1, NAVY) + rule(firstFc, bars.length - 1, LIGHT);
    else if (firstFc === 0) g += rule(0, bars.length - 1, LIGHT);
    g += `<line x1="${l}" x2="${W - r}" y1="${y(0)}" y2="${y(0)}" stroke="#C9CED6"/>`;
    bars.forEach((x, i) => {
      const a = x.actual || 0, f = x.forecast || 0, total = a + f, w = bw66, x0 = xc(i) - w / 2;
      if (x.split && a >= 0 && f >= 0) {
        g += `<rect x="${x0}" y="${y(a)}" width="${w}" height="${Math.max(0, y(0) - y(a))}" fill="${NAVY}"><title>${x.label} reported: ${fmtV(a)}</title></rect>`;
        g += `<rect x="${x0}" y="${y(total)}" width="${w}" height="${Math.max(0, y(a) - y(total))}" fill="${LIGHT}"><title>${x.label} your forecast: ${fmtV(f)}</title></rect>`;
      } else {
        const top = y(Math.max(0, total)), bot = y(Math.min(0, total));
        g += `<rect x="${x0}" y="${top}" width="${w}" height="${Math.max(1, bot - top)}" fill="${x.actual != null && x.forecast == null ? NAVY : LIGHT}"><title>${x.label}: ${fmtV(total)}</title></rect>`;
      }
      g += label(xc(i), total >= 0 ? y(total) - 7 : y(total) + 15, fmtV(total) + (M.oneoff && x.oneoff ? "*" : ""), { size: FS });
      if (M.bubble) {
        const val = M.bubble === "margin" ? (x.sales ? total / x.sales : null) : x.eps;
        if (val != null && isFinite(val)) {
          const txt = M.bubble === "margin" ? (val * 100).toFixed(1) + "%" : val.toFixed(2), bwid = w, by = t - 28;
          const isAct = x.actual != null && x.forecast == null;
          g += `<rect x="${xc(i) - bwid / 2}" y="${by - 12}" width="${bwid}" height="18" rx="9" fill="none" stroke="${isAct ? NAVY : LIGHT}" stroke-width="1.2"/>` +
               label(xc(i), by + 0.5, txt, { size: FS });
        }
      }
      g += label(xc(i), H - b + 20, x.label, { fill: "var(--muted)", size: FS, title: h.esc(fiscalNote(fi, x.label)) });
    });
    // CAGR arrows: thin, separated, line broken around the label
    const notes = [];
    if (M.arrows) {
      const lastA = firstFc > 0 ? firstFc - 1 : bars.length - 1, lastF = bars.length - 1;
      // each arrow spans its section's bars (like the line under the heading); the forecast CAGR is measured from the last actual year
      const seg = (i0, i1, color, from, to) => {
        if (i1 <= i0) return;
        const n = +bars[i1].label - +bars[i0].label, c = cagr(tot[i0], tot[i1], n);
        const txt = c != null ? `CAGR ${c >= 0 ? "+" : ""}${(c * 100).toFixed(1)}%` : "n/a";
        if (c == null) notes.push(`CAGR n/a ${bars[i0].label}–${bars[i1].label}: a growth rate cannot be calculated from a negative or zero value`);
        const ay = t - 28, x1 = xc(from) - bw66 / 2, x2 = xc(to) + bw66 / 2, xm = (x1 + x2) / 2, tw = txt.length * 5.8 + 16;
        g += `<line x1="${x1}" x2="${xm - tw / 2 - 6}" y1="${ay}" y2="${ay}" stroke="${color}" stroke-width="1"/>` +
             `<line x1="${xm + tw / 2 + 6}" x2="${x2}" y1="${ay}" y2="${ay}" stroke="${color}" stroke-width="1"/>` +
             `<path d="M${x2 - 6},${ay - 3.5} L${x2},${ay} L${x2 - 6},${ay + 3.5}" fill="none" stroke="${color}" stroke-width="1"/>` +
             `<rect x="${xm - tw / 2}" y="${ay - 10}" width="${tw}" height="20" rx="10" fill="none" stroke="${color}" stroke-width="1.2"/>` +
             label(xm, ay + 3.5, txt, { weight: 500, size: FS });
      };
      // arrows in the same grey as the year labels and legend text
      seg(0, lastA, "var(--muted)", 0, lastA);
      if (firstFc > 0) seg(lastA, lastF, "var(--muted)", firstFc, lastF);
    }
    return { svg: `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="${h.esc(M.name)}, actual and forecast">${g}</svg>`, notes };
  }

  function buildKeyChart(ctx) {
    const { data, result, actuals, h } = ctx, key = ctx.metric || "sales", M = METRICS[key];
    if (!actuals && !(data && result)) return "";
    // business area buttons: shown whenever the model has business areas; only Revenue and EBITDA have per-area figures
    const names = segNames(ctx), segOk = !!SEG_SEC[key] && (key !== "ebitda" || ebitdaByArea(ctx));
    const cur = ctx.cur || "SEK";
    let unit = names.length ? (ctx.unit || "group") : "group";
    if (unit !== "group" && !names.includes(unit)) unit = "group";
    const shown = segOk ? unit : "group";
    const src = shown !== "group" ? segSeries(key, ctx, shown) : seriesFor(key, ctx);
    const bars = src.filter(x => x.actual != null || x.forecast != null);
    const segTip = ebitdaByArea(ctx) ? "Business area figures are available for Revenue and EBITDA" : "Business area figures are available for Revenue";
    const unitRow = names.length ? `<div class="kc-units" role="group" aria-label="Choose business area"${segOk ? "" : ` title="${segTip}"`}>${[["group", "Group"], ...names.map(n => [n, shortName(n)])].map(([v, t2]) =>
      `<button data-action="unit" data-unit="${h.esc(v)}" aria-pressed="${v === shown}"${segOk ? "" : " disabled"}${t2 !== v && v !== "group" ? ` title="${h.esc(v)}"` : ""}>${h.esc(t2)}</button>`).join("")}</div>` : "";
    const tabs = Object.entries(METRICS).map(([k2, m]) => `<button data-action="metric" data-metric="${k2}" aria-pressed="${k2 === key}">${m.name}</button>`).join("");
    const split = bars.find(x => x.split);
    const legend = `<span><i style="background:${NAVY}"></i>Actual</span><span><i style="background:${LIGHT}"></i>Your forecast</span>` +
      (split ? `<span><i class="split"></i>Reported + your forecast</span>` : "") +
      (M.pill && bars.length ? `<span><i class="pill">${M.bubble === "eps" ? "X.XX" : "X%"}</i>${M.pill.replace("{cur}", h.esc(cur))}</span>` : "");
    let body, notes = [];
    if (bars.length) { const kc = keyChart(bars, key, h, ctx.fiscal); body = `<div class="kc-scroll">${kc.svg}</div>`; notes = kc.notes; }
    else body = `<p class="dim kc-empty">${key === "roic" ? "ROIC needs historical balance sheet data for this company" : "No data to show yet"}</p>`;
    const firstAct = (bars.find(x => x.actual != null) || {}).label;
    const foot = [...(shown === "group" ? NOTES[key] : [`${shown}: as reported${firstAct ? ` from ${firstAct}` : ""}`, "Forecast: business area figures from your model"]), ...(M.oneoff && bars.some(x => x.oneoff) ? ["* Includes one-offs (restructuring)"] : []), ...notes,
                  ...(actuals ? [] : ["No historical data yet for this company"]), ...(ctx.fiscal ? [fiscalFoot(ctx.fiscal)] : [])];
    return `<section class="card cp-chart kc">
      <div class="kc-title"><h2>Key financials</h2><span class="unit">${M.pct ? "%" : h.esc(cur) + " m"}</span>${unitRow}</div>
      <div class="kc-bar"><div class="seg kc-tabs" role="group" aria-label="Choose metric">${tabs}</div><div class="legend kc-legend">${legend}</div></div>
      ${body}
      <ul class="kc-notes">${foot.map(n => `<li>${h.esc(n)}</li>`).join("")}</ul>
    </section>`;
  }

  /* ================= valuation: waterfall + value per share panel with a WACC slider ================= */
  const withWacc = (data, wacc) => Object.assign({}, data, { inputs: Object.assign({}, data.inputs, { wacc }) });
  function waccRange(data) {
    const g = String(data.inputs.method || "").toLowerCase() === "terminal growth" ? (data.inputs.growth || 0) : -1;
    return { min: Math.max(4, Math.ceil((g + 0.005) * 1000) / 10), max: 16 };
  }
  function valuationParts(ctx, wacc) {
    const { data, h, s } = ctx, cur = h.esc(ctx.cur || "SEK");
    const res = MMModels.computeValuation(withWacc(data, wacc));
    const fy = data.periods.filter(p => p.kind === "FY"), lastY = fy.length ? fy[fy.length - 1].label.slice(-2) : "";
    const fcP = data.periods.filter(p => String(p.status).toLowerCase() === "forecast");
    const firstY = fcP.length ? fcP[0].label.slice(-4) : "";
    const steps = [
      { label: `Cash flows\n${firstY}–${lastY}`, value: res.sumPv },
      { label: "Terminal\nvalue", value: res.pvTv },
      { label: "Enterprise\nvalue", value: res.ev, total: true },
      { label: res.netDebt < 0 ? "Net\ncash" : "Net\ndebt", value: -res.netDebt },
      { label: "Lease\nliabilities", value: -res.leases },
      { label: "Earn-outs\n& options", value: -res.other },
      { label: "Equity\ninvestments", value: res.investments || 0 },
      { label: "Equity\nvalue", value: res.equity, total: true }
    ].filter(x => x.total || Math.abs(x.value) >= 0.5);   // items the company doesn't have (e.g. Nvidia's leases) are left out
    const price = s.price, up0 = price ? res.vps / price - 1 : null, up = up0 != null && Math.abs(up0) < 0.0005 ? 0 : up0;
    const calc = `
      <div class="vp-group">
        <div class="vp-row"><span>Equity value, ${cur} m</span><b>${h.fmt(res.equity, 0)}</b></div>
        <div class="vp-row"><span>Shares outstanding, m</span><b>${h.fmt(data.inputs.shares, data.inputs.shares >= 1000 ? 0 : 2)}</b></div>
        <div class="vp-row vp-total"><span>Value per share, ${cur}</span><b>${h.fmt(res.vps)}</b></div>
      </div>
      <div class="vp-group">
        <div class="vp-row"><span>Share price, ${cur}</span><b>${price != null ? h.fmt(price) : "–"}</b></div>
        <div class="vp-row"><span>${up == null || up >= 0 ? "Upside" : "Downside"}</span><b class="${up == null || up === 0 ? "" : up > 0 ? "pos" : "neg"}">${up == null ? "–" : h.pct(up)}</b></div>
      </div>`;
    return { chart: waterfall(steps, h, 560), calc, note: `Present values at a WACC of ${(wacc * 100).toFixed(1)}%` + (s.priceDate ? ` · Share price as of ${h.fmtDate(s.priceDate)}` : ""), res };
  }
  // two views, switched at the top of the card: "Value per share" (WACC slider, what-if) and
  // "Implied return" (fixed: the discount rate at which your value equals today's share price)
  function valuationCard(ctx) {
    const { data, h, s } = ctx, mode = ctx.valMode === "return" ? "return" : "value", cur = h.esc(ctx.cur || "SEK");
    const toggle = `<div class="seg vc-toggle" role="group" aria-label="Show">${[["value", "Value per share"], ["return", "Implied return"]]
      .map(([m, t]) => `<button data-action="val-mode" data-mode="${m}" aria-pressed="${m === mode}">${t}</button>`).join("")}</div>`;
    const head = `<div class="kc-title vc-head"><h2>Your valuation</h2><span class="unit">${cur} m</span>${toggle}</div>`;
    if (mode === "return") {
      const imp = impliedWacc(ctx);
      if (!imp.wacc) return `<section class="card cp-chart kc" id="valuation-card">${head}
        <p class="dim">${h.esc(imp.error || "The implied return cannot be calculated")}</p></section>`;
      const parts = valuationParts(ctx, imp.wacc), mcap = s.price * data.inputs.shares;
      return `<section class="card cp-chart kc" id="valuation-card">${head}
      <div class="vc-grid">
        <div class="vc-chart"><div id="wf-chart">${parts.chart}</div><ul class="kc-notes"><li>Present values at the implied return of ${(imp.wacc * 100).toFixed(1)}%${s.priceDate ? ` · Share price as of ${h.esc(h.fmtDate(s.priceDate))}` : ""}</li></ul></div>
        <aside class="vc-panel">
          <div class="vp-group">
            <div class="vp-row"><span>Share price, ${cur}</span><b>${h.fmt(s.price)}</b></div>
            <div class="vp-row"><span>Shares outstanding, m</span><b>${h.fmt(data.inputs.shares, data.inputs.shares >= 1000 ? 0 : 2)}</b></div>
            <div class="vp-row vp-total"><span>Market value, ${cur} m</span><b>${h.fmt(mcap, 0)}</b></div>
          </div>
          <div class="vp-wacc">
            <div class="vp-row"><span>Implied annual return</span><b>${(imp.wacc * 100).toFixed(1)}%</b></div>
            <p class="dim small vp-hint">What you would earn a year buying at today's price, if your forecasts come true. Your model's WACC is ${(data.inputs.wacc * 100).toFixed(1)}%.</p>
          </div>
        </aside>
      </div></section>`;
    }
    const base = data.inputs.wacc, wacc = ctx.wacc != null ? ctx.wacc : base, rg = waccRange(data);
    const parts = valuationParts(ctx, wacc);
    return `<section class="card cp-chart kc" id="valuation-card">${head}
      <div class="vc-grid">
        <div class="vc-chart"><div id="wf-chart">${parts.chart}</div><ul class="kc-notes"><li id="wf-note">${parts.note}</li></ul></div>
        <aside class="vc-panel">
          <div id="wf-calc">${parts.calc}</div>
          <div class="vp-wacc">
            <div class="vp-row"><span>WACC</span><b id="wacc-val">${(wacc * 100).toFixed(1)}%</b></div>
            <input type="range" id="wacc-slider" min="${rg.min}" max="${rg.max}" step="0.1" value="${(wacc * 100).toFixed(1)}" aria-label="WACC">
            <div class="vp-scale"><span>${rg.min}%</span><span>${rg.max}%</span></div>
            <div class="vp-reset"><span class="dim small">Your model: ${(base * 100).toFixed(1)}%</span>
              <span><button class="link-btn" data-action="wacc-reset" ${Math.abs(wacc - base) < 1e-9 ? "disabled" : ""}>Reset</button></span></div>
            <p class="dim small vp-hint">What-if only. Your model is not changed</p>
          </div>
        </aside>
      </div></section>`;
  }
  // market-implied WACC: the WACC at which your value per share equals today's share price (bisection)
  function impliedWacc(ctx) {
    const { data, s } = ctx, price = s.price, rg = waccRange(data);
    if (!price) return { error: "No share price available" };
    const vps = w => MMModels.computeValuation(withWacc(data, w)).vps;
    let lo = rg.min / 100, hi = rg.max / 100;
    if (vps(lo) < price) return { error: `Your forecast cannot reach today's price even at a WACC of ${rg.min}%` };
    if (vps(hi) > price) return { error: `Today's price implies a WACC above ${rg.max}%` };
    for (let k = 0; k < 60; k++) { const mid = (lo + hi) / 2; if (vps(mid) > price) lo = mid; else hi = mid; }
    return { wacc: (lo + hi) / 2 };
  }

  // fast update while dragging the slider: only the chart and the numbers are redrawn
  function updateValuation(root, ctx, wacc) {
    const card = root.querySelector("#valuation-card");
    if (!card || !ctx.data || !card.querySelector("#wacc-slider")) return;
    const parts = valuationParts(ctx, wacc), base = ctx.data.inputs.wacc;
    card.querySelector("#wf-chart").innerHTML = parts.chart;
    card.querySelector("#wf-calc").innerHTML = parts.calc;
    card.querySelector("#wf-note").textContent = parts.note;
    card.querySelector("#wacc-val").textContent = (wacc * 100).toFixed(1) + "%";
    const sl = card.querySelector("#wacc-slider"); if (Math.abs(+sl.value / 100 - wacc) > 1e-9) sl.value = (wacc * 100).toFixed(1);
    card.querySelector('[data-action="wacc-reset"]').disabled = Math.abs(wacc - base) < 1e-9;
  }

  // every section is rendered on its own: if one fails, it shows an error instead of hiding the whole page
  function safe(title, h, fn) {
    try { return fn() || ""; }
    catch (e) {
      console.error(title, e);
      return `<section class="card cp-chart"><div class="warn"><b>${h.esc(title)} could not be shown.</b> ${h.esc(e && e.message || String(e))}</div>
        <div class="actions" style="justify-content:flex-start"><button class="pill" data-action="retry-load">Try again</button></div></section>`;
    }
  }
  const errorBox = (h, title, msg) => `<div class="warn"><b>${h.esc(title)}</b> ${h.esc(msg)}</div>
    <div class="cp-actions" style="margin-top:10px"><button class="pill" data-action="retry-load">Try again</button></div>`;


  /* ================= forecast vs actual ================= */
  const GREEN = "#2E8B57", REDB = "#C8504A", GREYB = "#C9CED6";
  function compareRows(data, A, Q) {
    const i = data.periods.findIndex(p => p.label === Q && String(p.status).toLowerCase() === "forecast");
    if (i < 0 || !A || !A.quarterly) return null;
    const S = A.segments, v = (arr) => (arr && arr[i] != null ? arr[i] : 0);
    const segAct = (sec, name) => (S ? S.seg(sec, name, Q) : null);
    const sales = [], ebitda = [], margin = [];
    data.sales.forEach(sg => {
      const e = data.ebitda.find(x => x.name === sg.name);
      const fs = sg.values[i], as = segAct("net sales by business area", sg.name);
      const fe = e ? e.values[i] : null, ae = segAct("adjusted ebitda by business area", sg.name);
      sales.push({ name: sg.name, f: fs, a: as });
      ebitda.push({ name: sg.name, f: fe, a: ae });
      margin.push({ name: sg.name, f: fs && fe != null ? fe / fs : null, a: as && ae != null ? ae / as : null, pp: true });
    });
    const fS = data.sales.reduce((s2, x) => s2 + v(x.values), 0) - v(data.lines.elim);
    const fE = data.ebitda.reduce((s2, x) => s2 + v(x.values), 0) - v(data.lines.central);
    const aS = A.quarterly.value("net sales", Q), aE = A.quarterly.value("adjusted ebitda", Q);
    sales.push({ name: "Group", f: fS, a: aS, total: true });
    ebitda.push({ name: "Group", f: fE, a: aE, total: true });
    margin.push({ name: "Group", f: fS ? fE / fS : null, a: aS && aE != null ? aE / aS : null, pp: true, total: true });
    let fcfF = null;
    try { fcfF = MMModels.computeValuation(data).fcf[i]; } catch (e) { fcfF = null; }
    const cash = [{ name: "Group", f: fcfF, a: A.quarterly.value("free cash flow, mr. market definition", Q), total: true }];
    const keep = g => g.filter(r => r.total || r.f != null || r.a != null);
    ebitda.splice(0, ebitda.length, ...keep(ebitda)); margin.splice(0, margin.length, ...keep(margin));
    const dev = r => r.f == null || r.a == null ? null : r.pp ? (r.a - r.f) * 100 : r.f > 0 ? r.a / r.f - 1 : null;
    [sales, ebitda, margin, cash].forEach(g => g.forEach(r => { r.d = dev(r); }));
    return { sales, ebitda, margin, cash };
  }
  function fvaBlock(title, rows, h, pop, sel) {
    const pp = rows[0] && rows[0].pp, band = pp ? 0.5 : 0.02;
    const vals = rows.map(r => r.d).filter(x => x != null);
    if (!rows.length) return "";
    const max = Math.max(band * 2.5, ...vals.map(Math.abs), 0) * 1.08;
    const pos = x => 50 + Math.max(-50, Math.min(50, x / max * 50));
    const lbl = x => { const v = pp ? Math.abs(x) : Math.abs(x * 100), t = v.toFixed(1), sign = t === "0.0" ? "" : x >= 0 ? "+" : "−"; return pp ? `${sign}${t} pp` : `${sign}${t}%`; };
    const num = x => x == null ? "–" : pp ? (x * 100).toFixed(1) + "%" : h.fmt(x, 0);
    const bandL = pos(-band), bandW = pos(band) - pos(-band);
    const cat = pop ? `<button class="fva-cat clickable" data-action="fva-pop" data-cat="${pop}" data-q="${h.esc(sel.quarter)}" data-json="${h.esc(sel.version.json)}" aria-label="What drove ${h.esc(title)}"><span>${h.esc(title)}</span><span class="fva-more">›</span></button>` : `<div class="fva-cat">${h.esc(title)}</div>`;
    return `<div class="fva-group">${cat}<div class="fva-rows">` + rows.map(r => {
      const has = r.d != null, inLine = has && Math.abs(r.d) <= band, col = !has || inLine ? "#8A929E" : r.d > 0 ? GREEN : REDB;
      return `<div class="fva-row${r.total ? " total" : ""}" title="${h.esc(r.name)}: forecast ${num(r.f)}, actual ${num(r.a)}">
        <span class="fva-lab">${h.esc(r.name)}</span>
        <span class="fva-track"><span class="fva-line"></span><span class="fva-band" style="left:${bandL}%;width:${bandW}%"></span><span class="fva-zero"></span>
          ${has ? `<span class="fva-mark" style="left:${pos(r.d)}%;background:${col}"></span>` : ""}</span>
        <span class="fva-val" style="color:${col}">${has ? lbl(r.d) : "–"}</span>
        <span class="fva-num">${num(r.f)} → ${num(r.a)}</span></div>`;
    }).join("") + `</div></div>`;
  }

  /* ================= "what drove it" pop-ups ================= */
  const prevYear = Q => Q.replace(/(\d{4})$/, y => String(+y - 1));
  // bridge chart: start total → deltas (green helped, red hurt) → end total; optional dashed marker line
  function bridge(steps, h, marker, dec = 0, zoom = false) {
    const W = 680, H = zoom ? 240 : 300, l = 10, r = 10, t = 30, b = 46, cw = W - l - r, ch = H - t - b;
    let run = 0; const bars = steps.map(st => {
      if (st.total) { run = st.value; return { ...st, from: 0, to: st.value }; }
      const o = { ...st, from: run, to: run + st.value }; run += st.value; return o;
    });
    const all = bars.flatMap(x => [x.from, x.to]).concat(marker ? [marker.value] : []);
    let hi = Math.max(...all) * 1.08, lo = Math.min(0, ...all);
    if (zoom) {
      const pts = bars.flatMap(x => x.total ? [x.to] : [x.from, x.to]), mn = Math.min(...pts), mx = Math.max(...pts), span = (mx - mn) || mx * 0.05;
      lo = Math.max(0, mn - span * 1.2); hi = mx + span * 0.35;
    }
    const y = v => t + (hi - v) / (hi - lo) * ch, bw = cw / bars.length;
    let g = `<line x1="${l}" x2="${W - r}" y1="${y(zoom ? lo : 0)}" y2="${y(zoom ? lo : 0)}" stroke="var(--line)"/>`;
    bars.forEach((x, i) => {
      const top = y(Math.max(x.from, x.to)), bot = x.total && zoom ? y(lo) : y(Math.min(x.from, x.to)), xc = l + bw * (i + 0.5), w = bw * 0.56;
      const col = x.total ? (x.start ? LIGHT : NAVY) : x.value >= 0 ? GREEN : REDB;
      g += `<rect x="${xc - w / 2}" y="${top}" width="${w}" height="${Math.max(1, bot - top)}" fill="${col}"/>`;
      if (i < bars.length - 1) g += connector(xc + w / 2, xc + bw - w / 2, y(x.to));
      g += label(xc, top - 7, (x.total ? "" : x.value >= 0 ? "+" : "−") + h.fmt(Math.abs(x.value), dec));
      x.label.split("\n").forEach((part, j) => { g += label(xc, H - b + 20 + j * 15, h.esc(part), { fill: "var(--muted)" }); });
    });
    if (marker) {
      const my = y(marker.value);
      g += `<line x1="${l}" x2="${W - r}" y1="${my}" y2="${my}" stroke="var(--ink)" stroke-dasharray="4 4" opacity=".55"/>` +
           label(l + 4, my - 6, `${h.esc(marker.label)} ${h.fmt(marker.value, 0)}`, { anchor: "start", size: 11.5, fill: "var(--muted)" });
    }
    return `<svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img">${g}</svg>`;
  }
  // paired horizontal bars: your forecast (light) vs actual (navy) per item
  function pairs(items, h, fmtv) {
    const max = Math.max(...items.flatMap(x => [Math.abs(x.f || 0), Math.abs(x.a || 0)]), 1);
    const w = v => Math.abs(v || 0) / max * 100;
    return `<div class="pp">` + items.map(x => `<div class="pp-row"><span class="pp-lab">${h.esc(x.name)}</span>
      <span class="pp-bars"><span class="pp-bar f" style="width:${w(x.f)}%"></span><span class="pp-bar a" style="width:${w(x.a)}%"></span></span>
      <span class="pp-val"><span class="dim">${fmtv(x.f)}</span><b>${fmtv(x.a)}</b></span></div>`).join("") + `</div>`;
  }
  // diverging bars around zero, two series per row
  function diverging(items, keys, h) {
    const max = Math.max(...items.flatMap(x => keys.map(k => Math.abs(x[k.key] || 0))), 1);
    return `<div class="dv">` + items.map(x => `<div class="dv-row"><span class="dv-lab">${h.esc(x.name)}</span><span class="dv-cells">` +
      keys.map(k => { const v = x[k.key] || 0, wd = Math.abs(v) / max * 50;
        const t = h.fmt(Math.abs(v), 0);
        return `<span class="dv-cell"><span class="dv-track"><span class="dv-zero"></span><span class="dv-bar" style="${v >= 0 ? `left:50%` : `right:50%`};width:${wd}%;background:${v >= 0 ? k.pos : k.neg}"></span></span><span class="dv-v">${t === "0" ? "0" : (v >= 0 ? "+" : "−") + t}</span></span>`; }).join("") +
      `</span></div>`).join("") + `</div>`;
  }
  const legendHtml = items => `<div class="legend kc-legend pop-legend">${items.map(([c, t]) => `<span><i style="background:${c}"></i>${t}</span>`).join("")}</div>`;

  function fvaPopup(cat, ctx, sel) {
    const { h, actuals: A } = ctx;
    if (!sel || !sel.data || !A || !A.quarterly) return null;
    const Q = sel.quarter, data = sel.data, P = data.periods, i = P.findIndex(p => p.label === Q);
    if (i < 0) return null;
    const v = arr => (arr && arr[i] != null ? arr[i] : 0), S = A.segments, LY = prevYear(Q);
    const res = MMModels.computeValuation(data), q = k => A.quarterly.value(k, Q);
    if (cat === "sales") {
      const act = q("net sales"), ly = A.quarterly.value("net sales", LY);
      // historical file format 1.1: acquired growth and currency in % of last year's sales; older files: SEK m
      const pctMode = q("acquired growth") != null;
      const acq = pctMode ? (ly != null ? q("acquired growth") * ly : null) : q("acquired sales");
      const fx = pctMode ? (ly != null && q("currency effect") != null ? q("currency effect") * ly : null) : q("currency effect");
      const fS = res.sales[i];
      let chart;
      if (act != null && ly != null && acq != null && fx != null) {
        const org = act - ly - acq - fx;
        chart = bridge([{ label: LY, value: ly, total: true, start: true }, { label: "Organic", value: org }, { label: "Acquisitions", value: acq },
          { label: "Currency", value: fx }, { label: Q, value: act, total: true }], h, { value: fS, label: "Your forecast" });
      } else chart = `<p class="dim">The split into organic growth and acquisitions is not available for ${h.esc(Q)}</p>`;
      const rows = data.sales.map(sg => {
        const lyS = S ? S.seg("net sales by business area", sg.name, LY) : null, aS = S ? S.seg("net sales by business area", sg.name, Q) : null;
        const org = S ? S.seg("organic growth by business area", sg.name, Q) : null;
        return { name: sg.name, f: lyS ? sg.values[i] / lyS - 1 : null, a: lyS && aS != null ? aS / lyS - 1 : null, org };
      });
      const max = Math.max(...rows.flatMap(r => [Math.abs(r.f || 0), Math.abs(r.a || 0)]), 0.05);
      const pc = x => { if (x == null) return "–"; const t = Math.abs(x * 100).toFixed(0); return t === "0" ? "0%" : `${x >= 0 ? "+" : "−"}${t}%`; };
      const growth = `<div class="gr">` + rows.map(r => {
        const w = x => Math.max(0, (x || 0)) / max * 100, orgW = w(Math.min(r.org ?? r.a, r.a)), totW = w(r.a);
        return `<div class="gr-row"><span class="gr-lab">${h.esc(r.name)}</span><span class="gr-track">
          <span class="gr-bar org" style="width:${orgW}%"></span><span class="gr-bar acq" style="left:${orgW}%;width:${Math.max(0, totW - orgW)}%"></span>
          ${r.f != null ? `<span class="gr-tick" style="left:${w(r.f)}%"></span>` : ""}</span>
          <span class="gr-val"><b>${pc(r.a)}</b><span class="dim">${r.org != null ? "organic " + pc(r.org) + " · " : ""}forecast ${pc(r.f)}</span></span></div>`;
      }).join("") + `</div>`;
      return { title: `Net sales ${Q}`, html: `<h4 class="pop-h">Sales vs ${h.esc(LY)}</h4>${chart}
        <h4 class="pop-h">Growth vs ${h.esc(LY)} by business area</h4>${legendHtml([[NAVY, "Organic"], ["#5B8FD1", "Acquisitions & currency"], ["var(--ink)", "Your forecast"]])}${growth}` };
    }
    if (cat === "ebitda") {
      const rows = data.sales.map(sg => {
        const e = data.ebitda.find(x => x.name === sg.name), fS = sg.values[i], fE = e ? e.values[i] : null, fM = fS ? fE / fS : 0;
        const aS = S ? S.seg("net sales by business area", sg.name, Q) : null, aE = S ? S.seg("adjusted ebitda by business area", sg.name, Q) : null;
        return { name: sg.name, volume: aS != null ? (aS - fS) * fM : 0, margin: aE != null && aS != null ? aE - aS * fM : 0 };
      });
      const fE = res.ebitda[i], aE = q("adjusted ebitda");
      const vol = rows.reduce((s2, r) => s2 + r.volume, 0), mar = rows.reduce((s2, r) => s2 + r.margin, 0);
      const other = aE != null ? aE - fE - vol - mar : 0;
      const chart = bridge([{ label: "Your\nforecast", value: fE, total: true, start: true }, { label: "Higher/lower\nsales", value: vol },
        { label: "Margin", value: mar }, { label: "Central costs\n& other", value: other }, { label: "Actual", value: aE, total: true }], h);
      return { title: `Adjusted EBITDA ${Q}`, html: `<h4 class="pop-h">From your forecast to actual</h4>${chart}
        <h4 class="pop-h">By business area</h4>${legendHtml([["#7FB89A", "Sales effect"], [GREEN, "Margin effect"]])}
        ${diverging(rows, [{ key: "volume", pos: "#7FB89A", neg: "#E3A39E" }, { key: "margin", pos: GREEN, neg: REDB }], h)}
        <ul class="kc-notes"><li>Sales effect: sales difference at your forecast margin · Margin effect: margin difference on actual sales</li></ul>` };
    }
    if (cat === "cash") {
      const rate = (tax, pbt) => (pbt > 0 ? Math.min(0.4, Math.max(0, tax / pbt)) : 0);
      const f = { ebitda: res.ebitda[i], tax: res.ebit[i] * Math.min(0.4, Math.max(0, res.taxRate[i] || 0)), capex: v(data.lines.capex), wc: v(data.lines.nwc) };
      const ebit = q("ebit"), dep = q("depreciation"), am = q("amortisation"), tx = q("income tax"), pbt = q("profit before tax");
      const a = { ebitda: ebit != null ? ebit + (dep || 0) + (am || 0) : null, tax: ebit != null ? ebit * rate(tx || 0, pbt || 0) : null, capex: q("capex"), wc: q("increase in working capital (cash flow)") };
      if ([a.ebitda, a.tax, a.capex, a.wc].some(x => x == null)) return { title: `Free cash flow ${Q}`, html: `<p class="dim">Not all cash flow items are available for ${h.esc(Q)}</p>` };
      const fF = f.ebitda - f.tax - f.capex - f.wc, aF = a.ebitda - a.tax - a.capex - a.wc;
      const chart = bridge([{ label: "Your\nforecast", value: fF, total: true, start: true }, { label: "EBITDA", value: a.ebitda - f.ebitda },
        { label: "Tax", value: -(a.tax - f.tax) }, { label: "Capex", value: -(a.capex - f.capex) }, { label: "Working\ncapital", value: -(a.wc - f.wc) },
        { label: "Actual", value: aF, total: true }], h);
      const fm = x => (x < 0 ? "−" : "") + h.fmt(Math.abs(x), 0);
      return { title: `Free cash flow ${Q}`, html: `<h4 class="pop-h">From your forecast to actual</h4>${chart}
        <h4 class="pop-h">Forecast vs actual per item</h4>${legendHtml([[LIGHT, "Your forecast"], [NAVY, "Actual"]])}
        ${pairs([{ name: "EBITDA", f: f.ebitda, a: a.ebitda }, { name: "Tax on EBIT", f: f.tax, a: a.tax }, { name: "Capex", f: f.capex, a: a.capex },
                 { name: "Working capital", f: f.wc, a: a.wc }], h, fm)}
        <ul class="kc-notes"><li>Free cash flow = EBITDA − tax on EBIT − capex − increase in working capital (negative = released)</li></ul>` };
    }
    return null;
  }

  // the comparison itself: one report vs the forecast in one model version
  function fvaBody(sel, ctx) {
    const { h } = ctx;
    if (!sel.data) return `<p class="dim">Loading your forecast…</p>`;
    const rows = compareRows(sel.data, ctx.actuals, sel.quarter);
    if (!rows) return `<p class="dim">No forecast for ${h.esc(sel.quarter)} in that model version</p>`;
    return `<div class="fva-cols"><span></span><span></span><span class="fva-axis"><span>Below forecast</span><span>Above forecast</span></span><span></span><span class="fva-num-h">Forecast → actual</span></div>
      ${fvaBlock("Net sales", rows.sales, h, "sales", sel)}${fvaBlock("Adj. EBITDA", rows.ebitda, h, "ebitda", sel)}${fvaBlock("EBITDA margin", rows.margin, h, null, sel)}${fvaBlock("Free cash flow", rows.cash, h, "cash", sel)}`;
  }
  const fvaLegend = () => `<div class="legend kc-legend"><span><i class="band"></i>In line</span><span><i style="background:${GREEN}"></i>Above your forecast</span><span><i style="background:${REDB}"></i>Below</span></div>`;

  // shown near the top after a new report, until you upload a model of your own based on that quarter
  function reportCard(ctx) {
    const { h, s } = ctx, sel = ctx.comparison && ctx.comparison.top;
    if (!sel) return "";
    const v = sel.version, up = h.fmtDate(String(v.uploadedAt).slice(0, 10));
    return `<section class="card cp-chart kc" id="fva">
      <div class="kc-title"><h2>${h.esc(sel.quarter)} report vs your forecast</h2><span class="unit">${h.esc(ctx.cur || "SEK")} m</span></div>
      <div class="kc-bar"><p class="fva-src">Your forecast is from the model you uploaded ${up} (based on ${h.esc(v.basis || "–")}). ${h.esc(s.name)} reported${sel.reportDate ? " on " + h.fmtDate(sel.reportDate) : ""}.</p>${fvaLegend()}</div>
      ${fvaBody(sel, ctx)}
      <ul class="kc-notes"><li>Shown here until you upload a model based on ${h.esc(sel.quarter)}, then in Model history</li><li>Actual: adjusted EBITDA excluding one-offs. In line: within ±2%, or ±0.5 pp for margins</li></ul>
    </section>`;
  }

  // every version of your model; a version that was in use when a report came out can open that comparison
  function historyCard(ctx, day, nf) {
    const { h, versions } = ctx, c = ctx.comparison || { list: [] }, open = c.open;
    if (!versions.length) return "";
    const rows = versions.map((v, i) => {
      const prev = versions[i + 1], ch = prev && prev.valuePerShare ? v.valuePerShare / prev.valuePerShare - 1 : null;
      // after a year-end report Mr. Market moves the model into the new year (see rollYear in models.js)
      const moved = v.applied ? (/Moved into (\d{4})/.exec(String(v.note || "")) || [])[1] : null;
      const movedTxt = moved ? `Moved into ${moved}: ${/split evenly/.test(v.note) ? `your FY ${moved} forecast split over its quarters` : `the ${moved} quarters follow your model`}, one forecast year added` : null;
      const what = v.applied ? `<b>Mr. Market added ${h.esc(v.basis)} actuals</b><small>${movedTxt || "Your forecasts unchanged, only reported figures and balance sheet"}</small>`
        : `<b>You uploaded ${h.esc(v.fileName)}</b>${v.note ? `<small>${h.esc(v.note)}</small>` : ""}`;
      const reps = c.list.filter(x => x.version.json === v.json);
      const btns = reps.map(x => { const k = v.json + "|" + x.quarter, on = open && FVA_KEY(open) === k;
        return `<button class="link-btn" data-action="fva-open" data-key="${h.esc(k)}" aria-expanded="${!!on}">${on ? `Hide ${h.esc(x.quarter)} comparison` : `Compare with ${h.esc(x.quarter)} report`}</button>`; }).join("");
      let html = `<tr><td>${day(v.uploadedAt)}</td><td class="ev">${what}</td><td>${h.esc(v.basis || "–")}</td><td class="r">${nf(v.valuePerShare)}</td>
        <td class="r">${ch == null ? "<span class='dim'>first</span>" : `<span class="${ch >= 0 ? "pos" : "neg"}">${h.pct(ch)}</span>`}</td>
        <td class="r">${v.priceAtUpload != null ? nf(v.priceAtUpload) : "<span class='dim'>–</span>"}</td>
        <td class="acts">${btns}<button class="link-btn" data-action="download-version" data-path="${h.esc(v.xlsx)}" data-name="${h.esc(v.fileName)}">Download</button></td></tr>`;
      if (open && open.version.json === v.json) html += `<tr class="cmp"><td></td><td colspan="6"><div class="cmp-h"><b>${h.esc(open.quarter)} report${open.reportDate ? ` (${h.fmtDate(open.reportDate)})` : ""} vs the forecast in this model</b>${fvaLegend()}</div>${fvaBody(open, ctx)}</td></tr>`;
      return html;
    }).join("");
    return `<section class="card cp-chart"><h2>Model history</h2><p class="sub">Every version of your model. Where a report came out while a version was in use, you can compare its forecast with the outcome.</p>
      <div class="tbl-scroll"><table class="versions mh"><thead><tr><th>Uploaded</th><th>Version</th><th>Based on</th><th class="r">Value per share</th><th class="r">Change</th><th class="r">Share price</th><th></th></tr></thead><tbody>${rows}</tbody></table></div></section>`;
  }
  /* ---------- alerts: one price alert per company ----------
     Your target price. The line below it shows the implied return at that price. With a model but no target,
     the implied return limit in Settings is used. The evening job compares it with the closing price. */
  function targetHint(ctx, target) {
    const { h, s, data, latest, alerts } = ctx, price = s.price;
    if (!target) return !latest ? "No target set, so no price alert" : alerts.priceOn ? `Alert when the implied return is above ${+(alerts.returnLimit * 100).toFixed(1)}%` : "";
    const gap = !price ? "" : price < target ? "The price is already below" : `${((1 - target / price) * 100).toFixed(1)}% below the price now`;
    if (!data) return gap;
    const imp = impliedWacc(Object.assign({}, ctx, { s: Object.assign({}, s, { price: target }) })), rg = waccRange(data);
    const ret = imp.wacc != null ? `${(imp.wacc * 100).toFixed(1)}%` : /above/.test(imp.error || "") ? `above ${rg.max}%` : `below ${rg.min}%`;
    return `<b>Implied return ${ret}</b> at this price`;
  }
  function alertsCard(ctx) {
    const { h, s, alerts } = ctx, cur = h.esc(ctx.cur || "SEK"), nr = s.nextReportInfo;
    return `<section class="card cp-chart" id="alerts-card"><h2>Alerts</h2><p class="sub">Sent to your phone after closing prices. Choose which alerts you get under <a href="#/settings">Settings</a>.</p>
      <div class="al-grid">
        <div><label for="al-target">Share price below</label>
          <span class="al-in"><input class="field" id="al-target" data-alert="target" type="text" inputmode="decimal" autocomplete="off" placeholder="Not set" value="${alerts.target ? h.fmt(alerts.target).replace(/,/g, "") : ""}"><span>${cur}</span></span>
          <small id="al-hint">${targetHint(ctx, alerts.target)}</small></div>
        <div><label>Next report</label>
          <b class="al-rep">${nr ? h.esc(`${nr.quarter}, ${h.fmtDate(nr.date)}`) : "No date yet"}</b>
          <small>${nr && alerts.reportOn ? "You get a message when it is out" : ""}</small></div>
      </div></section>`;
  }
  const FVA_KEY = x => x.version.json + "|" + x.quarter;

  /* ---------- Key assumptions: full years, 2021 actuals to the last forecast year ----------
     Columns 2021A–2025A (actuals file), 2026E (reported quarters + your forecast for the rest), 2027F– (your model).
     Net sales and EBITDA expand into business areas when the model has more than one. */
  function assumptionsCard(ctx) {
    const { data, result, actuals, h, s } = ctx, A = actuals && actuals.annual, Q = actuals && actuals.quarterly;
    const P = data.periods, L = data.lines, { curYear, qIdx } = curYearQuarters(P);
    const pctf = v => (v * 100).toFixed(1) + "%", open = ctx.assumpOpen || {}, names = segNames(ctx), cur = h.esc(ctx.cur || "SEK"), eByArea = ebitdaByArea(ctx);
    // one column per year: { y, kind: "A" | "E" | "F", i (model FY index for F) }
    const byLabel = {};
    const add = (key, fld) => seriesFor(key, ctx).forEach(x => { const c = byLabel[x.label] = byLabel[x.label] || { y: x.label }; c[fld] = x.actual == null && x.forecast == null ? null : (x.actual || 0) + (x.forecast || 0); c.split = c.split || x.split; c.hasA = c.hasA || x.actual != null; });
    add("sales", "sales"); add("ebitda", "ebitda"); add("ebit", "ebit"); add("fcf", "fcf");
    const cols = Object.values(byLabel).filter(c => +c.y >= 2021).sort((x, y) => +x.y - +y.y);
    const fyIdx = {}; P.forEach((p, i) => { if (p.kind === "FY" && p.status.toLowerCase() === "forecast") fyIdx[p.label.replace(/^FY /, "")] = i; });
    const repQ = qIdx.filter(i => isRep(P[i])), fcQ = qIdx.filter(i => !isRep(P[i]));
    const aVal = (lab, y) => A ? A.value(lab, y) : null;
    cols.forEach(c => {
      if (curYear && c.y === curYear) {
        c.kind = "E";
        const qs = (k, mod) => repQ.reduce((t, i) => t + ((Q && Q.value(k, P[i].label)) || 0), 0) + fcQ.reduce((t, i) => t + (mod(i) || 0), 0);
        c.capex = qs("capex", i => result.capex[i]);
        const tax = qs("income tax", i => v0(L.tax, i)), pbt = qs("profit before tax", i => result.ebit[i] - v0(L.fin, i));
        c.tax = pbt > 0 ? tax / pbt : null;
      } else if (fyIdx[c.y] != null) {
        c.kind = "F"; const i = fyIdx[c.y]; c.capex = result.capex[i]; c.tax = result.taxRate[i];
      } else {
        c.kind = "A"; c.capex = aVal("capex", c.y);
        const tax = aVal("income tax", c.y), pbt = aVal("profit before tax", c.y); c.tax = tax != null && pbt > 0 ? tax / pbt : null;
      }
    });
    const prevSales = c => { const k = cols.indexOf(c); return k > 0 ? cols[k - 1].sales : aVal("net sales", String(+c.y - 1)); };
    // business areas per year (history from the Segments sheet, from 2024)
    const seg = { sales: {}, ebitda: {} };
    if (names.length) ["sales", "ebitda"].forEach(k => segYears(k, ctx).forEach(x => {
      const o = {}; names.forEach(n => { const a = x.act ? x.act[n] : null, f = x.fc ? x.fc[n] : null; o[n] = a == null && f == null ? null : (a || 0) + (f || 0); });
      o._other = x.other; seg[k][x.label] = o;
    }));
    const sv = (k, n, y) => seg[k][y] ? seg[k][y][n] : null;
    // the current-year column is outdated once a later quarter than the model's basis has been reported
    const qn = lab => { const m = /^Q([1-4])\s+(\d{4})$/.exec(String(lab || "")); return m ? +m[2] * 4 + +m[1] : null; };
    const lr = s.lastReport, lastRepQ = repQ.length ? qn(P[repQ[repQ.length - 1]].label) : null;
    const outdated = c => c.kind === "E" && lr && qn(lr.quarter) != null && lastRepQ != null && qn(lr.quarter) > lastRepQ && fcQ.some(i => qn(P[i].label) <= qn(lr.quarter));
    const cell = (c, v, f) => `<td class="${outdated(c) ? "outdated " : ""}${c.kind === "A" ? "act" : ""}">${v == null || !isFinite(v) ? "<span class='dim'>–</span>" : f(v)}</td>`;
    const m0 = v => h.fmt(Math.abs(v) < 0.5 ? 0 : v, 0), n0 = v => h.fmt(v, 0);
    const row = (lab, f, fmt, cls) => [lab, cols.map(c => cell(c, f(c), fmt)), cls || ""];
    const tog = (grp, lab) => names.length
      ? `<button class="as-tog" data-action="assump-open" data-grp="${grp}" aria-expanded="${!!open[grp]}">${lab}<span class="chev" aria-hidden="true"></span></button>` : lab;
    // long area names (AI Clouds, Industrial & Enterprise) shown as initials with the full name on hover, as on the chart buttons
    const areaLab = n => (shortName(n) === n ? h.esc(n) : `<span class="has-tip" title="${h.esc(n)}">${h.esc(shortName(n))}</span>`) + `, ${cur} m`;
    const rows = [];
    rows.push(row(tog("sales", `Net sales, ${cur} m`), c => c.sales, n0, "strong"));
    if (names.length && open.sales) {
      names.forEach(n => {
        rows.push(row(areaLab(n), c => sv("sales", n, c.y), n0, "sub"));
        rows.push(row("Growth", c => { const a = sv("sales", n, c.y), b = sv("sales", n, String(+c.y - 1)); return a != null && b ? a / b - 1 : null; }, pctf, "sub2"));
      });
      if (cols.some(c => Math.abs((seg.sales[c.y] || {})._other || 0) >= 0.5)) rows.push(row(`Eliminations, ${cur} m`, c => seg.sales[c.y] ? seg.sales[c.y]._other : null, m0, "sub"));
    }
    rows.push(row("Sales growth", c => { const b = prevSales(c); return c.sales != null && b ? c.sales / b - 1 : null; }, pctf));
    if (names.length && eByArea) {
      rows.push(row(tog("ebitda", `EBITDA, ${cur} m`), c => c.ebitda, n0, "strong"));
      if (open.ebitda) {
        names.forEach(n => {
          rows.push(row(areaLab(n), c => sv("ebitda", n, c.y), n0, "sub"));
          rows.push(row("Margin", c => { const e = sv("ebitda", n, c.y), x = sv("sales", n, c.y); return e != null && x ? e / x : null; }, pctf, "sub2"));
        });
        if (cols.some(c => Math.abs((seg.ebitda[c.y] || {})._other || 0) >= 0.5)) rows.push(row(`Central costs, ${cur} m`, c => seg.ebitda[c.y] ? seg.ebitda[c.y]._other : null, m0, "sub"));
      }
      rows.push(row("EBITDA margin", c => c.sales ? c.ebitda / c.sales : null, pctf));
    } else if (names.length) {
      // business areas without their own EBITDA (Nvidia reports profit for the group only)
      rows.push(row(`EBITDA, ${cur} m`, c => c.ebitda, n0, "strong"));
      rows.push(row("EBITDA margin", c => c.sales ? c.ebitda / c.sales : null, pctf));
    } else {
      rows.push(row("EBITDA margin", c => c.sales ? c.ebitda / c.sales : null, pctf, "strong"));
    }
    rows.push(row("EBIT margin", c => c.sales ? c.ebit / c.sales : null, pctf));
    rows.push(row("Capex % of sales", c => c.sales && c.capex != null ? c.capex / c.sales : null, pctf));
    rows.push(row("Tax rate", c => c.tax, pctf));
    rows.push(row(`Free cash flow, ${cur} m`, c => c.fcf, n0, "strong"));
    const inp = data.inputs, tv = String(inp.method || "").toLowerCase() === "terminal growth" ? `terminal growth ${pctf(inp.growth)}` : `exit multiple ${h.fmt(inp.multiple, 1)}x EV/EBITDA`;
    const qName = i => P[i].label.slice(0, 2);
    const eNote = curYear && repQ.length && fcQ.length ? `${curYear}E = ${repQ.length > 1 ? qName(repQ[0]) + "–" + qName(repQ[repQ.length - 1]) : qName(repQ[0])} reported + your ${fcQ.length > 1 ? qName(fcQ[0]) + "–" + qName(fcQ[fcQ.length - 1]) : qName(fcQ[0])} forecast.` : "";
    const notes = ["A = actual, E = estimate, F = your forecast.", eNote, "Actual EBITDA is adjusted (excluding one-offs)."].filter(Boolean);
    if (names.length) {
      // first reported year per business area (Hexatronic: all from 2024; Nvidia: Edge Computing from 2021, the rest from 2024)
      const first = n => Object.keys(seg.sales).sort().find(y => seg.sales[y][n] != null && cols.some(c => c.y === y && c.kind === "A"));
      const fy = names.map(first), byYear = {};
      names.forEach((n, j) => { if (fy[j]) (byYear[fy[j]] = byYear[fy[j]] || []).push(h.esc(n)); });
      const ys = Object.keys(byYear).sort();
      if (ys.length === 1) notes.push(`Business areas from ${ys[0]}.`);
      else if (ys.length > 1) {
        const main = ys.reduce((a, b) => byYear[b].length > byYear[a].length ? b : a);
        notes.push(`Business areas from ${main} (${ys.filter(y => y !== main).map(y => `${byYear[y].join(", ")} from ${y}`).join(", ")}).`);
      }
      if (!eByArea) notes.push("EBITDA for the group only.");
    }
    if (ctx.fiscal) notes.push(fiscalFoot(ctx.fiscal) + ".");
    // six-digit figures (Nvidia, USD m) need tighter cells so all years fit the card
    const dense = cols.some(c => Math.abs(c.sales || 0) >= 100000);
    const hdr = c => { const od = outdated(c), fn = fiscalNote(ctx.fiscal, c.y);
      return `<th class="${od ? "outdated " : ""}${c.kind === "A" ? "act" : ""}${c.kind === "E" ? " est" : ""}${fn ? " has-tip" : ""}"${fn ? ` title="${h.esc(fn)}"` : ""}>${h.esc(c.y + c.kind)}${od ? `<small>Outdated · actuals reported ${h.esc(h.fmtDate(lr.date).replace(/ \d{4}$/, ""))}</small>` : ""}</th>`; };
    return `<section class="card cp-chart"><h2>Key assumptions</h2><p class="sub">From your model. WACC ${pctf(inp.wacc)}, ${tv}.</p>
        <div class="tbl-scroll"><table class="assump${dense ? " dense" : ""}"><thead><tr><th>${cur} m / %</th>${cols.map(hdr).join("")}</tr></thead>
        <tbody>${rows.map(([lab, cells, cls]) => `<tr class="${cls}"><th>${lab}</th>${cells.join("")}</tr>`).join("")}</tbody></table></div>
        <p class="as-note">${notes.join(" ")}</p></section>`;
  }

  function render(el, ctx) {
    const { s, h, latest, data, result, versions, hasTemplate, connected } = ctx;
    const st = ctx.status || {};
    const loadingModels = connected && st.models === "loading", modelsFailed = connected && st.models === "error";
    const nf = (v, d) => v == null || !isFinite(v) ? "–" : h.fmt(v, d);
    const day = v => v ? h.fmtDate(String(v).slice(0, 10)) : "–";
    const up = latest && s.price ? latest.valuePerShare / s.price - 1 : null;
    // implied return: the discount rate at which your model's value per share equals today's share price
    const imp = (() => {
      if (!latest) return { text: "–", sub: loadingModels ? "loading…" : modelsFailed ? "could not load" : "no model yet" };
      if (!data) return { text: "–", sub: "loading…" };
      if (s.price == null) return { text: "–", sub: "no share price" };
      const r = impliedWacc(ctx), base = data.inputs && data.inputs.wacc;
      const sub = base != null ? `your WACC is set to ${(base * 100).toFixed(1)}%` : "at today's price";
      if (r.wacc != null) return { text: (r.wacc * 100).toFixed(1) + "%", sub };
      const rg = waccRange(data);
      return /above/.test(r.error || "") ? { text: `Above ${rg.max}%`, sub } : { text: `Below ${rg.min}%`, sub };
    })();
    const nextRep = s.report ? `next report ${h.fmtDate(s.report)}${h.daysTo(s.report) >= 0 ? ` (in ${h.daysTo(s.report)} days)` : ""}` : "";
    let html = `<a href="#/" class="back">‹ Watchlist</a>
    <div class="cp-head">
      <div class="cp-title">${h.flag(s.country)}<div><h1>${h.esc(s.name)}</h1><small>${h.esc(s.ticker)}${nextRep ? " · " + nextRep : ""}</small></div></div>
    </div>
    <div class="cp-stats">
      <div class="stat"><small>Your implied value</small><b>${latest ? nf(latest.valuePerShare) : "–"}</b><span class="dim">${latest ? (latest.applied ? `incl. ${h.esc(latest.basis)} actuals` : `${h.esc(ctx.cur || "SEK")} per share`) : loadingModels ? "loading…" : modelsFailed ? "could not load" : "no model yet"}</span></div>
      <div class="stat"><small>Latest share price</small><b>${s.price != null ? h.fmt(s.price) : "–"}</b><span class="${s.day >= 0 ? "pos" : "neg"}">${s.day != null ? h.pct(s.day, 2) + (s.priceDate ? " on " + h.fmtDate(s.priceDate) : " today") : ""}</span></div>
      <div class="stat ${up == null ? "" : up >= 0 ? "stat-up" : "stat-down"}"><small>Upside</small><b>${up == null ? "–" : h.pct(up)}</b><span class="dim">${up == null ? "" : `your value is ${h.fmt(Math.abs(latest.valuePerShare - s.price))} ${h.esc(ctx.cur || "SEK")} ${latest.valuePerShare >= s.price ? "above" : "below"} the price`}</span></div>
      <div class="stat"><small>Implied annual return</small><b>${imp.text}</b><span class="dim">${imp.sub}</span></div>
    </div>`;
    // a new report since the model: short banner
    if (false) {
    } else if (latest && s.modelStatus && s.modelStatus.kind === "update" && s.lastReport) {
      const lr = s.lastReport, ap = ctx.apply;
      const q = ap ? ap.quarter.split(" ")[0] : lr.quarter.split(" ")[0];
      const main = ap && !ap.error
        ? `<button class="pill sm primary" data-action="apply-actuals">Update to ${h.esc(q)} actuals · ${h.fmt(ap.from)} → ${h.fmt(ap.to)}</button>`
        : `<button class="pill sm primary" data-action="upload">Upload your updated model</button>`;
      html += `<section class="cp-banner"><span class="cp-banner-dot"></span><span><b>${h.esc(s.name)} published its ${h.esc(lr.quarter)} report on ${h.fmtDate(lr.date)}.</b> Your model still uses forecasts for ${h.esc(lr.quarter)}.${ap && ap.error ? ` <span class="dim">${h.esc(ap.error)}.</span>` : ""}${lr.url ? ` <a href="${h.esc(lr.url)}" target="_blank" rel="noopener">Read report</a>` : ""}
        ${ap && !ap.error ? `<br><button class="link-btn sm" data-action="upload">Already updated your model yourself? Upload it</button>` : ""}</span>
        <span class="cp-banner-acts">${main}</span></section>`;
    }

    // ---- model card
    const histBtn = ctx.hasActuals ? `<button class="pill" data-action="download-actuals"><svg><use href="#i-down"/></svg>Download historical financials</button>` : "";
    const tplBtn = hasTemplate
      ? `<button class="pill" data-action="download-template"><svg><use href="#i-down"/></svg>Download transfer sheet</button>`
      : `<span class="dim small">No transfer sheet developed yet for this company</span>`;
    html += `<section class="card cp-model"><div class="cp-model-head"><h2>Your model</h2></div>`;
    if (modelsFailed) {
      html += errorBox(h, "Your models could not be loaded from GitHub.", st.modelsErr || "");
    } else if (loadingModels && !latest) {
      html += `<p class="dim">Loading your models…</p>`;
    } else if (latest) {
      html += `<p class="cp-file"><svg class="xl"><use href="#i-xl"/></svg><span><b>${h.esc(latest.fileName || "Model")}</b><br><span class="dim small">${latest.applied ? "Updated" : "Uploaded"} ${day(latest.uploadedAt)} · based on ${h.esc(latest.basis || "–")}</span></span></p>
      <div class="cp-actions"><button class="pill primary" data-action="upload"><svg><use href="#i-up"/></svg>Upload new version</button>
      <button class="pill" data-action="download-model"><svg><use href="#i-down"/></svg>Download my model</button>${tplBtn}${histBtn}</div>
      ${latest.applied ? `<p class="cp-hint">Updated with ${h.esc(latest.basis)} actuals. Want to review your assumptions? <button class="link-btn" data-action="download-model">Download your updated model</button>, change what you like and upload it again</p>` : ""}`;
    } else {
      html += `<ol class="steps">
        <li><b>Download the transfer sheet</b> for ${h.esc(s.name)}. ${hasTemplate ? "" : "<span class='dim'>(not available yet)</span>"}</li>
        <li><b>Copy it into your DCF</b> in Excel, link the orange cells and save.</li>
        <li><b>Upload your model</b>. Mr. Market checks it and shows your value per share.</li></ol>
      <div class="cp-actions"><button class="pill primary" data-action="upload"><svg><use href="#i-up"/></svg>Upload model</button>${tplBtn}${histBtn}</div>`;
    }
    if (!connected) html += `<p class="note">Connect GitHub under Settings to store models and transfer sheets.</p>`;
    html += `</section>`;

    // ---- target price and return limit for phone notifications
    if (connected && ctx.alerts) html += safe("Alerts", h, () => alertsCard(ctx));

    // ---- the newest report vs your forecast (until you update your model)
    if (latest) html += safe("Report vs your forecast", h, () => reportCard(ctx));

    // ---- key chart: history + your forecast (switchable)
    if (st.actualsErr) html += `<section class="card cp-chart">${errorBox(h, "Historical financials could not be loaded.", st.actualsErr)}</section>`;
    html += safe("The chart", h, () => buildKeyChart(ctx));

    // ---- visuals from the latest model
    if (data && result) {
      const P = data.periods, fc = P.map(p => p.status.toLowerCase() === "forecast");
      const yi = P.map((p, i) => i).filter(i => fc[i] && P[i].kind === "FY");
      html += safe("The valuation", h, () => valuationCard(ctx));
      html += safe("Key assumptions", h, () => assumptionsCard(ctx));
    } else if (latest && connected) {
      html += st.modelDataErr
        ? `<section class="card cp-chart">${errorBox(h, "Your model could not be loaded.", st.modelDataErr)}</section>`
        : `<section class="card cp-chart"><p class="dim">Loading your model…</p></section>`;
    }

    // ---- model history
    html += safe("Model history", h, () => historyCard(ctx, day, nf));
    el.innerHTML = `<div class="cp">${html}</div>`;
  }

  window.MMCompany = { VERSION: "0.46", render, updateValuation, impliedWacc, fvaPopup, targetHint };
})();
