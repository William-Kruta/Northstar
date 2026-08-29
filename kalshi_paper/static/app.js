"use strict";

const state = {
  route: "screener",
  markets: [],
  status: null,
  selectedTicker: localStorage.getItem("northstar:selectedTicker") || null,
  ticketSide: "yes",
  filters: { q: "", minProbability: 0.70, minVolume: 0, maxSpread: 0.10, maxExpirationDays: null, category: "all" },
};

const routeMeta = {
  screener: ["DISCOVER", "Opportunity screener"],
  research: ["ANALYZE", "Research desk"],
  relative: ["COMPARE", "Relative value"],
  portfolio: ["MONITOR", "Paper portfolio"],
  alerts: ["WATCH", "Alerts"],
  calibration: ["LEARN", "Calibration"],
  settings: ["CONTROL", "Safeguards"],
};

const categoryColors = ["#176f50", "#416c7e", "#bd7a20", "#734f86", "#a44d48", "#62734f"];

document.addEventListener("DOMContentLoaded", boot);

async function boot() {
  bindShell();
  const requestedTicker = new URLSearchParams(location.search).get("ticker");
  if (requestedTicker) {
    state.selectedTicker = requestedTicker;
    localStorage.setItem("northstar:selectedTicker", requestedTicker);
  }
  const hashRoute = location.hash.replace("#", "");
  if (routeMeta[hashRoute]) state.route = hashRoute;
  try {
    await loadMarkets(false);
    await updateAlertCount();
    await navigate(state.route, false);
  } catch (error) {
    renderFatal(error);
  }
}

function bindShell() {
  document.querySelectorAll("[data-route]").forEach((button) => {
    button.addEventListener("click", () => navigate(button.dataset.route));
  });
  document.getElementById("refresh-button").addEventListener("click", refreshAll);
  document.getElementById("mobile-menu").addEventListener("click", () => document.getElementById("sidebar").classList.toggle("open"));
  document.getElementById("modal-backdrop").addEventListener("click", (event) => {
    if (event.target.id === "modal-backdrop") closeModal();
  });
  window.addEventListener("hashchange", () => {
    const route = location.hash.replace("#", "");
    if (routeMeta[route] && route !== state.route) navigate(route, false);
  });
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
    ...options,
  });
  if (!response.ok) {
    let detail = `${response.status} ${response.statusText}`;
    try {
      const body = await response.json();
      detail = body.detail || detail;
      if (Array.isArray(detail)) detail = detail.map((item) => item.msg).join(", ");
    } catch (_) { /* use HTTP status */ }
    throw new Error(detail);
  }
  if (response.status === 204) return null;
  return response.json();
}

async function loadMarkets(force = false) {
  const data = await api(`/api/markets${force ? "?force=true" : ""}`);
  state.markets = data.markets;
  state.status = data.status;
  renderFeedStatus();
}

async function refreshAll() {
  const button = document.getElementById("refresh-button");
  button.classList.add("spinning");
  try {
    await loadMarkets(true);
    await updateAlertCount();
    await renderRoute();
    toast("Market desk refreshed", `${state.markets.length} markets updated from the ${state.status.source} feed.`);
  } catch (error) {
    toast("Refresh failed", error.message, true);
  } finally {
    button.classList.remove("spinning");
  }
}

function renderFeedStatus() {
  const status = document.getElementById("feed-status");
  const source = state.status?.source || "loading";
  status.className = `feed-status ${source}`;
  status.innerHTML = `<span></span><b>${source === "live" ? "Live public data" : source === "demo" ? "Demo fallback" : "Connecting"}</b>`;
  status.title = state.status?.error || `Updated ${formatDate(state.status?.updated_at, true)}`;
}

async function updateAlertCount() {
  try {
    const data = await api("/api/alerts");
    const triggered = data.alerts.filter((alert) => alert.triggered).length;
    document.getElementById("alert-count").textContent = triggered;
  } catch (_) { /* non-critical */ }
}

async function navigate(route, updateHash = true) {
  if (!routeMeta[route]) route = "screener";
  state.route = route;
  if (updateHash) history.pushState(null, "", `#${route}`);
  document.querySelectorAll(".nav-item[data-route]").forEach((item) => item.classList.toggle("active", item.dataset.route === route));
  document.getElementById("sidebar").classList.remove("open");
  document.getElementById("section-eyebrow").textContent = routeMeta[route][0];
  document.getElementById("section-title").textContent = routeMeta[route][1];
  document.getElementById("app").innerHTML = `<div class="loading-page"><div class="loader"></div><p>Opening ${escapeHtml(routeMeta[route][1].toLowerCase())}…</p></div>`;
  await renderRoute();
  document.getElementById("app").focus({ preventScroll: true });
}

async function renderRoute() {
  try {
    const renderers = {
      screener: renderScreener,
      research: renderResearch,
      relative: renderRelative,
      portfolio: renderPortfolio,
      alerts: renderAlerts,
      calibration: renderCalibration,
      settings: renderSettings,
    };
    await renderers[state.route]();
  } catch (error) {
    document.getElementById("app").innerHTML = errorState(error);
  }
}

function renderScreener() {
  const categories = [...new Set(state.markets.map((market) => market.category))].sort();
  const filtered = filteredMarkets();
  const highProbability = state.markets.filter((market) => market.implied_probability >= .8).length;
  const tight = state.markets.filter((market) => market.spread != null && market.spread <= .02).length;
  const researched = state.markets.filter((market) => market.user_probability != null).length;
  const positiveEdge = state.markets.filter((market) => market.edge != null && market.edge > 0).length;

  document.getElementById("app").innerHTML = `
    <div class="page-head">
      <div>
        <h2>Find the price worth questioning.</h2>
        <p>Start with high implied probabilities, then narrow by executability, liquidity, and your own independently researched edge.</p>
      </div>
      <button class="button primary" id="review-top">Review top candidate <span>→</span></button>
    </div>
    <section class="metric-grid">
      ${metric("High probability", highProbability, "80% implied or higher", "◎")}
      ${metric("Tight markets", tight, "Spread of 2¢ or less", "⇆")}
      ${metric("Researched", researched, "Markets with your estimate", "⌁")}
      ${metric("Positive edge", positiveEdge, "After estimated fee", "+")}
    </section>
    <section class="panel">
      <div class="panel-header">
        <div><h3>Open markets</h3><p>Prices shown are executable asks and derived implied probabilities.</p></div>
        <span class="spacer"></span><span class="pill ${state.status?.source === "live" ? "good" : "warn"}">${state.status?.source || "—"} feed</span>
      </div>
      <div class="filter-bar">
        <div class="search-field"><input class="input" id="filter-q" placeholder="Search title or ticker" value="${escapeAttr(state.filters.q)}"></div>
        <div class="field"><label>Min probability</label><select class="select" id="filter-probability">
          ${option(.5, "50%", state.filters.minProbability)}${option(.7, "70%", state.filters.minProbability)}${option(.8, "80%", state.filters.minProbability)}${option(.9, "90%", state.filters.minProbability)}${option(.95, "95%", state.filters.minProbability)}
        </select></div>
        <div class="field"><label>Min volume</label><select class="select" id="filter-volume">
          ${option(0, "Any", state.filters.minVolume)}${option(100, "100", state.filters.minVolume)}${option(1000, "1,000", state.filters.minVolume)}${option(10000, "10,000", state.filters.minVolume)}
        </select></div>
        <div class="field"><label>Max spread</label><select class="select" id="filter-spread">
          ${option(.1, "10¢", state.filters.maxSpread)}${option(.05, "5¢", state.filters.maxSpread)}${option(.03, "3¢", state.filters.maxSpread)}${option(.02, "2¢", state.filters.maxSpread)}${option(.01, "1¢", state.filters.maxSpread)}
        </select></div>
        <div class="field"><label>Resolves within · days</label><input class="input" id="filter-expiration" type="number" min="1" max="3650" step="1" placeholder="Any time" value="${state.filters.maxExpirationDays ?? ""}"></div>
        <div class="field"><label>Category</label><select class="select" id="filter-category">
          <option value="all">All categories</option>${categories.map((category) => `<option value="${escapeAttr(category)}" ${category === state.filters.category ? "selected" : ""}>${escapeHtml(category)}</option>`).join("")}
        </select></div>
        <button class="button clear-filters" id="clear-filters">Reset</button>
      </div>
      <div id="market-table">${marketTable(filtered)}</div>
    </section>`;

  ["filter-q", "filter-probability", "filter-volume", "filter-spread", "filter-expiration", "filter-category"].forEach((id) => {
    document.getElementById(id).addEventListener(["filter-q", "filter-expiration"].includes(id) ? "input" : "change", updateFilters);
  });
  document.getElementById("clear-filters").addEventListener("click", () => {
    state.filters = { q: "", minProbability: .7, minVolume: 0, maxSpread: .10, maxExpirationDays: null, category: "all" };
    renderScreener();
  });
  document.getElementById("review-top").addEventListener("click", () => openResearch(filtered[0]?.ticker || state.markets[0]?.ticker));
  bindMarketRows();
}

function updateFilters() {
  state.filters = {
    q: document.getElementById("filter-q").value,
    minProbability: Number(document.getElementById("filter-probability").value),
    minVolume: Number(document.getElementById("filter-volume").value),
    maxSpread: Number(document.getElementById("filter-spread").value),
    maxExpirationDays: document.getElementById("filter-expiration").value === "" ? null : Number(document.getElementById("filter-expiration").value),
    category: document.getElementById("filter-category").value,
  };
  document.getElementById("market-table").innerHTML = marketTable(filteredMarkets());
  bindMarketRows();
}

function filteredMarkets() {
  const q = state.filters.q.trim().toLowerCase();
  return state.markets.filter((market) => {
    const matchesText = !q || `${market.title} ${market.ticker} ${market.event_title}`.toLowerCase().includes(q);
    const matchesExpiration = state.filters.maxExpirationDays == null ||
      (market.days_to_expiration != null && market.days_to_expiration <= state.filters.maxExpirationDays);
    return matchesText && market.implied_probability >= state.filters.minProbability && market.volume >= state.filters.minVolume &&
      (market.spread == null || market.spread <= state.filters.maxSpread) &&
      matchesExpiration &&
      (state.filters.category === "all" || market.category === state.filters.category);
  }).sort((a, b) => {
    const aScore = (a.edge ?? 0) * 4 + a.implied_probability + Math.log10(a.volume + 1) / 20 - (a.spread ?? .2);
    const bScore = (b.edge ?? 0) * 4 + b.implied_probability + Math.log10(b.volume + 1) / 20 - (b.spread ?? .2);
    return bScore - aScore;
  });
}

function marketTable(markets) {
  if (!markets.length) return emptyState("⌕", "No markets match", "Try widening the probability, spread, or volume filters.");
  return `<div class="table-wrap"><table class="data-table">
    <thead><tr><th>Market</th><th>Implied</th><th>YES ask</th><th>Spread</th><th>Your estimate</th><th>Net edge</th><th>Volume</th><th>Resolves</th><th>Risk</th></tr></thead>
    <tbody>${markets.slice(0, 250).map((market) => `
      <tr data-ticker="${escapeAttr(market.ticker)}">
        <td><div class="market-cell"><i class="category-mark" style="background:${categoryColor(market.category)}"></i><div><span class="market-title">${escapeHtml(market.title)}</span><span class="market-meta"><b>${escapeHtml(market.category)}</b><span>·</span><span class="mono">${escapeHtml(market.ticker)}</span></span></div></div></td>
        <td><span class="price">${pct(market.implied_probability)}</span></td>
        <td><span class="price">${cents(market.yes_ask)}</span></td>
        <td>${market.spread == null ? "—" : `<span class="mono">${cents(market.spread)}</span><span class="spread-bar"><i style="width:${Math.min(100, market.spread * 1000)}%"></i></span>`}</td>
        <td>${market.user_probability == null ? `<span class="subtle">Not set</span>` : `<span class="price">${pct(market.user_probability)}</span>`}</td>
        <td>${market.edge == null ? "—" : `<span class="price ${market.edge > 0 ? "positive" : "negative"}">${signedCents(market.edge)}</span>`}</td>
        <td class="mono">${compact(market.volume)}</td>
        <td title="${escapeAttr(formatDate(market.filter_expiration_time))}">${market.days_to_expiration == null ? "—" : formatDuration(market.days_to_expiration)}</td>
        <td><span class="pill ${market.settlement_risk === "low" ? "good" : market.settlement_risk === "high" ? "bad" : "warn"}">${market.settlement_risk}</span></td>
      </tr>`).join("")}</tbody>
    </table></div><div class="table-footer">Showing ${Math.min(250, markets.length)} of ${markets.length} matching markets · Click any row to open the research desk</div>`;
}

function bindMarketRows() {
  document.querySelectorAll("[data-ticker]").forEach((row) => row.addEventListener("click", (event) => {
    if (event.target.closest("button, a")) return;
    openResearch(row.dataset.ticker);
  }));
}

function openResearch(ticker) {
  if (!ticker) return;
  state.selectedTicker = ticker;
  localStorage.setItem("northstar:selectedTicker", ticker);
  navigate("research");
}

async function renderResearch() {
  if (!state.selectedTicker || !state.markets.some((market) => market.ticker === state.selectedTicker)) {
    document.getElementById("app").innerHTML = `
      <div class="page-head"><div><h2>Build an independent view.</h2><p>Select a market to examine its rules, settlement source, price history, related outcomes, and your probability thesis.</p></div></div>
      <section class="panel"><div class="panel-header"><div><h3>Choose a market</h3><p>High-probability markets are shown first.</p></div></div>${marketTable(state.markets.slice().sort((a,b) => b.implied_probability - a.implied_probability).slice(0, 50))}</section>`;
    bindMarketRows();
    return;
  }
  const data = await api(`/api/markets/${encodeURIComponent(state.selectedTicker)}`);
  const m = data.market;
  const r = data.research;
  const sources = m.settlement_sources || [];
  state.ticketSide = "yes";
  document.getElementById("app").innerHTML = `
    <div class="page-head">
      <div><h2>Research before conviction.</h2><p>Separate the exact settlement criteria from the story, record a range, and preserve what you knew when you formed the estimate.</p></div>
      <button class="button" id="back-to-screen">← Back to screener</button>
    </div>
    <div class="research-grid">
      <div class="research-stack">
        <section class="panel">
          <div class="market-hero">
            <div class="market-hero-top">
              <div><span class="pill good">${escapeHtml(m.category)}</span><span class="pill" style="margin-left:5px">${escapeHtml(m.status)}</span><h2>${escapeHtml(m.title)}</h2><p><span class="mono">${escapeHtml(m.ticker)}</span> · closes ${formatDate(m.close_time)}</p></div>
              <div class="hero-price"><strong>${pct(m.implied_probability)}</strong><small>market implied</small></div>
            </div>
          </div>
          <div class="quote-strip">
            ${quote("YES bid", cents(m.yes_bid))}${quote("YES ask", cents(m.yes_ask))}${quote("NO ask", cents(m.no_ask))}${quote("Spread", cents(m.spread))}${quote("Volume", compact(m.volume))}
          </div>
        </section>

        <section class="panel">
          <div class="panel-header"><div><h3>Your probability range</h3><p>Use YES probability regardless of which side you might paper trade.</p></div><span class="spacer"></span>${m.edge == null ? "" : `<span class="pill ${m.edge > 0 ? "good" : "bad"}">${signedCents(m.edge)} net edge</span>`}</div>
          <div class="panel-body">
            <form id="probability-form" class="probability-editor">
              ${percentField("probability_low", "Low estimate", r.probability_low)}
              ${percentField("yes_probability", "Base estimate", r.yes_probability, true)}
              ${percentField("probability_high", "High estimate", r.probability_high)}
              <div class="field"><label>Confidence</label><select class="select" name="confidence">${["low","medium","high"].map((v) => `<option ${r.confidence === v ? "selected" : ""}>${capitalize(v)}</option>`).join("")}</select></div>
              <button class="button primary" type="submit">Save estimate</button>
            </form>
          </div>
        </section>

        <section class="panel">
          <div class="panel-header"><div><h3>Thesis ledger</h3><p>Capture the case, the strongest objection, and what would change your mind.</p></div></div>
          <div class="panel-body">
            <form id="research-form">
              <div class="form-grid-2">
                ${textField("thesis", "Thesis", r.thesis, "Why is the market wrong—or right for the wrong reason?")}
                ${textField("counter_thesis", "Counter-thesis", r.counter_thesis, "What is the strongest case against your view?")}
                ${textField("catalysts", "Catalysts", r.catalysts, "What new information can move the price?")}
                ${textField("invalidation", "Invalidation", r.invalidation, "What evidence makes you abandon the thesis?")}
              </div>
              <div class="field" style="margin-top:14px"><label>Research notes</label><textarea class="textarea" name="notes" placeholder="Sources, calculations, base rates, and timestamps…">${escapeHtml(r.notes)}</textarea></div>
              <div class="form-actions"><span class="pill">Saved locally</span><button class="button primary" type="submit">Save research</button></div>
            </form>
          </div>
        </section>

        <section class="panel">
          <div class="panel-header"><div><h3>Contract and resolution</h3><p>The wording and named source outrank the apparent real-world outcome.</p></div><span class="spacer"></span><span class="pill ${m.settlement_risk === "low" ? "good" : "warn"}">${m.settlement_risk} rules risk</span></div>
          <div class="panel-body">
            <div class="rule-block"><h4>Primary rule</h4><div>${escapeHtml(m.rules_primary || "No rule text was returned in the market feed.")}</div></div>
            ${m.rules_secondary ? `<div class="rule-block"><h4>Additional terms</h4><div>${escapeHtml(m.rules_secondary)}</div></div>` : ""}
            <div class="rule-block"><h4>Settlement sources</h4>${sources.length ? sources.map((source) => `<a class="source-link" href="${safeUrl(source.url)}" target="_blank" rel="noopener"><span>${escapeHtml(source.name || "Official source")}</span><span>↗</span></a>`).join("") : "No settlement source was included in the feed."}</div>
          </div>
        </section>

        <section class="panel">
          <div class="panel-header"><div><h3>Market trace</h3><p>Snapshots accumulate whenever the feed refreshes.</p></div><span class="spacer"></span><a class="button small" href="${safeUrl(data.research_url)}" target="_blank" rel="noopener">Research web ↗</a></div>
          <div class="panel-body">${sparkline(data.history)}</div>
        </section>

        ${data.related.length ? `<section class="panel"><div class="panel-header"><div><h3>Related outcomes</h3><p>Review the full event, not one contract in isolation.</p></div></div>${marketTable(data.related)}</section>` : ""}
      </div>
      <aside class="panel ticket">
        <div class="panel-header"><div><h3>Paper order ticket</h3><p>Simulation only · no Kalshi credentials</p></div><span class="spacer"></span><span class="pill dark">PAPER</span></div>
        <div class="panel-body">
          <div class="ticket-tabs"><button class="ticket-tab active yes" data-side="yes">YES · ${cents(m.yes_ask)}</button><button class="ticket-tab" data-side="no">NO · ${cents(m.no_ask)}</button></div>
          <form id="paper-ticket" class="ticket-grid">
            <div class="field"><label>Contracts</label><input class="input" name="contracts" type="number" min="1" value="10" required></div>
            <div class="field"><label>Limit price</label><input class="input" name="limit_price" type="number" min="0.001" max="0.999" step="0.001" value="${m.yes_ask || m.implied_probability || .5}" required></div>
            <div class="field"><label>Your YES probability</label><input class="input" name="yes_probability" type="number" min="0" max="100" step="0.1" value="${r.yes_probability == null ? "" : (r.yes_probability * 100).toFixed(1)}" placeholder="Optional"></div>
            <div class="ticket-summary" id="ticket-summary">${ticketSummary(m, "yes", 10, m.yes_ask || m.implied_probability, r.yes_probability)}</div>
            <label class="paper-confirm"><input type="checkbox" name="confirm_paper"><span>I understand this records a simulated paper order and does not send anything to Kalshi.</span></label>
            <button class="button primary" type="submit">Review paper order</button>
            <div class="safe-note">Paper-only safeguard: this application contains no endpoint or code path for live order placement.</div>
          </form>
        </div>
      </aside>
    </div>`;

  document.getElementById("back-to-screen").addEventListener("click", () => navigate("screener"));
  document.getElementById("probability-form").addEventListener("submit", (event) => saveProbability(event, m, r));
  document.getElementById("research-form").addEventListener("submit", (event) => saveResearchForm(event, m, r));
  document.getElementById("paper-ticket").addEventListener("input", () => updateTicketSummary(m));
  document.getElementById("paper-ticket").addEventListener("submit", (event) => reviewPaperOrder(event, m));
  document.querySelectorAll(".ticket-tab").forEach((tab) => tab.addEventListener("click", () => switchTicketSide(tab.dataset.side, m)));
  bindMarketRows();
}

async function saveProbability(event, market, current) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const payload = researchPayload(current);
  ["yes_probability", "probability_low", "probability_high"].forEach((name) => {
    const raw = form.get(name);
    payload[name] = raw === "" ? null : Number(raw) / 100;
  });
  payload.confidence = String(form.get("confidence")).toLowerCase();
  try {
    await api(`/api/research/${encodeURIComponent(market.ticker)}`, { method: "PUT", body: JSON.stringify(payload) });
    const local = state.markets.find((item) => item.ticker === market.ticker);
    if (local) {
      local.user_probability = payload.yes_probability;
      local.edge = payload.yes_probability != null && local.yes_ask != null ? payload.yes_probability - local.yes_ask : null;
    }
    toast("Estimate saved", "Your probability range is now included in screening and edge calculations.");
    await renderResearch();
  } catch (error) { toast("Could not save estimate", error.message, true); }
}

async function saveResearchForm(event, market, current) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const payload = researchPayload(current);
  ["thesis", "counter_thesis", "catalysts", "invalidation", "notes"].forEach((name) => payload[name] = form.get(name) || "");
  try {
    await api(`/api/research/${encodeURIComponent(market.ticker)}`, { method: "PUT", body: JSON.stringify(payload) });
    toast("Research saved", "Your thesis ledger was updated locally.");
  } catch (error) { toast("Could not save research", error.message, true); }
}

function researchPayload(current) {
  return {
    yes_probability: current.yes_probability,
    probability_low: current.probability_low,
    probability_high: current.probability_high,
    confidence: current.confidence || "medium",
    thesis: current.thesis || "",
    counter_thesis: current.counter_thesis || "",
    catalysts: current.catalysts || "",
    invalidation: current.invalidation || "",
    notes: current.notes || "",
  };
}

function switchTicketSide(side, market) {
  state.ticketSide = side;
  document.querySelectorAll(".ticket-tab").forEach((tab) => {
    tab.className = `ticket-tab ${tab.dataset.side === side ? `active ${side}` : ""}`;
  });
  const form = document.getElementById("paper-ticket");
  form.elements.limit_price.value = market[`${side}_ask`] || (side === "yes" ? market.implied_probability : 1 - market.implied_probability);
  updateTicketSummary(market);
}

function updateTicketSummary(market) {
  const form = document.getElementById("paper-ticket");
  const contracts = Number(form.elements.contracts.value || 0);
  const price = Number(form.elements.limit_price.value || 0);
  const yesProbability = form.elements.yes_probability.value === "" ? null : Number(form.elements.yes_probability.value) / 100;
  document.getElementById("ticket-summary").innerHTML = ticketSummary(market, state.ticketSide, contracts, price, yesProbability);
}

function ticketSummary(_, side, contracts, price, yesProbability) {
  const selectedProbability = yesProbability == null ? null : (side === "yes" ? yesProbability : 1 - yesProbability);
  const edge = selectedProbability == null ? null : selectedProbability - price;
  return `${summaryRow("Estimated cost", dollars(contracts * price))}${summaryRow("Max payout", dollars(contracts))}${summaryRow("Gross upside", dollars(contracts * (1 - price)))}${summaryRow("Raw estimate edge", edge == null ? "Not set" : signedCents(edge), edge > 0 ? "positive" : "negative")}`;
}

async function reviewPaperOrder(event, market) {
  event.preventDefault();
  const form = event.currentTarget;
  if (!form.elements.confirm_paper.checked) {
    toast("Paper confirmation required", "Check the confirmation before reviewing the simulated order.", true);
    return;
  }
  const payload = {
    ticker: market.ticker,
    side: state.ticketSide,
    contracts: Number(form.elements.contracts.value),
    limit_price: Number(form.elements.limit_price.value),
    yes_probability: form.elements.yes_probability.value === "" ? null : Number(form.elements.yes_probability.value) / 100,
    confirm_paper: false,
  };
  try {
    const check = await api("/api/paper/preflight", { method: "POST", body: JSON.stringify(payload) });
    showModal(`
      <div class="modal-head"><h3 id="modal-title">Confirm paper order</h3><button class="modal-close" data-close>×</button></div>
      <div class="modal-body">
        <div class="preflight-total"><small>Maximum simulated loss</small><strong>${dollars(check.max_loss)}</strong></div>
        ${summaryRow("Outcome", payload.side.toUpperCase())}${summaryRow("Contracts", payload.contracts)}${summaryRow("Limit", cents(payload.limit_price))}${summaryRow("Market ask", cents(check.market_ask))}${summaryRow("Expected status", check.will_fill ? "Filled" : "Working")}${summaryRow("Net edge", check.edge == null ? "Not estimated" : signedCents(check.edge), check.edge > 0 ? "positive" : "negative")}
        ${check.warnings.length ? `<ul class="warning-list">${check.warnings.map((warning) => `<li>${escapeHtml(warning)}</li>`).join("")}</ul>` : ""}
        <div class="form-actions"><button class="button" data-close>Cancel</button><button class="button primary" id="confirm-paper" ${check.blocked ? "disabled" : ""}>Record paper order</button></div>
      </div>`);
    if (!check.blocked) document.getElementById("confirm-paper").addEventListener("click", async () => {
      try {
        await api("/api/paper/orders", { method: "POST", body: JSON.stringify({ ...payload, confirm_paper: true }) });
        closeModal();
        toast("Paper order recorded", check.will_fill ? "The simulated order filled at the current ask." : "The limit is working and will be checked on refresh.");
      } catch (error) { toast("Order was not recorded", error.message, true); }
    });
  } catch (error) { toast("Preflight failed", error.message, true); }
}

async function renderRelative() {
  const data = await api("/api/relative-value");
  const bundles = data.signals.filter((signal) => signal.type === "bundle").length;
  const wide = data.signals.filter((signal) => signal.type === "wide_spread").length;
  const strongest = data.signals[0]?.strength || 0;
  document.getElementById("app").innerHTML = `
    <div class="page-head"><div><h2>Look sideways, not just up.</h2><p>Compare connected outcomes for bundle inconsistencies, incomplete distributions, and patient-entry opportunities. Signals are leads for research, not guaranteed arbitrage.</p></div></div>
    <section class="metric-grid">
      ${metric("Signals", data.signals.length, "Current review queue")}${metric("Outcome bundles", bundles, "Related market groups")}${metric("Wide spreads", wide, "6¢ or wider")}${metric("Largest gap", cents(strongest), "Before fees and execution")}
    </section>
    <div class="signal-list">
      ${data.signals.length ? data.signals.map(signalCard).join("") : `<section class="panel">${emptyState("⇄", "No relative-value signals", "The current market set has no bundle or spread discrepancies above the review thresholds.")}</section>`}
    </div>`;
  bindMarketRows();
}

function signalCard(signal) {
  return `<article class="signal-card">
    <div class="signal-head"><span class="pill ${signal.type === "bundle" ? "good" : "warn"}">${signal.type === "bundle" ? "BUNDLE" : "SPREAD"}</span><div><h3>${escapeHtml(signal.title)}</h3><p>${escapeHtml(signal.description)} · <span class="mono">${escapeHtml(signal.event_ticker)}</span></p></div><div class="signal-score"><strong>${cents(signal.gap)}</strong><small>review gap</small></div></div>
    <div class="signal-markets">${signal.markets.slice(0, 8).map((market) => `<div class="signal-market" data-ticker="${escapeAttr(market.ticker)}"><span>${escapeHtml(market.title)}</span><strong>${cents(market.yes_bid)} / ${cents(market.yes_ask)}</strong></div>`).join("")}</div>
  </article>`;
}

async function renderPortfolio() {
  const data = await api("/api/portfolio");
  const s = data.summary;
  document.getElementById("app").innerHTML = `
    <div class="page-head"><div><h2>Risk lives in the portfolio.</h2><p>Track simulated fills, mark open positions conservatively at the bid, and surface concentration by event, category, and settlement source.</p></div><button class="button primary" id="find-opportunity">Find an opportunity →</button></div>
    <section class="metric-grid">
      ${metric("Paper equity", dollars(s.equity), `${signedPct(s.total_return)} total return`)}
      ${metric("Available cash", dollars(s.cash), `From ${dollars(s.starting_bankroll)} starting`)}
      ${metric("Unrealized P&L", signedDollars(s.unrealized_pnl), `${dollars(s.open_value)} marked value`, "", s.unrealized_pnl >= 0 ? "positive" : "negative")}
      ${metric("Realized P&L", signedDollars(s.realized_pnl), "Settled paper positions", "", s.realized_pnl >= 0 ? "positive" : "negative")}
    </section>
    <div class="dashboard-grid">
      <div>
        <section class="panel"><div class="panel-header"><div><h3>Open positions</h3><p>Marked at the executable bid when available.</p></div><span class="spacer"></span><span class="pill dark">${data.positions.length} OPEN</span></div>${positionsTable(data.positions)}</section>
        <section class="panel"><div class="panel-header"><div><h3>Paper order ledger</h3><p>Working, filled, cancelled, and manually resolved simulations.</p></div></div>${ordersTable(data.orders)}</section>
      </div>
      <div>
        <section class="panel"><div class="panel-header"><div><h3>Risk snapshot</h3><p>Open cost at risk.</p></div></div><div class="panel-body">
          ${summaryRow("Worst-case open loss", dollars(data.risk.worst_case_loss))}${summaryRow("Largest event", dollars(data.risk.largest_event_exposure))}${summaryRow("Open positions", data.positions.length)}
        </div></section>
        <section class="panel"><div class="panel-header"><div><h3>Category concentration</h3><p>Share of open cost basis.</p></div></div><div class="panel-body">${riskBars(data.risk.by_category)}</div></section>
        <section class="panel"><div class="panel-header"><div><h3>Resolution-source exposure</h3><p>Shared-source risk can connect unrelated markets.</p></div></div><div class="panel-body">${riskBars(data.risk.by_source)}</div></section>
      </div>
    </div>`;
  document.getElementById("find-opportunity").addEventListener("click", () => navigate("screener"));
  bindOrderActions();
  bindMarketRows();
  bindRouteButtons();
}

function positionsTable(positions) {
  if (!positions.length) return emptyState("◫", "No open paper positions", "Research a market and use its paper ticket to simulate a position.", "Open screener", "screener");
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Position</th><th>Side</th><th>Contracts</th><th>Average</th><th>Mark</th><th>Cost</th><th>Value</th><th>Unrealized</th><th></th></tr></thead><tbody>
    ${positions.map((position) => `<tr data-ticker="${escapeAttr(position.ticker)}"><td><span class="market-title">${escapeHtml(position.title)}</span><span class="market-meta mono">${escapeHtml(position.ticker)}</span></td><td><span class="pill ${position.side === "yes" ? "good" : "bad"}">${position.side}</span></td><td class="mono">${position.contracts}</td><td class="mono">${cents(position.fill_price)}</td><td class="mono">${cents(position.mark_price)}</td><td>${dollars(position.cost_basis)}</td><td>${dollars(position.market_value)}</td><td class="${position.unrealized_pnl >= 0 ? "positive" : "negative"}">${signedDollars(position.unrealized_pnl)}</td><td><button class="button small resolve-order" data-order-id="${position.id}">Resolve</button></td></tr>`).join("")}
    </tbody></table></div>`;
}

function ordersTable(orders) {
  if (!orders.length) return `<div class="panel-body"><p style="color:var(--muted);margin:0">No paper orders have been recorded.</p></div>`;
  return `<div class="table-wrap"><table class="data-table"><thead><tr><th>Market</th><th>Side</th><th>Contracts</th><th>Limit</th><th>Fill</th><th>Status</th><th>Created</th><th></th></tr></thead><tbody>
    ${orders.map((order) => `<tr data-ticker="${escapeAttr(order.ticker)}"><td><span class="market-title">${escapeHtml(order.title)}</span><span class="market-meta mono">#${order.id}</span></td><td><span class="pill ${order.side === "yes" ? "good" : "bad"}">${order.side}</span></td><td>${order.contracts}</td><td>${cents(order.limit_price)}</td><td>${cents(order.fill_price)}</td><td><span class="pill ${order.status === "filled" || order.status === "settled" ? "good" : order.status === "cancelled" ? "bad" : "warn"}">${order.status}</span></td><td>${formatDate(order.created_at, true)}</td><td><div class="order-actions">${order.status === "working" ? `<button class="button small cancel-order" data-order-id="${order.id}">Cancel</button>` : ""}</div></td></tr>`).join("")}
    </tbody></table></div>`;
}

function bindOrderActions() {
  document.querySelectorAll(".cancel-order").forEach((button) => button.addEventListener("click", async (event) => {
    event.stopPropagation();
    try {
      await api(`/api/paper/orders/${button.dataset.orderId}/cancel`, { method: "POST" });
      toast("Paper order cancelled", "The working simulation was removed from the book.");
      await renderPortfolio();
    } catch (error) { toast("Could not cancel", error.message, true); }
  }));
  document.querySelectorAll(".resolve-order").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    const id = button.dataset.orderId;
    showModal(`<div class="modal-head"><h3 id="modal-title">Resolve paper position</h3><button class="modal-close" data-close>×</button></div><div class="modal-body"><p style="color:var(--muted);line-height:1.55">Use the contract’s official result. This closes only the simulated position and adds the forecast to calibration.</p><div class="form-actions"><button class="button danger resolve-choice" data-outcome="no">Resolved NO</button><button class="button primary resolve-choice" data-outcome="yes">Resolved YES</button></div></div>`);
    document.querySelectorAll(".resolve-choice").forEach((choice) => choice.addEventListener("click", async () => {
      try {
        await api(`/api/paper/orders/${id}/resolve`, { method: "POST", body: JSON.stringify({ outcome: choice.dataset.outcome }) });
        closeModal(); toast("Position resolved", `The paper market was recorded as ${choice.dataset.outcome.toUpperCase()}.`); await renderPortfolio();
      } catch (error) { toast("Could not resolve", error.message, true); }
    }));
  }));
}

async function renderAlerts() {
  const data = await api("/api/alerts");
  document.getElementById("app").innerHTML = `
    <div class="page-head"><div><h2>Let the market come to you.</h2><p>Alerts are evaluated against the latest public snapshot whenever the application refreshes. They never trigger live orders.</p></div></div>
    <div class="alert-layout">
      <section class="panel"><div class="panel-header"><div><h3>Create an alert</h3><p>Choose a market and measurable condition.</p></div></div><div class="panel-body">
        <form id="alert-form" class="alert-form">
          <div class="field"><label>Market</label><select class="select" name="ticker" required><option value="">Select a market…</option>${state.markets.slice(0, 300).map((market) => `<option value="${escapeAttr(market.ticker)}">${escapeHtml(market.title)} · ${pct(market.implied_probability)}</option>`).join("")}</select></div>
          <div class="field"><label>Condition</label><select class="select" name="condition"><option value="price_above">Implied price rises above</option><option value="price_below">Implied price falls below</option><option value="spread_below">Spread narrows below</option><option value="volume_above">Total volume rises above</option><option value="edge_above">Your net edge rises above</option></select></div>
          <div class="field"><label>Threshold <span id="threshold-help">decimal probability, e.g. 0.90</span></label><input class="input" name="value" type="number" min="0" step="0.001" value="0.90" required></div>
          <button class="button primary" type="submit">Create alert</button>
        </form>
      </div></section>
      <section class="panel"><div class="panel-header"><div><h3>Watch queue</h3><p>${data.alerts.filter((a) => a.triggered).length} triggered · ${data.alerts.filter((a) => a.active).length} active</p></div><span class="spacer"></span><span class="pill dark">REFRESH-BASED</span></div>
        ${data.alerts.length ? `<div>${data.alerts.map(alertCard).join("")}</div>` : emptyState("◌", "No alerts yet", "Create a price, spread, volume, or research-edge alert.")}
      </section>
    </div>`;
  const form = document.getElementById("alert-form");
  form.elements.condition.addEventListener("change", () => {
    const volume = form.elements.condition.value === "volume_above";
    document.getElementById("threshold-help").textContent = volume ? "contract count" : "decimal probability, e.g. 0.90";
    form.elements.value.value = volume ? "10000" : ".90";
  });
  form.addEventListener("submit", createAlertFromForm);
  document.querySelectorAll(".toggle-alert").forEach((button) => button.addEventListener("click", async () => {
    await api(`/api/alerts/${button.dataset.alertId}/toggle`, { method: "POST" }); await updateAlertCount(); await renderAlerts();
  }));
  document.querySelectorAll(".delete-alert").forEach((button) => button.addEventListener("click", async () => {
    await api(`/api/alerts/${button.dataset.alertId}`, { method: "DELETE" }); await updateAlertCount(); await renderAlerts();
  }));
}

function alertCard(alert) {
  return `<div class="alert-card ${alert.triggered ? "triggered" : ""}"><span class="alert-indicator"></span><div class="alert-info"><strong>${escapeHtml(alert.title)}</strong><small>${conditionLabel(alert.condition)} ${alert.condition === "volume_above" ? compact(alert.value) : pct(alert.value)} · current ${alert.current == null ? "unavailable" : alert.condition === "volume_above" ? compact(alert.current) : pct(alert.current)}</small></div><span class="pill ${alert.triggered ? "good" : alert.active ? "" : "bad"}">${alert.triggered ? "triggered" : alert.active ? "watching" : "paused"}</span><button class="button small toggle-alert" data-alert-id="${alert.id}">${alert.active ? "Pause" : "Resume"}</button><button class="button small ghost delete-alert" data-alert-id="${alert.id}">×</button></div>`;
}

async function createAlertFromForm(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const ticker = form.elements.ticker.value;
  const market = state.markets.find((item) => item.ticker === ticker);
  if (!market) return;
  try {
    await api("/api/alerts", { method: "POST", body: JSON.stringify({ ticker, title: market.title, condition: form.elements.condition.value, value: Number(form.elements.value.value) }) });
    toast("Alert created", "It will be evaluated on every market refresh."); await updateAlertCount(); await renderAlerts();
  } catch (error) { toast("Could not create alert", error.message, true); }
}

async function renderCalibration() {
  const data = await api("/api/calibration");
  document.getElementById("app").innerHTML = `
    <div class="page-head"><div><h2>Measure judgment, not win rate.</h2><p>Resolved forecasts are grouped by the YES probability you recorded at entry. A lower Brier score is better; perfect calibration aligns forecast probability with observed frequency.</p></div></div>
    <section class="metric-grid">
      ${metric("Brier score", data.brier_score == null ? "—" : data.brier_score.toFixed(3), data.count ? "Lower is better" : "Resolve forecasts to begin")}
      ${metric("Scored forecasts", data.count, "With entry probabilities")}
      ${metric("Probability buckets", data.buckets.length, "Observed calibration groups")}
      ${metric("Paper discipline", "100%", "No live orders, by design")}
    </section>
    <div class="dashboard-grid">
      <section class="panel"><div class="panel-header"><div><h3>Calibration curve</h3><p>Forecast midpoint compared with observed YES frequency.</p></div><span class="spacer"></span><div class="legend"><span>Forecast</span><span>Actual</span></div></div><div class="panel-body">
        ${data.buckets.length ? `<div class="calibration-wrap">${data.buckets.map((bucket) => `<div class="cal-column"><div class="cal-bars"><i style="height:${bucket.forecast * 100}%"></i><i class="actual" style="height:${bucket.actual * 100}%"></i></div><span>${bucket.label}<br>n=${bucket.count}</span></div>`).join("")}</div>` : emptyState("⌗", "No scored forecasts yet", "Place a paper order with your probability estimate, then resolve it from the portfolio when the official result is known.", "Open portfolio", "portfolio")}
      </div></section>
      <section class="panel"><div class="panel-header"><div><h3>How to use this</h3><p>A feedback loop for probabilistic judgment.</p></div></div><div class="panel-body"><div class="safety-list">
        ${safetyItem("1", "Estimate before looking for confirmation", "Record a range and counter-thesis while uncertainty is still visible.")}
        ${safetyItem("2", "Preserve the entry forecast", "Paper orders store the YES probability known at simulated execution.")}
        ${safetyItem("3", "Resolve using the official result", "Close the paper position only after the contract outcome is determined.")}
        ${safetyItem("4", "Review by category", "Enough observations will reveal where your estimates are overconfident.")}
      </div></div></section>
    </div>
    ${data.trades.length ? `<section class="panel"><div class="panel-header"><div><h3>Scored ledger</h3><p>Forecasts and squared probability error.</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>Market</th><th>Forecast YES</th><th>Outcome</th><th>Brier</th><th>Resolved</th></tr></thead><tbody>${data.trades.map((trade) => `<tr><td><span class="market-title">${escapeHtml(trade.title)}</span></td><td>${pct(trade.yes_probability)}</td><td><span class="pill ${trade.outcome === "yes" ? "good" : "bad"}">${trade.outcome}</span></td><td>${trade.brier.toFixed(3)}</td><td>${formatDate(trade.settled_at, true)}</td></tr>`).join("")}</tbody></table></div></section>` : ""}`;
  bindRouteButtons();
}

async function renderSettings() {
  const config = await api("/api/settings");
  document.getElementById("app").innerHTML = `
    <div class="page-head"><div><h2>Hard boundaries, by design.</h2><p>Configure simulation assumptions and paper-risk limits. There are no live API-key fields because this terminal never submits real orders.</p></div></div>
    <div class="settings-grid">
      <section class="panel"><div class="panel-header"><div><h3>Portfolio and simulation</h3><p>Used for paper P&L, net-edge estimates, and preflight checks.</p></div></div><div class="panel-body">
        <form id="settings-form" class="settings-form">
          ${numberField("starting_bankroll", "Starting paper bankroll", config.starting_bankroll, 1, "USD")}
          ${numberField("estimated_fee_per_contract", "Estimated fee / contract", config.estimated_fee_per_contract, .001, "USD")}
          ${numberField("max_order_cost", "Maximum paper-order cost", config.max_order_cost, 1, "USD")}
          ${numberField("max_contracts_per_order", "Maximum contracts / order", config.max_contracts_per_order, 1, "CONTRACTS")}
          <div class="toggle-row"><div><strong>Allow new paper orders</strong><div style="color:var(--muted);font-size:10px;margin-top:3px">Pause the simulator without affecting research or existing positions.</div></div><label class="switch"><input type="checkbox" name="paper_orders_enabled" ${config.paper_orders_enabled ? "checked" : ""}><span></span></label></div>
          <div class="form-actions" style="grid-column:1/-1"><button class="button primary" type="submit">Save safeguards</button></div>
        </form>
      </div></section>
      <section class="panel"><div class="panel-header"><div><h3>Permanent protections</h3><p>Application-level constraints.</p></div></div><div class="panel-body"><div class="safety-list">
        ${safetyItem("✓", "Paper-only order service", "Every order is stored locally in SQLite. There is no live order endpoint.")}
        ${safetyItem("✓", "No trading credentials", "Public market data needs no private key; the interface never asks for one.")}
        ${safetyItem("✓", "Explicit preflight", "Every simulation previews maximum loss, payout, fill status, edge, and warnings.")}
        ${safetyItem("✓", "Conservative marks", "Portfolio value uses the executable bid when one is available.")}
        ${safetyItem("✓", "Duplicate-position warning", "Preflight warns when the same market and side already has exposure.")}
      </div></div></section>
    </div>`;
  document.getElementById("settings-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const payload = {
      starting_bankroll: Number(form.elements.starting_bankroll.value),
      estimated_fee_per_contract: Number(form.elements.estimated_fee_per_contract.value),
      max_order_cost: Number(form.elements.max_order_cost.value),
      max_contracts_per_order: Number(form.elements.max_contracts_per_order.value),
      paper_orders_enabled: form.elements.paper_orders_enabled.checked,
    };
    try { await api("/api/settings", { method: "PUT", body: JSON.stringify(payload) }); toast("Safeguards saved", "New paper orders will use these limits and assumptions."); }
    catch (error) { toast("Could not save safeguards", error.message, true); }
  });
}

function metric(label, value, foot, icon = "", valueClass = "") {
  return `<article class="metric"><span class="metric-label">${escapeHtml(String(label))}<i>${escapeHtml(icon)}</i></span><strong class="metric-value ${valueClass}">${escapeHtml(String(value))}</strong><span class="metric-foot">${escapeHtml(String(foot))}</span></article>`;
}

function quote(label, value) { return `<div class="quote-item"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`; }
function summaryRow(label, value, className = "") { return `<div class="summary-row"><span>${escapeHtml(String(label))}</span><strong class="${className}">${escapeHtml(String(value))}</strong></div>`; }
function option(value, label, selected) { return `<option value="${value}" ${Number(value) === Number(selected) ? "selected" : ""}>${label}</option>`; }

function percentField(name, label, value, required = false) {
  return `<div class="field"><label>${escapeHtml(label)}</label><input class="input" type="number" name="${name}" min="0" max="100" step="0.1" value="${value == null ? "" : (value * 100).toFixed(1)}" placeholder="%" ${required ? "required" : ""}></div>`;
}

function textField(name, label, value, placeholder) {
  return `<div class="field"><label>${escapeHtml(label)}</label><textarea class="textarea" name="${name}" placeholder="${escapeAttr(placeholder)}">${escapeHtml(value || "")}</textarea></div>`;
}

function numberField(name, label, value, step, suffix) {
  return `<div class="field"><label>${escapeHtml(label)} · ${escapeHtml(suffix)}</label><input class="input" type="number" name="${name}" min="0" step="${step}" value="${value}" required></div>`;
}

function safetyItem(symbol, title, copy) {
  return `<div class="safety-item"><span class="safety-check">${escapeHtml(symbol)}</span><div><strong>${escapeHtml(title)}</strong><p>${escapeHtml(copy)}</p></div></div>`;
}

function riskBars(rows) {
  if (!rows.length) return `<p style="color:var(--muted);margin:0">No open exposure.</p>`;
  return `<div class="risk-list">${rows.slice(0, 7).map((row) => `<div><div class="risk-row-head"><span>${escapeHtml(row.name)}</span><strong>${dollars(row.exposure)} · ${pct(row.share)}</strong></div><div class="risk-track"><span style="width:${row.share * 100}%"></span></div></div>`).join("")}</div>`;
}

function sparkline(history) {
  const points = history.map((item) => item.last_price ?? ((item.yes_bid ?? 0) + (item.yes_ask ?? 0)) / 2).filter((value) => value != null);
  if (points.length < 2) return `<div class="empty-state" style="min-height:130px"><p>Refresh the feed again later to build a local price trace.</p></div>`;
  const width = 800, height = 100, pad = 7;
  const min = Math.min(...points), max = Math.max(...points), range = max - min || .01;
  const coords = points.map((value, index) => [pad + index * (width - 2 * pad) / (points.length - 1), height - pad - (value - min) / range * (height - 2 * pad)]);
  const line = coords.map((point, index) => `${index ? "L" : "M"}${point[0].toFixed(1)},${point[1].toFixed(1)}`).join(" ");
  const area = `${line} L${coords.at(-1)[0]},${height} L${coords[0][0]},${height} Z`;
  return `<svg class="sparkline" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" aria-label="Price history"><path class="area" d="${area}"></path><path class="line" d="${line}"></path></svg><div class="summary-row"><span>${history.length} local snapshots</span><strong>${pct(points.at(-1))} latest</strong></div>`;
}

function emptyState(icon, title, copy, buttonLabel = "", route = "") {
  return `<div class="empty-state"><span class="empty-icon">${escapeHtml(icon)}</span><h3>${escapeHtml(title)}</h3><p>${escapeHtml(copy)}</p>${buttonLabel ? `<button class="button primary route-button" data-target-route="${route}">${escapeHtml(buttonLabel)}</button>` : ""}</div>`;
}

function bindRouteButtons() {
  document.querySelectorAll(".route-button").forEach((button) => button.addEventListener("click", () => navigate(button.dataset.targetRoute)));
}

function conditionLabel(value) {
  return ({ price_above: "price above", price_below: "price below", spread_below: "spread below", volume_above: "volume above", edge_above: "edge above" })[value] || value;
}

function categoryColor(category) {
  let total = 0;
  for (const char of category || "") total += char.charCodeAt(0);
  return categoryColors[total % categoryColors.length];
}

function cents(value) { return value == null || Number.isNaN(Number(value)) ? "—" : `${(Number(value) * 100).toFixed(Number(value) < .01 ? 1 : 0)}¢`; }
function signedCents(value) { return value == null ? "—" : `${value >= 0 ? "+" : "−"}${cents(Math.abs(value))}`; }
function pct(value) { return value == null || Number.isNaN(Number(value)) ? "—" : `${(Number(value) * 100).toFixed(Number(value) < .1 ? 1 : 0)}%`; }
function signedPct(value) { return value == null ? "—" : `${value >= 0 ? "+" : "−"}${pct(Math.abs(value))}`; }
function dollars(value) { return value == null || Number.isNaN(Number(value)) ? "—" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value); }
function signedDollars(value) { return value == null ? "—" : `${value >= 0 ? "+" : "−"}${dollars(Math.abs(value))}`; }
function compact(value) { return value == null ? "—" : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value); }
function capitalize(value) { return value ? value[0].toUpperCase() + value.slice(1) : ""; }

function formatDate(value, compactMode = false) {
  if (!value) return "—";
  const date = new Date(value.endsWith?.("Z") || value.includes?.("+") ? value : `${value}Z`);
  if (Number.isNaN(date.valueOf())) return "—";
  return new Intl.DateTimeFormat("en-US", compactMode ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }).format(date);
}

function formatDuration(days) {
  if (days < 1) return `${Math.max(1, Math.round(days * 24))}h`;
  if (days < 60) return `${Math.round(days)}d`;
  return `${Math.round(days / 30)}mo`;
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return ["http:", "https:"].includes(url.protocol) ? escapeAttr(url.href) : "#";
  } catch (_) { return "#"; }
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char]);
}
function escapeAttr(value) { return escapeHtml(value).replace(/'/g, "&#39;"); }

function toast(title, message, error = false) {
  const stack = document.getElementById("toast-stack");
  const item = document.createElement("div");
  item.className = `toast ${error ? "error" : ""}`;
  item.innerHTML = `<strong>${escapeHtml(title)}</strong><span>${escapeHtml(message)}</span>`;
  stack.appendChild(item);
  setTimeout(() => item.remove(), 4300);
}

function showModal(content) {
  const backdrop = document.getElementById("modal-backdrop");
  document.getElementById("modal").innerHTML = content;
  backdrop.classList.remove("hidden");
  document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", closeModal));
}
function closeModal() { document.getElementById("modal-backdrop").classList.add("hidden"); }

function errorState(error) {
  return `<section class="panel">${emptyState("!", "The desk hit a snag", error.message || "Unknown error")}</section>`;
}
function renderFatal(error) { document.getElementById("app").innerHTML = errorState(error); }
