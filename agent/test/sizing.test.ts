// Unit tests for strategy v2 liquidity-aware sizing (Day 3).
// Deterministic: fixed fixtures, no network, no randomness.
// Run with: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { estimatePriceImpact } from "../src/market-data.js";
import type { PoolSnapshot } from "../src/market-data.js";
import { maxNotionalAtImpact, sizeOneTrade, sizeTrades } from "../src/sizing.js";
import type { PlannedTrade } from "../src/types.js";

/** Day-2 pool state (recorded 3 Dec 2026, block 66706904): deepest
 *  WETH/USDC pool, 0.3% fee, tick 193071, liquidity 541083441415564. */
const DAY2_LIQUIDITY = 541083441415564n;
const DAY2_TICK = 193071;

function day2Pool(): PoolSnapshot {
  return {
    address: "0x46880b404CD35c165EDdefF7421019F8dD25F4Ad",
    fee: 3000,
    tick: DAY2_TICK,
    sqrtPriceX96: "0",
    liquidity: DAY2_LIQUIDITY.toString(),
    priceUsdcPerWeth: 4125.07,
    blockNumber: "66706904",
    rpcUsed: "https://sepolia.base.org",
    fallbackUsed: false,
  };
}

function fakeTrade(symbol: string, side: "BUY" | "SELL", valueUsd: number): PlannedTrade {
  return {
    symbol,
    side,
    tokens: valueUsd / 100,
    price: 100,
    valueUsd,
    reason: `${side} ${symbol} test trade`,
  };
}

test("maxNotionalAtImpact: Day-2 pool, 1% cap is ~$347.53", () => {
  const cap = maxNotionalAtImpact(DAY2_LIQUIDITY, DAY2_TICK, 1);
  assert.ok(cap !== null);
  // Cross-checked by direct evaluation: $340 -> 0.9783%, $350 -> 1.0071%.
  assert.ok(Math.abs(cap! - 347.53) < 1, `cap ${cap}`);
});

test("maxNotionalAtImpact: impact at the cap is <= cap, $1 above is over", () => {
  const cap = maxNotionalAtImpact(DAY2_LIQUIDITY, DAY2_TICK, 1)!;
  const atCap = estimatePriceImpact(DAY2_LIQUIDITY, DAY2_TICK, cap)!;
  const above = estimatePriceImpact(DAY2_LIQUIDITY, DAY2_TICK, cap + 1)!;
  assert.ok(atCap.impactPct <= 1, `at cap ${atCap.impactPct}`);
  assert.ok(above.impactPct > 1, `above cap ${above.impactPct}`);
});

test("maxNotionalAtImpact: tighter cap means smaller notional", () => {
  const cap1 = maxNotionalAtImpact(DAY2_LIQUIDITY, DAY2_TICK, 1)!;
  const cap05 = maxNotionalAtImpact(DAY2_LIQUIDITY, DAY2_TICK, 0.5)!;
  assert.ok(Math.abs(cap05 - 173.76) < 1, `0.5% cap ${cap05}`);
  assert.ok(cap05 < cap1);
});

test("maxNotionalAtImpact: no usable liquidity or no cap returns null", () => {
  assert.equal(maxNotionalAtImpact(0n, DAY2_TICK, 1), null);
  assert.equal(maxNotionalAtImpact(-5n, DAY2_TICK, 1), null);
  assert.equal(maxNotionalAtImpact(DAY2_LIQUIDITY, DAY2_TICK, 0), null);
  assert.equal(maxNotionalAtImpact(DAY2_LIQUIDITY, DAY2_TICK, -1), null);
});

test("maxNotionalAtImpact: deterministic — same input, same output", () => {
  const a = maxNotionalAtImpact(DAY2_LIQUIDITY, DAY2_TICK, 1);
  const b = maxNotionalAtImpact(DAY2_LIQUIDITY, DAY2_TICK, 1);
  assert.equal(a, b);
});

test("sizeOneTrade: trade under the cap passes through untouched", () => {
  const { trade, droppedAsDust } = sizeOneTrade(fakeTrade("AAPLc", "BUY", 200), 347.53);
  assert.equal(droppedAsDust, false);
  assert.equal(trade.liquidityCapped, false);
  assert.equal(trade.valueUsd, 200);
  assert.equal(trade.tokens, 2);
});

test("sizeOneTrade: trade over the cap scales down to the cap", () => {
  const { trade, droppedAsDust } = sizeOneTrade(fakeTrade("TSLAc", "BUY", 950), 347.53);
  assert.equal(droppedAsDust, false);
  assert.equal(trade.liquidityCapped, true);
  assert.ok(Math.abs(trade.valueUsd - 347.53) < 1e-9);
  // Tokens scale by the same factor as value (950 -> 347.53).
  assert.ok(Math.abs(trade.tokens - (9.5 * 347.53) / 950) < 1e-9);
  assert.match(trade.reason, /liquidity-sized/);
  assert.match(trade.reason, /347\.53/);
});

test("sizeOneTrade: a trade scaled below the $25 dust threshold is dropped", () => {
  // A $100 trade against a $10 cap scales to $10 < $25 dust.
  const { droppedAsDust } = sizeOneTrade(fakeTrade("NVDAc", "SELL", 100), 10);
  assert.equal(droppedAsDust, true);
});

test("sizeTrades: Day-2 pool caps the $950 initial buys, leaves small trades alone", () => {
  const trades = [
    ...["AAPLc", "AMZNc", "GOOGLc", "METAc", "MSFTc"].map((s) => fakeTrade(s, "BUY", 950)),
    fakeTrade("TSLAc", "BUY", 200),
    fakeTrade("NVDAc", "SELL", 150),
  ];
  const res = sizeTrades(trades, day2Pool());
  assert.equal(res.poolAvailable, true);
  assert.ok(res.maxNotionalUsd !== null && Math.abs(res.maxNotionalUsd - 347.53) < 1);
  assert.equal(res.cappedCount, 5);
  assert.equal(res.trades.length, 7);
  for (const t of res.trades.slice(0, 5)) {
    assert.equal(t.liquidityCapped, true);
    // Capped exactly at the computed cap (347.53 to the cent, not to 1e-9:
    // the binary search converges to ~$347.5347).
    assert.ok(Math.abs(t.valueUsd - res.maxNotionalUsd!) < 0.01);
  }
  assert.equal(res.trades[5].liquidityCapped, false); // $200 buy fits
  assert.equal(res.trades[6].liquidityCapped, false); // $150 sell fits
  assert.ok(res.notes.some((n) => n.includes("scaled")));
});

test("sizeTrades: null pool falls back to the v1 fixed-size rule with a warning", () => {
  const trades = [fakeTrade("AAPLc", "BUY", 950), fakeTrade("TSLAc", "SELL", 500)];
  const res = sizeTrades(trades, null);
  assert.equal(res.poolAvailable, false);
  assert.equal(res.maxNotionalUsd, null);
  assert.equal(res.cappedCount, 0);
  assert.equal(res.trades.length, 2);
  assert.equal(res.trades[0].valueUsd, 950); // unchanged, NOT capped
  assert.equal(res.trades[0].liquidityCapped, false);
  assert.ok(res.notes.some((n) => n.includes("fixed-size rule")));
  assert.ok(res.notes.some((n) => n.includes("NOT applied")));
});

test("sizeTrades: zero-liquidity pool also falls back with a warning", () => {
  const pool = { ...day2Pool(), liquidity: "0" };
  const res = sizeTrades([fakeTrade("AAPLc", "BUY", 950)], pool);
  assert.equal(res.poolAvailable, false);
  assert.equal(res.trades[0].valueUsd, 950);
  assert.ok(res.notes.some((n) => n.includes("no usable liquidity")));
});

test("sizeTrades: a trade capped below the $25 dust threshold is dropped, not kept", () => {
  // Liquidity 1e12 is ~500x thinner than Day 2: the 1% cap lands near
  // $0.64, so even a $100 trade scales below dust and must be dropped.
  const thinPool = { ...day2Pool(), liquidity: "1000000000000" };
  const cap = maxNotionalAtImpact(1000000000000n, DAY2_TICK, 1)!;
  assert.ok(cap < 25, `thin-pool cap ${cap}`);
  const res = sizeTrades([fakeTrade("AAPLc", "BUY", 100)], thinPool);
  assert.equal(res.trades.length, 0);
  assert.ok(res.notes.some((n) => n.includes("dropped")));
});

test("sizeTrades: deterministic — same input, same output", () => {
  const trades = [fakeTrade("AAPLc", "BUY", 950), fakeTrade("TSLAc", "BUY", 200)];
  const a = sizeTrades(trades, day2Pool());
  const b = sizeTrades(trades, day2Pool());
  assert.deepEqual(a, b);
});
