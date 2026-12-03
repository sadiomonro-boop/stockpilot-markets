// Strategy v2: liquidity-aware sizing (Day 3, ETHGlobal Agentic Markets).
//
// The v1 strategy (strategy.ts) decides WHAT to trade and in what target
// weight. This module decides HOW BIG each trade may be, from live Uniswap
// v3 pool liquidity: no single trade may be sized above the notional whose
// estimated price impact reaches STRATEGY.maxPriceImpactPct (1%).
//
// Why 1%: it is small next to a typical daily stock move (several
// percent), so on a liquid pool the cap costs almost nothing — but it
// still protects the agent from walking the price of a thin pool. On the
// thin Base Sepolia testnet pool the cap binds hard (Day-2 pool state:
// $100 -> 0.29% impact, $1,000 -> 2.88%, so the 1% cap lands at ~$348),
// which is the honest, measurable trade-off the backtest reports in
// BACKTEST.md: smaller fills, less exposure, lower drawdown.
//
// Rules:
//   - Deterministic: same pool + same planned trades in -> same sized
//     trades out. No randomness, no clock, no network.
//   - The cap applies to BUY and SELL alike (same notional limit, applied
//     symmetrically — a conservative choice, documented, not hidden: the
//     impact estimate itself is computed for a USDC -> WETH buy, and the
//     stock trades are paper trades simulated against real NAV quotes, so
//     the pool is a liquidity proxy, not the traded market).
//   - A trade above the cap is SCALED DOWN to the cap, never skipped and
//     never split: the unfilled remainder stays as cash (buys) or stays
//     held (sells). The reason string records the scaling.
//   - A trade scaled below the $25 dust threshold is dropped, with a note.
//   - Null pool (snapshot pool: null, e.g. every Sepolia RPC failed):
//     FALL BACK to the v1 fixed-size rule — trades pass through unchanged
//     — and a warning is returned. Never crash, never silently trade a
//     size the liquidity cannot support: the warning is part of the
//     result, so the caller must surface it (the backtest and the CLI do).
//
// Observed interaction (backtest, BACKTEST.md): the liquidity cap and
// the v1 25%-per-cycle turnover cap compose — after a capped initial
// allocation, the catch-up top-ups in the following cycles are bound by
// the TURNOVER cap (each top-up lands below the liquidity cap), so the
// liquidity cap fires on the big first flow and the turnover cap paces
// the rest. Sizing never fights the turnover cap: sizeTrades runs after
// planRebalance, on already turnover-capped trades.

import { STRATEGY } from "./config.js";
import { estimatePriceImpact } from "./market-data.js";
import type { PoolSnapshot } from "./market-data.js";
import type { PlannedTrade } from "./types.js";

/** A planned trade after liquidity sizing. `liquidityCapped` is true when
 *  the trade was scaled down to the impact cap (false when it already fit
 *  or when no pool was available). */
export interface SizedTrade extends PlannedTrade {
  liquidityCapped: boolean;
}

export interface SizedTradesResult {
  trades: SizedTrade[];
  /** Human-readable notes: one per capped/dropped trade plus the
   *  null-pool warning when it applies. Callers must surface these. */
  notes: string[];
  /** Number of trades scaled down by the cap. */
  cappedCount: number;
  /** The cap notional in USD, or null when no pool was available. */
  maxNotionalUsd: number | null;
  /** False exactly when the pool was null (v1 fallback in effect). */
  poolAvailable: boolean;
}

/** Largest USDC notional whose estimated price impact stays at or below
 *  `maxImpactPct`, for a pool with the given in-range liquidity and tick.
 *  Binary search (80 iterations, deterministic) over [0, $1,000,000];
 *  impact is monotonic in notional, so the search converges to the cap
 *  within a cent. Returns null when the pool has no usable liquidity
 *  (liquidity <= 0) or the cap itself is not positive. */
export function maxNotionalAtImpact(
  liquidity: bigint,
  tick: number,
  maxImpactPct: number,
): number | null {
  if (liquidity <= 0n || !(maxImpactPct > 0)) return null;
  let lo = 0;
  let hi = 1_000_000;
  for (let i = 0; i < 80; i++) {
    const mid = (lo + hi) / 2;
    const est = estimatePriceImpact(liquidity, tick, mid);
    // estimatePriceImpact returns null only for liquidity <= 0, already
    // excluded above; a null here means "no impact computable", treat as
    // over the cap so the search stays on the safe side.
    if (est !== null && est.impactPct <= maxImpactPct) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/** Size one planned trade against the cap. Pure helper, exported for
 *  tests. Returns the (possibly scaled) trade, whether it was capped,
 *  and whether it must be dropped as dust after scaling. */
export function sizeOneTrade(
  trade: PlannedTrade,
  maxNotionalUsd: number,
  maxImpactPct: number = STRATEGY.maxPriceImpactPct,
): { trade: SizedTrade; droppedAsDust: boolean } {
  if (trade.valueUsd <= maxNotionalUsd) {
    return { trade: { ...trade, liquidityCapped: false }, droppedAsDust: false };
  }
  const scale = maxNotionalUsd / trade.valueUsd;
  const scaled: SizedTrade = {
    ...trade,
    tokens: trade.tokens * scale,
    valueUsd: maxNotionalUsd,
    liquidityCapped: true,
    reason:
      `${trade.reason}; liquidity-sized x${scale.toFixed(3)} ` +
      `(capped at $${maxNotionalUsd.toFixed(2)} for <=${maxImpactPct}% price impact)`,
  };
  if (scaled.valueUsd < STRATEGY.minTradeUsd) {
    return { trade: scaled, droppedAsDust: true };
  }
  return { trade: scaled, droppedAsDust: false };
}

/** Apply liquidity-aware sizing to a whole planned trade list.
 *  Trades are processed in the order given (planRebalance already emits
 *  them deterministically); the result preserves that order. */
export function sizeTrades(
  trades: PlannedTrade[],
  pool: PoolSnapshot | null,
  maxImpactPct: number = STRATEGY.maxPriceImpactPct,
): SizedTradesResult {
  if (pool === null) {
    return {
      trades: trades.map((t) => ({ ...t, liquidityCapped: false })),
      notes: [
        "liquidity pool unavailable (snapshot pool: null) — liquidity cap " +
          "NOT applied; trades use the v1 fixed-size rule (warning: size " +
          "not validated against pool liquidity)",
      ],
      cappedCount: 0,
      maxNotionalUsd: null,
      poolAvailable: false,
    };
  }
  const maxNotionalUsd = maxNotionalAtImpact(
    BigInt(pool.liquidity),
    pool.tick,
    maxImpactPct,
  );
  if (maxNotionalUsd === null) {
    return {
      trades: trades.map((t) => ({ ...t, liquidityCapped: false })),
      notes: [
        `pool ${pool.address} has no usable liquidity (liquidity ${pool.liquidity}) ` +
          "— liquidity cap NOT applied; trades use the v1 fixed-size rule (warning)",
      ],
      cappedCount: 0,
      maxNotionalUsd: null,
      poolAvailable: false,
    };
  }
  const notes: string[] = [];
  const sized: SizedTrade[] = [];
  let cappedCount = 0;
  for (const trade of trades) {
    const { trade: sizedTrade, droppedAsDust } = sizeOneTrade(
      trade,
      maxNotionalUsd,
      maxImpactPct,
    );
    if (droppedAsDust) {
      notes.push(
        `${trade.symbol} ${trade.side} $${trade.valueUsd.toFixed(2)} dropped: ` +
          `liquidity cap ($${maxNotionalUsd.toFixed(2)}) would shrink it below ` +
          `the $${STRATEGY.minTradeUsd} dust threshold`,
      );
      continue;
    }
    if (sizedTrade.liquidityCapped) {
      cappedCount += 1;
      notes.push(
        `${trade.symbol} ${trade.side} scaled $${trade.valueUsd.toFixed(2)} -> ` +
          `$${maxNotionalUsd.toFixed(2)} (<=${maxImpactPct}% price impact cap)`,
      );
    }
    sized.push(sizedTrade);
  }
  return {
    trades: sized,
    notes,
    cappedCount,
    maxNotionalUsd,
    poolAvailable: true,
  };
}
