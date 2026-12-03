// StockPilot dashboard. No build step, no external scripts: reads the
// state.json snapshot written by `npm run agent:once` in the same folder.
// Serve with any static server, e.g. `python3 -m http.server` in dashboard/.

const EXPLORER = "https://sepolia.basescan.org";

function usd(x) {
  return "$" + Number(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function pct(x) {
  return (x * 100).toFixed(2) + "%";
}
function el(id) { return document.getElementById(id); }
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

async function main() {
  let state;
  try {
    const res = await fetch("state.json", { cache: "no-store" });
    if (!res.ok) throw new Error("HTTP " + res.status);
    state = await res.json();
  } catch (err) {
    el("updated").textContent = "Could not load state.json — run `npm run agent:once` in agent/ first. (" + err.message + ")";
    return;
  }

  el("updated").textContent = "Last updated: " + state.updatedAt + " (UTC)";

  // Agent identity (Day 4: planned ENS name — never claimed as registered).
  if (state.agentIdentity) {
    const id = state.agentIdentity;
    el("ens-name").textContent = id.ensName;
    el("ens-status").textContent = "Status: " + id.ensStatus + " (not registered yet — see ENS-IDENTITY.md)";
    el("wallet").textContent = id.wallet;
    el("agent-id").textContent = "Agent ID: " + id.agentId + " · Journal: " + id.journalContract;
    el("strategy-hash").textContent = id.strategyHash.slice(0, 18) + "…" + id.strategyHash.slice(-6);
  }
  el("liq-cap").textContent = state.liquidityCapUsd != null
    ? usd(state.liquidityCapUsd)
    : (state.marketSnapshot && state.marketSnapshot.poolAvailable
      ? "n/a — no trade hit the cap this cycle"
      : "n/a (pool unavailable)");

  // Latest market snapshot (Day 2/5): pool, price impact, NAV quotes.
  const snapEl = el("snapshot");
  const ms = state.marketSnapshot;
  const impactBody = document.querySelector("#impact tbody");
  const navBody = document.querySelector("#navs tbody");
  if (!ms) {
    snapEl.innerHTML = '<p class="muted">No market snapshot yet — run `npm run cycle` in agent/ first.</p>';
    impactBody.innerHTML = '<tr><td colspan="5">No snapshot yet.</td></tr>';
    navBody.innerHTML = '<tr><td colspan="4">No snapshot yet.</td></tr>';
  } else {
    if (ms.pool) {
      const p = ms.pool;
      snapEl.innerHTML =
        "<p><strong>Uniswap v3 WETH/USDC pool</strong> " +
        '<a href="' + EXPLORER + "/address/" + p.address + '" target="_blank" rel="noopener">' + esc(p.address) + "</a>" +
        " · fee " + (p.fee / 10000).toFixed(2) + "% · tick " + p.tick +
        " · <strong>" + usd(p.priceUsdcPerWeth) + " USDC/WETH</strong>" +
        " · block " + esc(p.blockNumber) + " · via " + esc(p.rpcUsed) +
        (p.fallbackUsed ? " · fallback address used" : "") +
        "<br><span class=\"muted\">Snapshot: " + esc(ms.generatedAt) + " · Base block: " + esc(ms.baseBlockNumber || "n/a") + "</span></p>" +
        (ms.warnings.length ? "<ul>" + ms.warnings.map((w) => "<li>" + esc(w) + "</li>").join("") + "</ul>" : "");
    } else {
      snapEl.innerHTML = '<p><strong>Pool unavailable</strong> — every Base Sepolia RPC failed; the cycle used the v1 fixed-size rule with a warning.</p>' +
        (ms.warnings.length ? "<ul>" + ms.warnings.map((w) => "<li>" + esc(w) + "</li>").join("") + "</ul>" : "");
    }
    impactBody.innerHTML = ms.priceImpact.length === 0
      ? '<tr><td colspan="5">No impact estimates (pool unavailable).</td></tr>'
      : ms.priceImpact.map((e) =>
          "<tr><td>" + usd(e.notionalUsd) + "</td><td>" + usd(e.spotPriceUsdcPerWeth) + "</td><td>" + usd(e.executionPriceUsdcPerWeth) + "</td><td>" + e.amountOutWeth.toFixed(6) + "</td><td>" + e.impactPct.toFixed(3) + "%</td></tr>",
        ).join("");
    navBody.innerHTML = ms.stocks.map((s) =>
      "<tr><td><strong>" + esc(s.symbol) + "</strong></td><td>" + (s.priceUsd === null ? "n/a" : usd(s.priceUsd)) + "</td><td>" + esc(s.source) + "</td><td>" + esc(s.updatedAt || "n/a") + "</td></tr>",
    ).join("");
  }

  // Portfolio value + PnL from the latest decision (or start capital).
  const last = state.lastDecision;
  const value = last ? last.portfolioValueUsd : state.startCapitalUsd;
  const pnl = value - state.startCapitalUsd;
  el("value").textContent = usd(value);
  el("cash").textContent = usd(state.cashUsd);
  const pnlEl = el("pnl");
  pnlEl.textContent = (pnl >= 0 ? "+" : "") + usd(pnl) + " (" + pct(pnl / state.startCapitalUsd) + ")";
  pnlEl.classList.toggle("neg", pnl < 0);
  el("cycles").textContent = String(state.cyclesRun);

  // Positions.
  const quotes = {};
  for (const q of state.quotes || []) quotes[q.symbol] = q.price;
  const posBody = document.querySelector("#positions tbody");
  const symbols = Object.keys(state.positions || {});
  if (symbols.length === 0) {
    posBody.innerHTML = '<tr><td colspan="7">No positions yet — run the first cycle.</td></tr>';
  } else {
    posBody.innerHTML = symbols.map((sym) => {
      const pos = state.positions[sym];
      const price = quotes[sym] || 0;
      const v = pos.tokens * price;
      const upnl = v - pos.tokens * pos.avgPrice;
      return "<tr><td><strong>" + esc(sym) + "</strong></td><td>" + pos.tokens.toFixed(6) + "</td><td>" + usd(price) + "</td><td>" + usd(v) + "</td><td>" + pct(value > 0 ? v / value : 0) + "</td><td>" + usd(pos.avgPrice) + "</td><td class=\"" + (upnl < 0 ? "neg" : "pos") + "\">" + (upnl >= 0 ? "+" : "") + usd(upnl) + "</td></tr>";
    }).join("");
  }

  // Latest decision + reasoning.
  const dEl = el("decision");
  if (!last) {
    dEl.innerHTML = '<p class="muted">No decisions yet.</p>';
  } else {
    let html = "<p><strong>Cycle " + last.cycle + "</strong> — " + esc(last.at) + " · portfolio " + usd(last.portfolioValueUsd) + " · " + last.trades.length + " trade(s)</p>";
    html += "<table><thead><tr><th>Symbol</th><th>Price</th><th>Source</th><th>Momentum</th><th>Score</th><th>Target</th><th>Reason</th></tr></thead><tbody>";
    for (const s of last.signals) {
      const t = last.targets.find((x) => x.symbol === s.symbol);
      html += "<tr><td><strong>" + esc(s.symbol) + "</strong></td><td>" + usd(s.price) + "</td><td>" + esc(s.source) + "</td><td>" + (s.momentum === null ? "n/a" : pct(s.momentum)) + "</td><td>" + s.score.toFixed(3) + "</td><td>" + (t ? pct(t.targetWeight) : "—") + "</td><td>" + esc(s.reason) + "</td></tr>";
    }
    html += "</tbody></table>";
    if (last.notes && last.notes.length) {
      html += "<ul>" + last.notes.map((n) => "<li>" + esc(n) + "</li>").join("") + "</ul>";
    }
    dEl.innerHTML = html;
  }

  // Trade history.
  const trBody = document.querySelector("#trades tbody");
  const trades = state.recentTrades || [];
  if (trades.length === 0) {
    trBody.innerHTML = '<tr><td colspan="8">No trades yet.</td></tr>';
  } else {
    trBody.innerHTML = trades.map((t, i) => {
      const journal = t.journalTx
        ? '<a href="' + EXPLORER + "/tx/" + t.journalTx + '" target="_blank" rel="noopener">recorded ↗</a>'
        : esc(t.journalStatus);
      return "<tr><td>" + (trades.length - i) + "</td><td>" + esc(t.at) + "</td><td>" + esc(t.side) + "</td><td><strong>" + esc(t.symbol) + "</strong></td><td>" + Number(t.tokens).toFixed(6) + "</td><td>" + usd(t.price) + "</td><td>" + usd(t.valueUsd) + "</td><td>" + journal + "</td></tr>";
    }).join("");
  }

  // Journal contract link.
  const jl = el("journal-link");
  if (state.journalAddress) {
    jl.href = EXPLORER + "/address/" + state.journalAddress;
    jl.textContent = state.journalAddress;
  }
}

main();
