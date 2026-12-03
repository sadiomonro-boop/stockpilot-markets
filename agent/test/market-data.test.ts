// Market-data tests (Day 2): snapshot shape, price/impact math on known
// inputs, pool-read parsing on recorded Day-1 values, graceful failure.
// All pure tests run offline; the only network test uses an unreachable RPC
// and asserts the code fails gracefully instead of crashing. Run with:
// npm test

import test from "node:test";
import assert from "node:assert/strict";
import {
  assembleSnapshot,
  estimatePriceImpact,
  fetchBestPool,
  parsePoolRead,
  priceFromSqrtPriceX96,
  sqrtPriceX96FromTick,
  tickToPrice,
} from "../src/market-data.js";
import { SEPOLIA_CHAIN_ID, UNIVERSE } from "../src/config.js";
import type { PoolSnapshot, StockNavQuote } from "../src/market-data.js";

// Recorded Day-1 on-chain values (FEASIBILITY.md, blocks 66667144 +
// 66668915): fee tier -> [tick, liquidity, price USDC/WETH].
const DAY1_POOLS: Record<number, [number, bigint, number]> = {
  100: [202271, 53_256_167_144_933n, 1643.99],
  500: [194286, 2_452_976_585_167n, 3653.02],
  3000: [193035, 541_083_441_415_564n, 4140.05],
  10000: [193321, 57_734_017_049n, 4023.3],
};

function approx(actual: number, expected: number, tolPct: number): void {
  assert.ok(
    Math.abs(actual - expected) <= (Math.abs(expected) * tolPct) / 100,
    `expected ${actual} within ${tolPct}% of ${expected}`,
  );
}

function fakeStocks(): StockNavQuote[] {
  return UNIVERSE.map((u, i) => ({
    symbol: u.symbol,
    priceUsd: 100 + i,
    source: "chainlink" as const,
    updatedAt: "2026-12-03T08:00:00.000Z",
    feed: u.feed,
  }));
}

function fakePool(): PoolSnapshot {
  return parsePoolRead(
    "0x46880b404CD35c165EDdefF7421019F8dD25F4Ad",
    3000,
    [sqrtPriceX96FromTick(193035), 193035, 0, 0, 0, 0, true],
    541_083_441_415_564n,
    66668915n,
    "https://sepolia.base.org",
  );
}

test("config: SEPOLIA_CHAIN_ID is Base Sepolia (84532), not Ethereum Sepolia", () => {
  assert.equal(SEPOLIA_CHAIN_ID, 84532);
});

test("tickToPrice: matches all four recorded Day-1 pool prices", () => {
  for (const [, [tick, , expected]] of Object.entries(DAY1_POOLS)) {
    approx(tickToPrice(tick, 6, 18), expected, 0.5);
  }
});

test("priceFromSqrtPriceX96: round-trips tick-derived sqrtPriceX96, rejects 0", () => {
  for (const [, [tick, , expected]] of Object.entries(DAY1_POOLS)) {
    const sqrtP = sqrtPriceX96FromTick(tick);
    approx(priceFromSqrtPriceX96(sqrtP, 6, 18), expected, 0.5);
  }
  assert.throws(() => priceFromSqrtPriceX96(0n, 6, 18), RangeError);
  assert.throws(() => priceFromSqrtPriceX96(-1n, 6, 18), RangeError);
});

test("parsePoolRead: recorded Day-1 0.3% pool state parses exactly", () => {
  const pool = fakePool();
  assert.equal(pool.address, "0x46880b404CD35c165EDdefF7421019F8dD25F4Ad");
  assert.equal(pool.fee, 3000);
  assert.equal(pool.tick, 193035);
  assert.equal(pool.liquidity, "541083441415564");
  assert.equal(pool.blockNumber, "66668915");
  assert.equal(pool.rpcUsed, "https://sepolia.base.org");
  assert.equal(pool.fallbackUsed, false);
  approx(pool.priceUsdcPerWeth, 4140.05, 0.5);
  // sqrtPriceX96 is stored as a JSON-safe decimal string.
  assert.equal(BigInt(pool.sqrtPriceX96) > 0n, true);
});

test("estimatePriceImpact: known inputs on the recorded 0.3% pool", () => {
  const liquidity = 541_083_441_415_564n;
  const tick = 193035;
  const small = estimatePriceImpact(liquidity, tick, 100)!;
  const large = estimatePriceImpact(liquidity, tick, 1000)!;
  approx(small.spotPriceUsdcPerWeth, 4140.05, 0.5);
  approx(small.impactPct, 0.287, 10); // ~0.29% at $100
  approx(large.impactPct, 2.87, 10); // ~2.9% at $1,000
  assert.ok(large.impactPct > small.impactPct, "impact grows with size");
  assert.ok(small.amountOutWeth > 0 && small.amountOutWeth < 100 / 4000);
  assert.ok(large.executionPriceUsdcPerWeth > small.executionPriceUsdcPerWeth);
  // Zero notional has zero impact; no liquidity is unusable, not a crash.
  assert.equal(estimatePriceImpact(liquidity, tick, 0)!.impactPct, 0);
  assert.equal(estimatePriceImpact(0n, tick, 100), null);
});

test("assembleSnapshot: shape, required fields, JSON-serializable", () => {
  const snap = assembleSnapshot({
    pool: fakePool(),
    stocks: fakeStocks(),
    baseBlockNumber: 12345678n,
    warnings: [],
    generatedAt: "2026-12-03T09:00:00.000Z",
  });
  assert.equal(snap.version, 1);
  assert.equal(snap.generatedAt, "2026-12-03T09:00:00.000Z");
  assert.deepEqual(snap.chainIds, { base: 8453, baseSepolia: 84532 });
  assert.equal(snap.stocks.length, 10);
  for (const s of snap.stocks) {
    assert.ok(typeof s.symbol === "string" && s.symbol.length > 0);
    assert.ok(typeof s.priceUsd === "number" && s.priceUsd > 0);
    assert.equal(s.source, "chainlink");
    assert.ok(s.updatedAt !== null);
    assert.ok(s.feed.startsWith("0x"));
  }
  assert.equal(snap.baseBlockNumber, "12345678");
  assert.equal(snap.priceImpact.length, 2);
  assert.deepEqual(
    snap.priceImpact.map((p) => p.notionalUsd),
    [100, 1000],
  );
  for (const p of snap.priceImpact) {
    assert.ok(p.impactPct > 0 && p.impactPct < 100);
    assert.ok(p.executionPriceUsdcPerWeth > p.spotPriceUsdcPerWeth);
  }
  assert.deepEqual(snap.warnings, []);
  // JSON round-trip: the snapshot is what Day 3 consumes, so it must
  // survive serialization with no bigint or undefined leaking through.
  const roundTripped = JSON.parse(JSON.stringify(snap)) as typeof snap;
  assert.deepEqual(roundTripped, snap);
});

test("assembleSnapshot: null pool gives empty priceImpact, keeps stocks", () => {
  const snap = assembleSnapshot({
    pool: null,
    stocks: fakeStocks(),
    baseBlockNumber: null,
    warnings: ["all Base Sepolia pool reads failed; snapshot pool is null"],
  });
  assert.equal(snap.pool, null);
  assert.deepEqual(snap.priceImpact, []);
  assert.equal(snap.stocks.length, 10);
  assert.equal(snap.baseBlockNumber, null);
  assert.equal(snap.warnings.length, 1);
});

test("fetchBestPool: unreachable RPC fails gracefully, never throws", async () => {
  const res = await fetchBestPool(["http://127.0.0.1:9"], 2000);
  assert.equal(res.pool, null);
  assert.equal(res.rpcUsed, null);
  assert.ok(res.attempts.length > 0, "attempts recorded");
  assert.ok(res.attempts.every((a) => a.ok === false));
  assert.ok(res.attempts.every((a) => typeof a.error === "string" && a.error.length > 0));
  assert.ok(res.warnings.length > 0);
  assert.ok(res.warnings.some((w) => w.includes("all Base Sepolia pool reads failed")));
});
