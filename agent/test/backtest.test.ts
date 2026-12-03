// Tests for the backtest (Day 3). Deterministic: replays the committed
// price fixture, no network, no randomness. Run with: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  DAY2_POOL,
  WINDOW_START_CYCLE,
  loadBacktestPrices,
  runBacktest,
} from "../src/backtest.js";

const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/test
const FIXTURE_PATH = join(HERE, "..", "..", "data", "backtest-prices.json");

function approx(a: number, b: number, eps = 0.01): boolean {
  return Math.abs(a - b) < eps;
}

test("loadBacktestPrices: 23 recorded cycles, 14 Nov-2 Dec 2026", () => {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  assert.equal(cycles.length, 23);
  assert.equal(cycles[0].cycle, 1);
  assert.equal(cycles[22].cycle, 23);
  assert.equal(cycles[0].at.slice(0, 10), "2026-11-14");
  assert.equal(cycles[22].at.slice(0, 10), "2026-12-02");
  for (const c of cycles) {
    assert.equal(Object.keys(c.prices).length, 10, `cycle ${c.cycle} must have 10 closes`);
  }
});

test("backtest v1: replay reproduces the live agent exactly (30 trades)", () => {
  // The live agent recorded 30 trades over cycles 1-23 (10 in cycle 1,
  // then 2/2/5/1/1/3/3/2/1 in cycles 12/14/15/16/17/18/19/22/23).
  // If the replay diverges from that, the v1-vs-v2 comparison is void.
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const v1 = runBacktest(cycles, "v1");
  assert.equal(v1.totalTrades, 30);
  assert.equal(v1.tradesInWindow, 20);
  assert.equal(v1.cycles[0].trades.length, 10); // cycle-1 initial allocation
  assert.ok(approx(v1.startValueUsd, 9715.47), `start ${v1.startValueUsd}`);
  assert.ok(approx(v1.endValueUsd, 9574.42), `end ${v1.endValueUsd}`);
  assert.ok(approx(v1.pnlUsd, -141.05), `window pnl ${v1.pnlUsd}`);
});

test("backtest v1: window metrics match the live record", () => {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const v1 = runBacktest(cycles, "v1");
  assert.equal(v1.windowStartCycle, WINDOW_START_CYCLE);
  assert.equal(v1.windowEndCycle, 23);
  assert.equal(v1.buysInWindow, 9);
  assert.equal(v1.sellsInWindow, 11);
  // Only 1 of 11 sells beat its average cost — a down-window for the
  // momentum strategy, reported honestly in BACKTEST.md.
  assert.equal(v1.wins, 1);
  assert.equal(v1.losses, 10);
  assert.ok(v1.winRate !== null && approx(v1.winRate, 1 / 11, 1e-9));
  assert.ok(approx(v1.maxDrawdownUsd, 866.81), `dd ${v1.maxDrawdownUsd}`);
  assert.ok(approx(v1.maxDrawdownPct, 0.0892, 0.001), `dd% ${v1.maxDrawdownPct}`);
});

test("backtest v2: the cap never binds inside the 2-week window", () => {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const v2 = runBacktest(cycles, "v2");
  // Largest window trade is $237.82 < $347.53 cap, so no window trade is
  // capped and the window numbers are identical to v1.
  assert.equal(v2.cappedTradesInWindow, 0);
  assert.equal(v2.plannedTradesInWindow, 20);
  assert.equal(v2.capHitPct, 0);
  assert.equal(v2.tradesInWindow, 20);
});

test("backtest v2: window metrics are identical to v1 (cap did not bind)", () => {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const v1 = runBacktest(cycles, "v1");
  const v2 = runBacktest(cycles, "v2");
  assert.ok(approx(v2.endValueUsd, v1.endValueUsd));
  assert.ok(approx(v2.pnlUsd, v1.pnlUsd));
  assert.equal(v2.winRate, v1.winRate);
  assert.ok(approx(v2.maxDrawdownUsd, v1.maxDrawdownUsd));
  assert.ok(approx(v2.turnoverUsdInWindow, v1.turnoverUsdInWindow));
  // Stronger: the two portfolios hold identical values on EVERY day of
  // the window — v2 caught up fully during warm-up, before prices moved.
  for (let i = 0; i < v1.cycles.length; i++) {
    assert.ok(
      approx(v2.cycles[i].valueUsd, v1.cycles[i].valueUsd),
      `cycle ${v1.cycles[i].cycle}: v1 ${v1.cycles[i].valueUsd} vs v2 ${v2.cycles[i].valueUsd}`,
    );
  }
});

test("backtest v2: the cap DOES bind on the cycle-1 initial allocation", () => {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const v2 = runBacktest(cycles, "v2");
  // All 10 initial $950 buys exceed the $347.53 cap; the allocation is
  // drip-fed over cycles 1-4 (10 trades each) instead of done in cycle 1.
  assert.equal(v2.cycles[0].cappedPlanned, 10);
  assert.equal(v2.cycles[0].trades.length, 10);
  assert.equal(v2.cycles[1].trades.length, 10);
  assert.equal(v2.cycles[2].trades.length, 10);
  assert.equal(v2.cycles[3].trades.length, 10);
  assert.equal(v2.cycles[4].trades.length, 0);
  assert.equal(v2.totalTrades, 60); // 30 v1 trades + 30 catch-up trades
  // ...yet the portfolios converge before prices move, so the full-period
  // PnL is unchanged — the delay cost $0 in this window.
  const v1 = runBacktest(cycles, "v1");
  assert.ok(approx(v2.fullPeriodPnlUsd, v1.fullPeriodPnlUsd));
});

test("backtest v2 with a null pool falls back to v1 exactly", () => {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const v1 = runBacktest(cycles, "v1");
  const v2null = runBacktest(cycles, "v2", null);
  assert.deepEqual(
    v2null.cycles.map((c) => c.trades.map((t) => [t.symbol, t.side, t.valueUsd])),
    v1.cycles.map((c) => c.trades.map((t) => [t.symbol, t.side, t.valueUsd])),
  );
  assert.equal(v2null.totalTrades, v1.totalTrades);
  assert.ok(approx(v2null.endValueUsd, v1.endValueUsd));
  assert.ok(
    v2null.cycles[0].notes.some((n) => n.includes("fixed-size rule")),
    "null-pool warning must surface in the cycle notes",
  );
});

test("backtest: deterministic — same data, same result twice", () => {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const v1a = runBacktest(cycles, "v1");
  const v1b = runBacktest(cycles, "v1");
  const v2a = runBacktest(cycles, "v2", DAY2_POOL);
  const v2b = runBacktest(cycles, "v2", DAY2_POOL);
  assert.deepEqual(v1a, v1b);
  assert.deepEqual(v2a, v2b);
  assert.equal(JSON.stringify(v1a), JSON.stringify(v1b));
  assert.equal(JSON.stringify(v2a), JSON.stringify(v2b));
});
