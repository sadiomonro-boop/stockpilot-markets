// Tests for the Day-5 paper-trading loop (cycle.ts). All pure and
// offline: snapshots are assembled from the recorded backtest price
// fixture + the recorded Day-2 pool state; no network, no randomness.
// Run with: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runCyclePure, stringifyWithBigint } from "../src/cycle.js";
import { assembleSnapshot } from "../src/market-data.js";
import type { MarketSnapshot, PoolSnapshot } from "../src/market-data.js";
import { DAY2_POOL, loadBacktestPrices } from "../src/backtest.js";
import { emptyState } from "../src/state.js";
import { reasonHash } from "../src/journal.js";
import { UNIVERSE } from "../src/config.js";
import type { AgentState } from "../src/types.js";

const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/test
const FIXTURE_PATH = join(HERE, "..", "..", "data", "backtest-prices.json");

/** Build a snapshot from one fixture cycle's closes and a pool. */
function snapshotFromCycle(
  cycle: number,
  pool: PoolSnapshot | null,
  warnings: string[] = [],
): MarketSnapshot {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const snap = cycles.find((c) => c.cycle === cycle)!;
  return assembleSnapshot({
    pool,
    stocks: UNIVERSE.map((u) => ({
      symbol: u.symbol,
      priceUsd: snap.prices[u.symbol],
      source: "chainlink" as const,
      updatedAt: snap.at,
      feed: u.feed,
    })),
    baseBlockNumber: null,
    warnings,
    generatedAt: snap.at,
  });
}

/** A state warmed with the fixture history up to (not including) `cycle`. */
function stateWithHistory(uptoCycle: number): AgentState {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const state = emptyState();
  for (const c of cycles.filter((x) => x.cycle < uptoCycle)) {
    state.history.push({ cycle: c.cycle, at: c.at, prices: c.prices });
  }
  state.cyclesRun = uptoCycle - 1;
  return state;
}

test("cycle determinism: same state + snapshot in -> byte-identical out, input untouched", () => {
  const state = stateWithHistory(4);
  const snapshot = snapshotFromCycle(4, DAY2_POOL);
  const before = JSON.stringify(state);
  const a = runCyclePure(state, snapshot, snapshot.generatedAt);
  const b = runCyclePure(state, snapshot, snapshot.generatedAt);
  assert.equal(stringifyWithBigint(a), stringifyWithBigint(b));
  assert.equal(JSON.stringify(state), before, "input state must not be mutated");
});

test("cycle 1 (live pool): initial allocation buys all 10, each capped at the liquidity cap", () => {
  const state = emptyState();
  const snapshot = snapshotFromCycle(1, DAY2_POOL);
  const { decision, maxNotionalUsd, poolFallback } = runCyclePure(
    state,
    snapshot,
    snapshot.generatedAt,
  );
  assert.equal(poolFallback, false);
  assert.ok(maxNotionalUsd !== null && maxNotionalUsd > 300 && maxNotionalUsd < 400);
  assert.equal(decision.trades.length, 10, "initial allocation buys all 10 symbols");
  for (const t of decision.trades) {
    assert.equal(t.side, "BUY");
    assert.ok(t.valueUsd <= (maxNotionalUsd as number) + 0.01);
    assert.match(t.reason, /liquidity-sized/);
  }
  assert.equal(decision.cycle, 1);
  // Cash left over: the capped remainder stays cash (10 x ~$347 of $10,000).
  assert.ok(decision.cashUsd > 6000, `cash ${decision.cashUsd} should hold the capped remainder`);
});

test("cycle null-pool fallback: v1 fixed-size rule, warning logged, no crash", () => {
  const state = emptyState();
  const snapshot = snapshotFromCycle(1, null, ["all Base Sepolia pool reads failed; snapshot pool is null"]);
  const { decision, maxNotionalUsd, poolFallback, sizingNotes } = runCyclePure(
    state,
    snapshot,
    snapshot.generatedAt,
  );
  assert.equal(poolFallback, true);
  assert.equal(maxNotionalUsd, null);
  assert.equal(decision.trades.length, 10);
  for (const t of decision.trades) {
    // Uncapped v1 sizes: ~$950 each (10,000 x 95% / 10), not ~$347.
    assert.ok(t.valueUsd > 900, `uncapped trade should be ~$950, got ${t.valueUsd}`);
    assert.doesNotMatch(t.reason, /liquidity-sized/);
  }
  assert.ok(sizingNotes.some((n) => n.includes("v1 fixed-size rule")));
  assert.ok(decision.notes.some((n) => n.includes("pool is null")));
});

test("cycle journal entries: v2 shape, ENS prefix, reasonHash recomputes", () => {
  const state = emptyState();
  const snapshot = snapshotFromCycle(1, DAY2_POOL);
  const { decision, journalEntries } = runCyclePure(state, snapshot, snapshot.generatedAt);
  assert.equal(journalEntries.length, decision.trades.length);
  assert.ok(journalEntries.length > 0);
  for (let i = 0; i < journalEntries.length; i++) {
    const e = journalEntries[i];
    const t = decision.trades[i];
    assert.equal(e.symbol, t.symbol);
    assert.equal(e.isBuy, t.side === "BUY");
    assert.equal(e.amount, BigInt(Math.round(t.tokens * 1e8)));
    assert.equal(e.price, BigInt(Math.round(t.price * 1e8)));
    assert.ok(e.reason.startsWith("[stockpilotmarkets.eth] "), e.reason);
    assert.equal(e.reasonHash, reasonHash(e.reason));
    assert.equal(e.agentIdentity.ensName, "stockpilotmarkets.eth");
    assert.equal(e.agentIdentity.ensStatus, "planned");
    // Trades are NOT sent on-chain by the cycle.
    assert.equal(t.journalStatus, "skipped");
    assert.equal(t.journalTx, null);
  }
});

test("cycle state update: cyclesRun, history, decisions and trades all advance by one", () => {
  const state = stateWithHistory(4);
  const snapshot = snapshotFromCycle(4, DAY2_POOL);
  const { state: next, decision } = runCyclePure(state, snapshot, snapshot.generatedAt);
  assert.equal(next.cyclesRun, 4);
  assert.equal(next.history.length, 4);
  assert.equal(next.history[3].cycle, 4);
  assert.equal(next.decisions.length, 1);
  assert.equal(next.decisions[0], decision);
  assert.equal(next.trades.length, decision.trades.length);
  assert.ok(next.cashUsd < 10000, "cycle 4 on warmed history should hold positions");
});

test("cycle with no prices at all: empty decision recorded, no trades, no crash", () => {
  const state = emptyState();
  const snapshot = assembleSnapshot({
    pool: DAY2_POOL,
    stocks: UNIVERSE.map((u) => ({
      symbol: u.symbol,
      priceUsd: null,
      source: "unavailable" as const,
      updatedAt: null,
      feed: u.feed,
    })),
    baseBlockNumber: null,
    warnings: ["1/10 stock quotes unavailable"],
    generatedAt: "2026-12-03T09:30:00.000Z",
  });
  const { state: next, decision, journalEntries } = runCyclePure(
    state,
    snapshot,
    snapshot.generatedAt,
  );
  assert.equal(decision.trades.length, 0);
  assert.equal(journalEntries.length, 0);
  assert.equal(next.cyclesRun, 1);
  assert.ok(decision.notes.some((n) => n.includes("nothing traded")));
});
