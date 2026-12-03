// Tests for the Day-5 dashboard data builder (dashboard-data.ts).
// Pure and offline: state + snapshot in, dashboard JSON out.
// Run with: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { buildDashboardData } from "../src/dashboard-data.js";
import { assembleSnapshot } from "../src/market-data.js";
import { DAY2_POOL, loadBacktestPrices } from "../src/backtest.js";
import { emptyState } from "../src/state.js";
import { runCyclePure } from "../src/cycle.js";
import { computeStrategyHash } from "../src/identity.js";
import { UNIVERSE } from "../src/config.js";

const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/test
const FIXTURE_PATH = join(HERE, "..", "..", "data", "backtest-prices.json");
const EXPLORER = "https://sepolia.basescan.org";

function snapshotFromCycle(cycle: number) {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const snap = cycles.find((c) => c.cycle === cycle)!;
  return assembleSnapshot({
    pool: DAY2_POOL,
    stocks: UNIVERSE.map((u) => ({
      symbol: u.symbol,
      priceUsd: snap.prices[u.symbol],
      source: "chainlink" as const,
      updatedAt: snap.at,
      feed: u.feed,
    })),
    baseBlockNumber: 65364378n,
    warnings: [],
    generatedAt: snap.at,
  });
}

test("dashboard data with null snapshot: identity present, marketSnapshot null, no crash", () => {
  const data = buildDashboardData(emptyState(), null, { explorer: EXPLORER });
  assert.equal(data.marketSnapshot, null);
  assert.equal(data.agentIdentity.ensName, "stockpilotmarkets.eth");
  assert.equal(data.agentIdentity.ensStatus, "planned");
  assert.equal(data.agentIdentity.strategyHash, computeStrategyHash());
  assert.equal(data.agentIdentity.wallet, "0xF34c2A37e64F4F7B7e0920E008EB121599441F4c");
  assert.equal(data.cyclesRun, 0);
  assert.equal(data.tradeJournalLinks.length, 0);
  assert.equal(data.liquidityCapUsd, null);
});

test("dashboard data after a cycle: portfolio, snapshot, quotes, cap, identity", () => {
  const snapshot = snapshotFromCycle(1);
  const { state } = runCyclePure(emptyState(), snapshot, snapshot.generatedAt);
  const data = buildDashboardData(state, snapshot, {
    journalAddress: "0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4",
    explorer: EXPLORER,
    liquidityCapUsd: 347.53,
  });
  assert.equal(data.cyclesRun, 1);
  assert.equal(data.cashUsd, state.cashUsd);
  assert.equal(Object.keys(data.positions).length, 10);
  assert.equal(data.quotes.length, 10);
  assert.equal(data.universe.length, 10);
  assert.equal(data.journalAddress, "0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4");
  assert.equal(data.marketSnapshot?.pool?.address, DAY2_POOL.address);
  assert.equal(data.marketSnapshot?.poolAvailable, true);
  assert.equal(data.marketSnapshot?.priceImpact.length, 2);
  assert.equal(data.marketSnapshot?.stocks.length, 10);
  assert.equal(data.liquidityCapUsd, 347.53);
  assert.equal(data.updatedAt, snapshot.generatedAt);
  // Trades have no on-chain tx yet: links must be null, never faked.
  assert.equal(data.tradeJournalLinks.length, 10);
  for (const link of data.tradeJournalLinks) {
    assert.equal(link.journalTxUrl, null);
    assert.equal(link.journalStatus, "skipped");
  }
});

test("dashboard trade links: recorded trades link to Basescan, unrecorded do not", () => {
  const snapshot = snapshotFromCycle(1);
  const { state } = runCyclePure(emptyState(), snapshot, snapshot.generatedAt);
  const tx = "0x035e826baa2e71a28b7fa601846f92b3c424baab6fb38da21d87e635236077ef";
  state.trades[0].journalTx = tx;
  state.trades[0].journalStatus = "recorded";
  const data = buildDashboardData(state, snapshot, { explorer: EXPLORER });
  const recorded = data.tradeJournalLinks.find((l) => l.journalTxUrl !== null);
  assert.ok(recorded, "one recorded trade should have a link");
  assert.equal(recorded?.journalTxUrl, `${EXPLORER}/tx/${tx}`);
  const unrecorded = data.tradeJournalLinks.filter((l) => l.journalTxUrl === null);
  assert.equal(unrecorded.length, 9);
});

test("dashboard liquidity cap: parsed from the last decision's sizing notes when not passed in", () => {
  const state = emptyState();
  state.decisions.push({
    cycle: 1,
    at: "2026-12-03T09:30:00.000Z",
    portfolioValueUsd: 10000,
    cashUsd: 6524.7,
    signals: [],
    targets: [],
    trades: [],
    notes: ["TSLAc BUY scaled $950.00 -> $347.53 (<=1% price impact cap)"],
  });
  state.cyclesRun = 1;
  const data = buildDashboardData(state, null, { explorer: EXPLORER });
  assert.equal(data.liquidityCapUsd, 347.53);
});
