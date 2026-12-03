// End-to-end test of the full pipeline (Day 6, ETHGlobal Agentic Markets):
//   market snapshot -> paper-trading cycle -> dashboard data -> HCS mirror
//   message build
// with the live-pool path AND the null-pool path. All pure and offline:
// snapshots are assembled from the recorded backtest price fixture +
// the recorded Day-2 pool state; the HCS submit itself is NOT run here
// (it needs the funded testnet account — see HEDERA-MIRROR.md); only
// the message build + topic plumbing are exercised, with the same
// entries the cycle produces.
// Run with: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { runCyclePure } from "../src/cycle.js";
import { assembleSnapshot } from "../src/market-data.js";
import type { MarketSnapshot, PoolSnapshot } from "../src/market-data.js";
import { DAY2_POOL, loadBacktestPrices } from "../src/backtest.js";
import { buildDashboardData } from "../src/dashboard-data.js";
import { emptyState } from "../src/state.js";
import { UNIVERSE } from "../src/config.js";
import {
  buildMirrorMessage,
  parseMirrorMessage,
  parseTopicId,
} from "../src/hedera-mirror.js";
import type { MirrorTradeInput } from "../src/hedera-mirror.js";

const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/test
const FIXTURE_PATH = join(HERE, "..", "..", "data", "backtest-prices.json");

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

/** Mirror inputs for one cycle result: trade i pairs with journal
 *  entry i (same order — see cycle.ts). */
function mirrorInputsFor(
  result: ReturnType<typeof runCyclePure>,
): MirrorTradeInput[] {
  assert.equal(
    result.decision.trades.length,
    result.journalEntries.length,
    "one journal entry per executed trade",
  );
  return result.decision.trades.map((t, i) => {
    const e = result.journalEntries[i];
    assert.equal(e.symbol, t.symbol);
    return {
      cycle: t.cycle,
      at: t.at,
      symbol: t.symbol,
      side: t.side,
      tokens: t.tokens,
      priceUsd: t.price,
      valueUsd: t.valueUsd,
      reason: e.reason,
      reasonHash: e.reasonHash,
    };
  });
}

test("e2e live-pool path: snapshot -> cycle -> dashboard -> mirror messages, all consistent", () => {
  const state = emptyState();
  const snapshot = snapshotFromCycle(1, DAY2_POOL);
  const result = runCyclePure(state, snapshot, snapshot.generatedAt);

  // Cycle: 10 capped buys (see cycle.test.ts for the sizing detail).
  assert.equal(result.decision.trades.length, 10);
  assert.equal(result.poolFallback, false);
  assert.ok((result.maxNotionalUsd ?? 0) > 300);

  // Dashboard data built from the cycle's state + snapshot.
  const dashboard = buildDashboardData(result.state, snapshot, {
    liquidityCapUsd: result.maxNotionalUsd,
  });
  assert.equal(dashboard.cyclesRun, 1);
  assert.equal(dashboard.recentTrades.length, 10);
  assert.equal(dashboard.marketSnapshot?.poolAvailable, true);
  assert.equal(dashboard.marketSnapshot?.pool?.address, DAY2_POOL.address);
  assert.equal(dashboard.liquidityCapUsd, result.maxNotionalUsd);
  assert.equal(dashboard.tradeJournalLinks.length, 10);
  // Paper trades have no on-chain tx yet — the dashboard must not
  // invent Basescan links (see Day 5: journal column "skipped").
  for (const link of dashboard.tradeJournalLinks) {
    assert.equal(link.journalTxUrl, null);
    assert.equal(link.journalStatus, "skipped");
  }

  // HCS mirror: one message per journal entry, same trades, same hashes.
  const inputs = mirrorInputsFor(result);
  assert.equal(inputs.length, 10);
  const messages = inputs.map((i) => buildMirrorMessage(i));
  const parsed = messages.map((m) => parseMirrorMessage(m));
  for (let i = 0; i < inputs.length; i++) {
    assert.equal(parsed[i].symbol, inputs[i].symbol);
    assert.equal(parsed[i].side, inputs[i].side);
    assert.equal(parsed[i].cycle, 1);
    assert.equal(parsed[i].reasonHash, result.journalEntries[i].reasonHash);
    assert.equal(parsed[i].reason, result.journalEntries[i].reason);
    // The mirror message carries the same fill economics as the trade.
    assert.equal(parsed[i].tokens, result.decision.trades[i].tokens);
    assert.equal(parsed[i].valueUsd, result.decision.trades[i].valueUsd);
  }
  // All 10 messages are distinct records (different symbols).
  assert.equal(new Set(messages).size, 10);
  // The topic ID the messages would go to must parse (plumbing check).
  assert.equal(parseTopicId("0.0.900000"), "0.0.900000");
});

test("e2e null-pool path: fallback sizing still produces mirrorable entries", () => {
  const state = emptyState();
  const snapshot = snapshotFromCycle(1, null, [
    "all Base Sepolia pool reads failed; snapshot pool is null",
  ]);
  const result = runCyclePure(state, snapshot, snapshot.generatedAt);

  // Null pool -> v1 fixed-size fallback, still 10 trades, still no crash.
  assert.equal(result.poolFallback, true);
  assert.equal(result.maxNotionalUsd, null);
  assert.equal(result.decision.trades.length, 10);
  for (const t of result.decision.trades) {
    assert.ok(t.valueUsd > 900, "uncapped v1 size");
  }

  // Dashboard reflects the fallback honestly.
  const dashboard = buildDashboardData(result.state, snapshot, {
    liquidityCapUsd: result.maxNotionalUsd,
  });
  assert.equal(dashboard.marketSnapshot?.poolAvailable, false);
  assert.equal(dashboard.marketSnapshot?.pool, null);
  assert.equal(dashboard.liquidityCapUsd, null);
  assert.ok(
    dashboard.marketSnapshot?.warnings.some((w) => w.includes("pool reads failed")),
  );

  // Mirror messages build exactly the same way — the HCS trail does
  // not depend on the pool being available.
  const inputs = mirrorInputsFor(result);
  assert.equal(inputs.length, 10);
  const messages = inputs.map((i) => buildMirrorMessage(i));
  for (let i = 0; i < messages.length; i++) {
    const parsed = parseMirrorMessage(messages[i]);
    assert.equal(parsed.reasonHash, result.journalEntries[i].reasonHash);
  }
});

test("e2e second cycle: mirror inputs accumulate across cycles without collision", () => {
  const state = emptyState();
  const snap1 = snapshotFromCycle(1, DAY2_POOL);
  const r1 = runCyclePure(state, snap1, snap1.generatedAt);
  const snap2 = snapshotFromCycle(2, DAY2_POOL);
  const r2 = runCyclePure(r1.state, snap2, snap2.generatedAt);

  assert.equal(r2.decision.cycle, 2);
  const inputs1 = mirrorInputsFor(r1);
  const inputs2 = mirrorInputsFor(r2);
  const all = [...inputs1, ...inputs2];
  // reasonHash is the dedup key in the mirror state file: no two
  // entries may share one (each trade's reason differs by cycle).
  const hashes = all.map((i) => i.reasonHash);
  assert.equal(new Set(hashes).size, hashes.length);
  // Every message builds + parses.
  for (const input of all) {
    const parsed = parseMirrorMessage(buildMirrorMessage(input));
    assert.equal(parsed.cycle, input.cycle);
  }
  // Dashboard after cycle 2 shows both cycles' trades.
  const dashboard = buildDashboardData(r2.state, snap2, {
    liquidityCapUsd: r2.maxNotionalUsd,
  });
  assert.equal(dashboard.cyclesRun, 2);
  assert.equal(dashboard.recentTrades.length, all.length);
});
