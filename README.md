# Mr. Market

A personal stock watchlist that keeps DCF models alive: compare today's share price with your own valuation,
see your forecast before each quarterly report, and track actual results against your assumptions.

## How it is built

- **This repo (public):** the app itself, served by GitHub Pages. Plain HTML/JavaScript, no build step, no secrets.
- **Data repo (private, added later):** watchlist, parsed transfer sheets and model history as JSON,
  read and written through the GitHub Contents API with a fine-grained token limited to that repo.

## Transfer sheet

Each company model includes a standardised transfer sheet (Forecast, Valuation, Actuals quarterly,
Actuals annual). The app reads rows by their labels, not by cell addresses.

## Status

- v0.1: watchlist page with placeholder prices; Hexatronic valuation from transfer sheet v3.
- v0.2: multiple watchlists (create, switch, rename, delete with double confirmation), search-and-add, day change in % or SEK, sortable columns, next report column, blue theme.
- v0.3: removed chart card and report banner; round country flags; Price / Key figures / History tabs like Avanza with averages row.
- v0.4: first column renamed Company; first tab renamed Value vs. price.
- v0.5: Mr. Market top bar; cache-busting version tags on styles.css and app.js.
- v0.6: real end-of-day prices, key figures, history and report dates from Yahoo Finance via a nightly GitHub Actions job in the private data repo; Settings dialog for the GitHub connection.
- v0.7: 'as of' date under each last price (or 'demo price' when not connected).
- v0.8: Refresh prices button that starts the data workflow from the app and reloads when done (token needs Actions: Read and write).
- v0.9: automatic update check via version.json, so new releases load without private browsing.

## Releasing a new version
Bump the number in four places: `version.json`, `APP_VERSION` in `app.js`, and the two `?v=` tags in `index.html`.
- v0.10: company page (value, model card, charts, key assumptions, version history); upload a full DCF or transfer sheet, review checks, save to the data repo; download transfer sheet template, latest model and earlier versions.
- v0.11: key chart on the company page (Revenue, EBITDA, EBIT, Net income, Free cash flow) with actual history from actuals/<TICKER>_actuals.xlsx and your forecast; CAGR arrows, margin and EPS pills; download historical data.
- v0.12: chart redesign (fixed selector, legend top-right, notes bottom-left, no y-axis, grey actual area, thinner CAGR arrows, coloured pills), ROIC view, waterfall in the same style, Download historical data in the model card.
- v0.13: labels of negative bars kept clear of the x-axis; CAGR n/a for negative start or end values; 'Download historical financials'.
- v0.14: valuation card with value-per-share panel (share price, upside) and a WACC slider with reset to the model's WACC.
- v0.15: 'Match share price' sets the WACC so your value equals today's share price (market-implied return); neutral label at 0.0% upside.
- v0.16: button renamed to 'Implied return'.
- v0.17: robust loading: loading and error states instead of 'No model yet', retry, failed loads never cached as 'no data', each page section fails independently, unexpected errors shown.
- v0.18: release guard: if files from two versions are loaded during a deployment, the app shows a notice, refreshes the files and reloads.

## Releasing
Upload all changed files in one commit (Add file → Upload files), so GitHub Pages deploys them together. Bump the version in version.json, APP_VERSION in app.js, VERSION in models.js and company.js, --mm-version in styles.css and the ?v= tags in index.html.
- v0.19: larger, vertically centred Mr. Market logo that links to the start page.
- v0.20: My models page (one row per company, status chips, Needs update filter, version history with notes, hide/show versions); new upload dialog (drop or browse, company read from the file with confirmation and Change); template 1.1 ticker cell.
- v0.21: report detection: last and next report dates (reports.json first, then Yahoo), 'Reported' in the watchlist for a week, amber 'Q3 reported · not reviewed' model status, banner on the company page.
- v0.22: Forecast vs actual card: per reported quarter, your last model before the report vs actuals (sales, adjusted EBITDA, margin by business area and group), quarter chips.
- v0.23: forecast vs actual redesign (category squares, thin line with a marker per row, no headline), free cash flow at group level.
- v0.24: click Net sales, Adj. EBITDA or Free cash flow in Forecast vs actual for a pop-up with what drove the difference (bridge charts).
- v0.25: automatic roll-forward: new quarter's actuals applied to a copy of your model (reported quarter, balance sheet and valuation date), saved as an Auto version; value bridge in Forecast vs actual; Keep my assumptions.
- v0.26: after a report nothing changes in your valuation until you choose: update your model yourself (Mr. Market checks the history and fills it in) or Apply actuals (Mr. Market updates the transfer sheet in your file: latest quarter, history and balance sheet). Outdated quarters are marked in Key assumptions. Template 1.2: 4 history quarters filled by Mr. Market, forecast quarters for the rest of the year, 7 forecast years. The downloadable transfer sheet always has the latest quarter.
- v0.27: one update journey: "Update to Q3 actuals" as the default (Mr. Market applies actuals in the transfer sheet; shared formulas are split, every other cell is verified unchanged), uploads of a file that is behind get the actuals applied (ticked by default). Template 1.2 in layout B: last year Q1-Q4 + this year Q1-Q4 (actuals where reported), blue = typed in by Mr. Market, n/a where a figure isn't reported, no share price row, no freeze panes.
- v0.28: transfer sheet headings are fixed values written by Mr. Market (they never move away from their numbers); changing the latest reported quarter only switches that quarter to Actual. Q4 actuals can be applied (valuation date 31 Dec); rolling into the new year is a separate step.
- v0.29: reads the historical file format 1.1 (acquired growth and currency in %).
- v0.30: unlock with a password: Settings encrypts your token with a password you choose (PBKDF2 + AES-GCM) into token-lock.json in this repo; on a new device or in a private window Mr. Market asks for the password instead of the token. Pasting the token still works.
- v0.31: password for unlocking needs at least 12 characters (was 16).
- v0.32: simpler Settings: Logged in / Not logged in with Log out and Log in, Change password, and the GitHub connection fields moved under Developer settings (shown when logged in, when no password exists, or with ?dev=1).
- v0.33: company page cards: "Implied annual return" replaces "Model" (the discount rate at which your value per share equals today's price, i.e. the annual return if your forecasts come true); "Your implied value"; Upside shows the difference in SEK; "Latest share price" with the date of the daily change. "Template 1.2" removed from the Your model line.
- v0.34: key chart renamed "Key financials". It reads template 1.2 correctly: last year is a full reported year, this year is reported quarters + your forecast for the rest (was missing, e.g. 2026), on every metric tab and in the CAGR arrows; ROIC no longer counts last year's quarters twice; this year's free cash flow uses the Mr. Market definition; valuation chart's cash-flow years start at the first forecast year. Margin and EPS pills are outlined ovals (navy for actual, light blue for forecast) with black text, as wide as the bars, explained in the legend; one smaller font size for totals, years, pills and CAGR labels; slightly wider bars; a thin navy line under Actual and a light blue line under Your forecast, as wide as the bars in each section; ACTUAL heading in navy; legend "Reported + your forecast"; SEK m box centred on the chart title.
- v0.35: CAGR arrows lower, spanning the bars of each section, in the same grey as the year labels, with black labels; "n/a" when a growth rate cannot be calculated. Waterfall and bridge charts: very thin connector lines between the boxes at the running total. Deductions in the value waterfall (net debt, leases, earn-outs) in grey instead of red. Valuation card titled "Your valuation". Value panel tidied: one font size, units in the labels, numbers in one right-aligned column, two groups (value per share; share price and upside), share price date moved to the chart note. Waterfall values and axis labels in the same font size as the key chart. Valuation card: toggle at the top between "Value per share" (WACC slider, what-if) and "Implied return" (fixed: the return at which your value equals today's price, with the waterfall at that rate down to market value); the "Implied return" button under the slider is removed.
- v0.36: "Forecast vs actual" and "Version history" replaced. After a new report, a "Q3 2026 report vs your forecast" card near the top says which model it compares with (your last model before the report) and stays until you upload a model based on that quarter. "Model history" lists every version with value per share and the share price that day; a version that was in use when a report came out has "Compare with Q3 2026 report", which opens the comparison under that row. "Actuals applied" badge replaced by "Mr. Market added Q3 2026 actuals". Reported quarters always come from Mr. Market's historical data: on upload, reported cells in your transfer sheet that differ from what the company reported are replaced (and listed in the review).
- v0.37: Key financials can show one business area. Buttons beside the title (Group, then each business area in your model) switch Revenue and EBITDA to that area, with its own EBITDA margin and CAGR. History comes from the reported segment figures (from 2024 for Hexatronic), the forecast from your model. On the other metrics the buttons are greyed out. They only appear for companies whose model has business areas.
- v0.38: Key assumptions runs year by year, from 2021A (actuals) through 2026E (reported quarters + your forecast for the rest of the year) to 2027F onwards (your model). Net sales and EBITDA are clickable when the model has business areas: they open to show each area's sales and growth, or EBITDA and margin, plus eliminations / central costs. Business areas show from 2024, when Hexatronic started reporting them.
- v0.39: Nvidia (NVDA) is the first non-Swedish company. Its pages show USD, the share price comes from New York (data repo fetch, run after the US close), and the valuation adds Nvidia's equity investments at book value as their own step (zero steps such as leases are hidden). Years are calendar years; hover a year to see Nvidia's own fiscal period. Business areas Hyperscale, ACIE and Edge Computing; EBITDA for the group only. Actuals are filled in with Nvidia's real quarter-end dates.
- v0.41: Files Mr. Market updated (actuals applied) are read correctly when uploaded again before Excel has opened them. Such a file still holds the old formula results, so Mr. Market works out the quarter statuses from "Latest reported quarter" itself and skips the checks against the sheet's own totals and value per share. The review shows a line saying so.
- v0.42: moving into a new year. After the year-end (Q4) report, applying the actuals also moves your transfer sheet and model into the new year: last year's quarters become the reported year just ended, the new year's four quarters take your forecast (one link per quarter when your sheet sums four quarters of your model, e.g. =SUM(Valuation!H6:K6), otherwise your full-year link divided by 4), the later forecast years keep your links one column further left, and one year is added at the end (the last year grown at your terminal growth, so the value is unchanged under the terminal growth method). A model or file still in last year's layout is moved before a Q1 report is applied. Download transfer sheet brings the template up to the latest reported quarter, through the year-end, and shows an error instead of silently giving an older sheet. A transfer sheet whose forecast cells refer to cells in the transfer sheet itself is not moved; you are asked to link the new year's sheet instead.
- v0.43: one combined "Depreciation & amortisation" line. A transfer sheet can have one D&A line instead of separate depreciation and amortisation lines (the Nvidia template does). Mr. Market reads it, values it the same way, and fills its reported quarters from "D&A, total" in the historical data. Sheets with two lines (Hexatronic) work as before.
- v0.44: one font everywhere. Headings and the Mr. Market name now use IBM Plex Sans like the rest of the text (Newsreader removed).
- v0.45: the "Report calendar" tab is removed (it was a placeholder with nothing behind it). The next report dates in the watchlist and on the company pages work as before.
- v0.46: phone notifications, and Settings as its own tab. Watchlists are saved in the data repo (watchlists.json) and follow you between devices; changes made on two devices are combined, and a device with lists of its own from before asks once whether to add them. Add Mr. Market to the home screen and turn on notifications under Settings: new reports, and one price alert per company (your target price on the company page, which shows the implied return at that price, or an implied return above 15% when no target is set). Reminders before reports and moves above 7% can be turned on. The alerts are sent by notify/ in the data repo after closing prices; the rules against repeated alerts are in notify/rules.mjs there. New files: sw.js, manifest.webmanifest and icons/. Settings are saved in alerts.json and connected devices in push.json in the data repo.
- v0.47: on the company page, the Alerts card sits between Key assumptions and Model history.
