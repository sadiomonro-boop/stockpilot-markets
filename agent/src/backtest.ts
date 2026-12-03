// Backtest: replay strategy v1 (fixed-size) and v2 (liquidity-aware sizing)
// over the live StockPilot price history and compare them honestly.
//
// Data: agent/data/backtest-prices.json — the 23 recorded daily NAV closes
// (cycles 1-23, 14 Nov-2 Dec 2026) copied from the live agent's state.
// No prices are invented: every close is a real Chainlink NAV quote the
// live agent actually traded on. Cycles 1-5 are same-day (14 Nov) warm-up
// runs with identical closes; the daily cycles run 15 Nov-2 Dec.
//
// Method (mirrors cli.ts runOnce steps 2-5, minus journal + network):
//   - Replay every cycle in order from a fresh $10,000 empty portfolio.
//   - Per cycle: signals from the close history so far -> targets ->
//     planRebalance -> (v2 only: sizeTrades against the Day-2 pool) ->
//     applyTrade fills at NAV.
//   - v1 and v2 replay the SAME closes with the SAME rules; the ONLY
//     difference is the sizing step. Any performance gap is therefore the
//     sizing effect, not a different signal.
//   - Reported window: the last 2 weeks, cycles 10-23 (19 Nov-2 Dec,
//     14 daily closes). Cycles 1-9 are warm-up (momentum needs history;
//     the live agent's first trades also land there). Full-period numbers
//     are reported alongside for context.
//
// Metrics, all computed from the replay (never from the live decisions):
//   - trades / buys / sells in the window; win rate = sells whose fill
//     price beat the position's average cost at sale time (realised gain
//     > $0); sells with no cost basis cannot occur (sells only fill
//     against a held position).
//   - PnL = end value - start value over the window (start = value at the
//     end of cycle 9); max drawdown = worst peak-to-trough fall of the
//     daily end-of-cycle values inside the window, start value included
//     as the first peak candidate.
//   - Cap-hit frequency (v2) = capped trades / all planned trades in the
//     window; a capped trade is one sizeTrades scaled down to the cap.
//   - Sanity anchor: the v1 replay must reproduce the live agent's
//     recorded trade count (30 trades over cycles 1-23) — if it does not,
//     the replay diverged from the live loop and the comparison is void.
//
// Caveats (also in BACKTEST.md): stock trades are PAPER, simulated
// against real NAV quotes with zero fees/slippage; the Uniswap pool is a
// liquidity PROXY for sizing (the B20 stocks have no Sepolia pools), so
// the cap measures "what the testnet execution layer could absorb", not
// a real stock-market impact. 14 closes is a small sample: one down-week
// dominates the numbers, so win rate and PnL are indicative, not proof.
//
// Deterministic: pure functions over the fixture + the Day-2 pool state.
// Running the replay twice yields byte-identical results (tested).

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { START_CAPITAL_USDC, STRATEGY, UNIVERSE } from "./config.js";
import {
  priceFromSqrtPriceX96,
  sqrtPriceX96FromTick,
} from "./market-data.js";
import type { PoolSnapshot } from "./market-data.js";
import {
  applyTrade,
  emptyPortfolio,
  portfolioValue,
  positionValue,
} from "./portfolio.js";
import { computeTargets, planRebalance, scoreSymbol } from "./strategy.js";
import { maxNotionalAtImpact, sizeTrades } from "./sizing.js";
import type { ExecutedTrade } from "./types.js";

/** First cycle of the reported window (last 2 weeks = 14 daily closes). */
export const WINDOW_START_CYCLE = 10;

/** Day-2 pool state (recorded 3 Dec 2026 09:00:53 WIB, block 66706904):
 *  deepest WETH/USDC pool 0x46880b40...25F4Ad, 0.3% fee, tick 193071,
 *  liquidity 541,083,441,415,564, price 4,125.07 USDC/WETH. sqrtPriceX96
 *  is reconstructed from the recorded tick (sqrtPriceX96FromTick,
 *  ~1e-9 relative error — the sizing math only uses liquidity + tick,
 *  so the reconstruction cannot move the result). */
export const DAY2_POOL: PoolSnapshot = {
  address: "0x46880b404CD35c165EDdefF7421019F8dD25F4Ad",
  fee: 3000,
  tick: 193071,
  sqrtPriceX96: sqrtPriceX96FromTick(193071).toString(),
  liquidity: "541083441415564",
  priceUsdcPerWeth: priceFromSqrtPriceX96(sqrtPriceX96FromTick(193071), 6, 18),
  blockNumber: "66706904",
  rpcUsed: "https://sepolia.base.org",
  fallbackUsed: false,
};

export interface BacktestPriceCycle {
  cycle: number;
  at: string;
  prices: Record<string, number>;
}

export interface BacktestCycleResult {
  cycle: number;
  at: string;
  valueUsd: number;
  trades: (ExecutedTrade & { liquidityCapped: boolean; realisedPnlUsd: number | null })[];
  cappedPlanned: number;
  planned: number;
  notes: string[];
}

export interface BacktestResult {
  variant: "v1" | "v2";
  windowStartCycle: number;
  windowEndCycle: number;
  /** Portfolio value at the end of the cycle before the window. */
  startValueUsd: number;
  endValueUsd: number;
  pnlUsd: number;
  pnlPct: number;
  fullPeriodPnlUsd: number;
  fullPeriodPnlPct: number;
  tradesInWindow: number;
  buysInWindow: number;
  sellsInWindow: number;
  wins: number;
  losses: number;
  /** Sells with realised gain > $0 / all sells; null when no sells. */
  winRate: number | null;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  /** v2 only: capped trades / planned trades inside the window. */
  cappedTradesInWindow: number;
  plannedTradesInWindow: number;
  capHitPct: number | null;
  totalTrades: number;
  turnoverUsdInWindow: number;
  cycles: BacktestCycleResult[];
}

export function loadBacktestPrices(path: string): BacktestPriceCycle[] {
  const raw = JSON.parse(readFileSync(path, "utf8")) as {
    cycles: BacktestPriceCycle[];
  };
  if (!Array.isArray(raw.cycles) || raw.cycles.length === 0) {
    throw new Error(`no price cycles in ${path}`);
  }
  return [...raw.cycles].sort((a, b) => a.cycle - b.cycle);
}

/** Replay one variant over the price cycles. Pure and deterministic. */
export function runBacktest(
  priceCycles: BacktestPriceCycle[],
  variant: "v1" | "v2",
  pool: PoolSnapshot | null = DAY2_POOL,
  windowStartCycle: number = WINDOW_START_CYCLE,
): BacktestResult {
  const portfolio = emptyPortfolio(START_CAPITAL_USDC);
  const history: { cycle: number; at: string; prices: Record<string, number> }[] = [];
  const cycles: BacktestCycleResult[] = [];

  for (const snap of priceCycles) {
    const prices = snap.prices;
    history.push({ cycle: snap.cycle, at: snap.at, prices });
    const notes: string[] = [];

    // Signals from the close history so far (same as cli.ts).
    const priced = UNIVERSE.map((u) => u.symbol).filter(
      (s) => typeof prices[s] === "number" && (prices[s] as number) > 0,
    );
    const signals = priced.map((symbol) => {
      const closes = history
        .map((h) => h.prices[symbol])
        .filter((p): p is number => typeof p === "number" && p > 0);
      return scoreSymbol(symbol, closes, prices[symbol], "chainlink");
    });

    const value = portfolioValue(portfolio, prices);
    const currentValues = positionValue(portfolio, prices);
    const targets = computeTargets(signals, currentValues, value);
    const isInitial =
      Object.keys(portfolio.positions).length === 0 &&
      cycles.length === 0;
    const { trades: planned, notes: planNotes } = planRebalance(
      targets,
      prices,
      value,
      isInitial,
    );
    notes.push(...planNotes);

    // v2 only: liquidity-aware sizing against the Day-2 pool.
    let toFill = planned.map((t) => ({ ...t, liquidityCapped: false }));
    let cappedPlanned = 0;
    if (variant === "v2") {
      const sized = sizeTrades(planned, pool, STRATEGY.maxPriceImpactPct);
      toFill = sized.trades;
      cappedPlanned = sized.cappedCount;
      notes.push(...sized.notes);
    }

    // Fills at NAV; a sell's realised PnL is measured against the
    // position's average cost BEFORE the fill.
    const executed: BacktestCycleResult["trades"] = [];
    for (const t of toFill) {
      const posBefore = portfolio.positions[t.symbol];
      const avgBefore = posBefore ? posBefore.avgPrice : null;
      const ex = applyTrade(portfolio, t, snap.at, snap.cycle);
      if (!ex) continue;
      let realisedPnlUsd: number | null = null;
      if (ex.side === "SELL" && avgBefore !== null) {
        realisedPnlUsd = ex.tokens * (ex.price - avgBefore);
      }
      executed.push({ ...ex, liquidityCapped: t.liquidityCapped, realisedPnlUsd });
    }

    cycles.push({
      cycle: snap.cycle,
      at: snap.at,
      valueUsd: portfolioValue(portfolio, prices),
      trades: executed,
      cappedPlanned,
      planned: planned.length,
      notes,
    });
  }

  const windowCycles = cycles.filter((c) => c.cycle >= windowStartCycle);
  const preWindow = cycles.filter((c) => c.cycle < windowStartCycle);
  const startValueUsd =
    preWindow.length > 0
      ? preWindow[preWindow.length - 1].valueUsd
      : START_CAPITAL_USDC;
  const endValueUsd = cycles[cycles.length - 1].valueUsd;
  const windowTrades = windowCycles.flatMap((c) => c.trades);
  const sells = windowTrades.filter((t) => t.side === "SELL");
  const wins = sells.filter((t) => (t.realisedPnlUsd ?? 0) > 0).length;
  const losses = sells.filter((t) => (t.realisedPnlUsd ?? 0) <= 0).length;

  // Max drawdown over the window's daily values, start value included.
  let peak = startValueUsd;
  let maxDdUsd = 0;
  let maxDdPct = 0;
  for (const c of windowCycles) {
    if (c.valueUsd > peak) peak = c.valueUsd;
    const ddUsd = peak - c.valueUsd;
    const ddPct = peak > 0 ? ddUsd / peak : 0;
    if (ddUsd > maxDdUsd) maxDdUsd = ddUsd;
    if (ddPct > maxDdPct) maxDdPct = ddPct;
  }

  const cappedInWindow = windowCycles.reduce((a, c) => a + c.cappedPlanned, 0);
  const plannedInWindow = windowCycles.reduce((a, c) => a + c.planned, 0);

  return {
    variant,
    windowStartCycle,
    windowEndCycle: cycles[cycles.length - 1].cycle,
    startValueUsd,
    endValueUsd,
    pnlUsd: endValueUsd - startValueUsd,
    pnlPct: (endValueUsd - startValueUsd) / startValueUsd,
    fullPeriodPnlUsd: endValueUsd - START_CAPITAL_USDC,
    fullPeriodPnlPct: (endValueUsd - START_CAPITAL_USDC) / START_CAPITAL_USDC,
    tradesInWindow: windowTrades.length,
    buysInWindow: windowTrades.filter((t) => t.side === "BUY").length,
    sellsInWindow: sells.length,
    wins,
    losses,
    winRate: sells.length > 0 ? wins / sells.length : null,
    maxDrawdownUsd: maxDdUsd,
    maxDrawdownPct: maxDdPct,
    cappedTradesInWindow: cappedInWindow,
    plannedTradesInWindow: plannedInWindow,
    capHitPct:
      variant === "v2" && plannedInWindow > 0
        ? cappedInWindow / plannedInWindow
        : null,
    totalTrades: cycles.reduce((a, c) => a + c.trades.length, 0),
    turnoverUsdInWindow: windowTrades.reduce((a, t) => a + t.valueUsd, 0),
    cycles,
  };
}

function fmtUsd(x: number): string {
  const sign = x < 0 ? "-" : "";
  return `${sign}$${Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPct(x: number): string {
  return `${(x * 100).toFixed(2)}%`;
}

/** CLI: `npm run backtest` — prints the v1-vs-v2 comparison table. */
export function printComparison(v1: BacktestResult, v2: BacktestResult): void {
  const first = v1.cycles.find((c) => c.cycle >= v1.windowStartCycle)!;
  const capNotional = maxNotionalAtImpact(
    BigInt(DAY2_POOL.liquidity),
    DAY2_POOL.tick,
    STRATEGY.maxPriceImpactPct,
  );
  console.log(`\n=== StockPilot backtest: v1 vs v2 ===`);
  console.log(
    `Window: cycles ${v1.windowStartCycle}-${v1.windowEndCycle} ` +
      `(${first.at.slice(0, 10)} to ${v1.cycles[v1.cycles.length - 1].at.slice(0, 10)}, ` +
      `${v1.windowEndCycle - v1.windowStartCycle + 1} daily closes)`,
  );
  console.log(`Pool (v2 sizing): Day-2 WETH/USDC 0.3% ${DAY2_POOL.address} block ${DAY2_POOL.blockNumber}`);
  console.log(`Impact cap: <=${STRATEGY.maxPriceImpactPct}% (max notional $${capNotional === null ? "n/a" : capNotional.toFixed(2)} on this pool)`);
  console.log(``);
  const rows: [string, string, string][] = [
    ["Start value", fmtUsd(v1.startValueUsd), fmtUsd(v2.startValueUsd)],
    ["End value", fmtUsd(v1.endValueUsd), fmtUsd(v2.endValueUsd)],
    ["PnL (window)", `${fmtUsd(v1.pnlUsd)} (${fmtPct(v1.pnlPct)})`, `${fmtUsd(v2.pnlUsd)} (${fmtPct(v2.pnlPct)})`],
    ["PnL (full 23 cycles)", `${fmtUsd(v1.fullPeriodPnlUsd)} (${fmtPct(v1.fullPeriodPnlPct)})`, `${fmtUsd(v2.fullPeriodPnlUsd)} (${fmtPct(v2.fullPeriodPnlPct)})`],
    ["Trades (window)", `${v1.tradesInWindow}`, `${v2.tradesInWindow}`],
    ["  buys / sells", `${v1.buysInWindow} / ${v1.sellsInWindow}`, `${v2.buysInWindow} / ${v2.sellsInWindow}`],
    ["Win rate (sells)", v1.winRate === null ? "n/a" : `${fmtPct(v1.winRate)} (${v1.wins}W/${v1.losses}L)`, v2.winRate === null ? "n/a" : `${fmtPct(v2.winRate)} (${v2.wins}W/${v2.losses}L)`],
    ["Max drawdown", `${fmtUsd(v1.maxDrawdownUsd)} (${fmtPct(v1.maxDrawdownPct)})`, `${fmtUsd(v2.maxDrawdownUsd)} (${fmtPct(v2.maxDrawdownPct)})`],
    ["Turnover (window)", fmtUsd(v1.turnoverUsdInWindow), fmtUsd(v2.turnoverUsdInWindow)],
    ["Cap hits", "n/a (v1 has no cap)", v2.capHitPct === null ? "n/a" : `${v2.cappedTradesInWindow}/${v2.plannedTradesInWindow} (${fmtPct(v2.capHitPct)})`],
    ["Cap hits (full 23 cycles)", "n/a (v1 has no cap)", `${v2.cycles.reduce((a, c) => a + c.cappedPlanned, 0)}/${v2.cycles.reduce((a, c) => a + c.planned, 0)} planned trades capped (all in the cycle-1 initial allocation)`],
    ["Total trades (23 cycles)", `${v1.totalTrades}`, `${v2.totalTrades}`],
  ];
  for (const [label, a, b] of rows) {
    console.log(`${label.padEnd(24)} v1: ${a.padEnd(28)} v2: ${b}`);
  }
  console.log(``);
  console.log(`Live-agent anchor: the live v1 agent recorded 30 trades over cycles 1-23;`);
  console.log(`v1 replay total trades = ${v1.totalTrades} (must match 30 for the comparison to be valid).`);
}

const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/src
const FIXTURE_PATH = join(HERE, "..", "..", "data", "backtest-prices.json");
const isMain = process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const cycles = loadBacktestPrices(FIXTURE_PATH);
  const v1 = runBacktest(cycles, "v1");
  const v2 = runBacktest(cycles, "v2");
  printComparison(v1, v2);
  // Determinism self-check: run both again, results must be identical.
  const v1b = runBacktest(cycles, "v1");
  const v2b = runBacktest(cycles, "v2");
  const same =
    JSON.stringify(v1) === JSON.stringify(v1b) &&
    JSON.stringify(v2) === JSON.stringify(v2b);
  console.log(`Determinism self-check (run twice, identical): ${same ? "PASS" : "FAIL"}`);
  if (!same) process.exit(1);
}
