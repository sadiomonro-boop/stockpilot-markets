// Paper-trading loop, end to end (Day 5, ETHGlobal Agentic Markets).
//
// One runnable cycle: market snapshot -> strategy v2 decision (signals,
// targets, rebalance plan, liquidity-aware sizing) -> paper fills at NAV
// -> TradeJournal v2 journal entries (built locally, NOT sent) -> state
// update + dashboard data.
//
//   npm run cycle
//
// The pure core, runCyclePure(), is fully deterministic: same state +
// same snapshot + same timestamp in -> byte-identical state, decision
// and journal entries out. No randomness, no clock, no network inside
// it. The runner (main) is the only part that touches the network: it
// builds one live market snapshot, then runs the pure core TWICE on
// cloned inputs as a determinism self-check before persisting anything.
//
// Paper trades only. NOTHING here sends a transaction: journal entries
// are built with buildJournalEntryV2 (pure, local) and recorded with
// journalStatus "skipped" until a wallet step the user approves sends
// them (see EXECUTION-PLAN.md). The cycle state lives in
// agent/cycle-state.json — the event repo's own cycle state, separate
// from the live StockPilot daily cycle, which this entry never touches.
//
// Null-pool fallback: when the snapshot pool is null (every Sepolia RPC
// failed), sizeTrades falls back to the v1 fixed-size rule and returns
// a warning; the cycle logs that warning, keeps trading, and never
// crashes. The pool price is execution/sizing input only, NEVER an
// oracle for the stock prices (those come from the Chainlink NAV quotes
// in the snapshot).

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { writeFileSync } from "node:fs";
import { buildMarketSnapshot } from "./market-data.js";
import type { MarketSnapshot } from "./market-data.js";
import { computeTargets, planRebalance, scoreSymbol } from "./strategy.js";
import { sizeTrades } from "./sizing.js";
import {
  applyTrade,
  emptyPortfolio,
  portfolioValue,
  positionValue,
} from "./portfolio.js";
import { buildJournalEntryV2, readDeployment } from "./journal.js";
import type { JournalEntryV2 } from "./journal.js";
import { loadState, saveState } from "./state.js";
import { buildDashboardData } from "./dashboard-data.js";
import { SEPOLIA_EXPLORER, UNIVERSE } from "./config.js";
import type { AgentState, Decision, ExecutedTrade } from "./types.js";

const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/src
const AGENT_DIR = join(HERE, "..", "..");
const ROOT = join(AGENT_DIR, "..");
const CYCLE_STATE_PATH = join(AGENT_DIR, "cycle-state.json");
const CYCLE_DATA_DIR = join(AGENT_DIR, "data");
const DEPLOYMENT_PATH = join(ROOT, "contracts", "deployment-sepolia.json");
const DASHBOARD_STATE_PATH = join(ROOT, "dashboard", "state.json");

export interface CycleResult {
  /** The updated state (already including this cycle's history entry,
   *  decision and trades). The caller owns persisting it. */
  state: AgentState;
  decision: Decision;
  /** v2 journal entries for this cycle's executed trades — built locally
   *  with buildJournalEntryV2, NOT sent on-chain. */
  journalEntries: JournalEntryV2[];
  /** Sizing notes (cap hits, dust drops, or the null-pool warning). */
  sizingNotes: string[];
  /** Snapshot warnings carried into the decision notes. */
  snapshotWarnings: string[];
  /** True when the pool was null and the v1 fallback applied. */
  poolFallback: boolean;
  /** Liquidity cap notional in USD, or null when no pool was available. */
  maxNotionalUsd: number | null;
}

/** One full paper-trading cycle over an explicit state + snapshot.
 *  Pure and deterministic: it mutates a deep clone of `state` (the
 *  caller's object is never touched) and returns the new state, the
 *  decision, and the locally-built v2 journal entries. */
export function runCyclePure(
  state: AgentState,
  snapshot: MarketSnapshot,
  at: string,
): CycleResult {
  // Deep clone so the input state is untouched (determinism + testability).
  const next: AgentState = JSON.parse(JSON.stringify(state)) as AgentState;
  const cycle = next.cyclesRun + 1;
  const notes: string[] = [];
  const sizingNotes: string[] = [];

  // 1. Prices: only symbols with a NAV quote this cycle are priced.
  const prices: Record<string, number> = {};
  for (const q of snapshot.stocks) {
    if (q.priceUsd !== null && q.priceUsd > 0) prices[q.symbol] = q.priceUsd;
  }
  const priced = UNIVERSE.map((u) => u.symbol).filter((s) => prices[s] !== undefined);
  for (const q of snapshot.stocks) {
    if (q.priceUsd === null) {
      notes.push(`${q.symbol}: no price (Chainlink + API both missing) — held, not traded`);
    }
  }
  if (priced.length === 0) {
    // Nothing priced: record the empty cycle (history + decision with
    // zero trades) so the run is still auditable, and stop here.
    next.history.push({ cycle, at, prices });
    if (next.history.length > 60) next.history = next.history.slice(-60);
    next.cyclesRun = cycle;
    const decision: Decision = {
      cycle,
      at,
      portfolioValueUsd: portfolioValue(
        { cashUsd: next.cashUsd, positions: next.positions, startCapitalUsd: next.startCapitalUsd },
        prices,
      ),
      cashUsd: next.cashUsd,
      signals: [],
      targets: [],
      trades: [],
      notes: [...snapshot.warnings, "no prices at all this cycle — nothing traded"],
    };
    next.decisions.push(decision);
    return {
      state: next,
      decision,
      journalEntries: [],
      sizingNotes,
      snapshotWarnings: snapshot.warnings,
      poolFallback: snapshot.pool === null,
      maxNotionalUsd: null,
    };
  }

  // 2. Snapshot history (momentum needs past closes; cycle 1 warms up).
  next.history.push({ cycle, at, prices });
  if (next.history.length > 60) next.history = next.history.slice(-60);

  // 3. Signals from history.
  const signals = priced.map((symbol) => {
    const closes = next.history
      .map((h) => h.prices[symbol])
      .filter((p): p is number => typeof p === "number" && p > 0);
    const quote = snapshot.stocks.find((q) => q.symbol === symbol)!;
    return scoreSymbol(symbol, closes, prices[symbol], quote.source);
  });

  // 4. Targets + rebalance plan.
  const portfolio = emptyPortfolio(next.startCapitalUsd);
  portfolio.cashUsd = next.cashUsd;
  portfolio.positions = next.positions;
  const value = portfolioValue(portfolio, prices);
  const currentValues = positionValue(portfolio, prices);
  const targets = computeTargets(signals, currentValues, value);
  const isInitial =
    Object.keys(next.positions).length === 0 && next.cyclesRun === 0;
  const { trades: planned, notes: planNotes } = planRebalance(
    targets,
    prices,
    value,
    isInitial,
  );
  notes.push(...planNotes);
  if (isInitial) notes.push("initial allocation: turnover cap does not apply on cycle 1");

  // 5. Strategy v2: liquidity-aware sizing against the live pool.
  //    Null pool -> v1 fixed-size fallback + warning (never crashes).
  const sized = sizeTrades(planned, snapshot.pool);
  sizingNotes.push(...sized.notes);
  notes.push(...sized.notes);

  // 6. Paper fills at NAV.
  const executed: ExecutedTrade[] = [];
  for (const t of sized.trades) {
    const ex = applyTrade(portfolio, t, at, cycle);
    if (ex) executed.push(ex);
  }

  // 7. Journal entries (v2 format) — built locally, NOT sent. The
  //    executed trades keep journalStatus "skipped" until a future,
  //    user-approved wallet step records them on-chain.
  const journalEntries = executed.map((ex) => buildJournalEntryV2(ex));
  if (executed.length > 0) {
    notes.push(
      `journal: ${executed.length} v2 ${executed.length === 1 ? "entry" : "entries"} ` +
        "built locally ([stockpilotmarkets.eth] reason prefix) — NOT sent on-chain; " +
        "no wallet step in this cycle",
    );
  }

  // 8. Persist into the cloned state.
  next.cashUsd = portfolio.cashUsd;
  next.positions = portfolio.positions;
  next.cyclesRun = cycle;
  const decision: Decision = {
    cycle,
    at,
    portfolioValueUsd: portfolioValue(portfolio, prices),
    cashUsd: portfolio.cashUsd,
    signals,
    targets,
    trades: executed,
    notes: [...snapshot.warnings, ...notes],
  };
  next.decisions.push(decision);
  next.trades.push(...executed);

  return {
    state: next,
    decision,
    journalEntries,
    sizingNotes,
    snapshotWarnings: snapshot.warnings,
    poolFallback: !sized.poolAvailable,
    maxNotionalUsd: sized.maxNotionalUsd,
  };
}

/** JSON with BigInt support (journal entries carry bigint amounts). */
export function stringifyWithBigint(value: unknown): string {
  return JSON.stringify(value, (_k, v) =>
    typeof v === "bigint" ? `bigint:${v.toString()}` : v,
  );
}

function fmtUsd(x: number): string {
  return `$${x.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Runner: `npm run cycle` — live snapshot, determinism self-check,
 *  pure cycle, persist state + dashboard data + cycle record. */
async function main(): Promise<void> {
  const state = loadState(CYCLE_STATE_PATH);
  const cycle = state.cyclesRun + 1;
  console.log(`\n=== StockPilot Markets cycle ${cycle} (Day 5 loop) ===\n`);

  const snapshot = await buildMarketSnapshot();
  const at = snapshot.generatedAt;
  console.log(
    `Snapshot ${at}: pool ${snapshot.pool ? `${snapshot.pool.address} ${snapshot.pool.priceUsdcPerWeth.toFixed(2)} USDC/WETH (fee ${snapshot.pool.fee}, block ${snapshot.pool.blockNumber})` : "NULL (fallback)"} | ` +
      `${snapshot.stocks.filter((s) => s.priceUsd !== null).length}/10 NAV quotes | warnings: ${snapshot.warnings.length}`,
  );
  for (const w of snapshot.warnings) console.log(`  warning: ${w}`);

  // Determinism self-check: run the pure core twice on cloned inputs;
  // the outputs must be byte-identical before anything is persisted.
  const runA = runCyclePure(state, snapshot, at);
  const runB = runCyclePure(state, snapshot, at);
  const deterministic =
    stringifyWithBigint(runA) === stringifyWithBigint(runB);
  console.log(`Determinism self-check (pure core run twice): ${deterministic ? "PASS" : "FAIL"}`);
  if (!deterministic) {
    console.error("Non-deterministic cycle — refusing to persist.");
    process.exit(1);
  }

  const result = runA;
  const { decision } = result;
  console.log(
    `Cycle ${cycle}: ${decision.trades.length} trade(s) executed, ` +
      `portfolio ${fmtUsd(decision.portfolioValueUsd)}, cash ${fmtUsd(decision.cashUsd)}` +
      (result.poolFallback ? " | POOL FALLBACK (v1 fixed-size rule)" : ` | liquidity cap $${result.maxNotionalUsd?.toFixed(2)}`),
  );
  for (const t of decision.trades) {
    console.log(`  ${t.side} ${t.tokens.toFixed(6)} ${t.symbol} @ ${fmtUsd(t.price)} = ${fmtUsd(t.valueUsd)}`);
    console.log(`      ${t.reason}`);
  }
  for (const n of result.sizingNotes) console.log(`  sizing: ${n}`);

  // Persist: cycle state, cycle record, dashboard data.
  saveState(CYCLE_STATE_PATH, result.state);
  const deployment = readDeployment(DEPLOYMENT_PATH);
  const record = {
    cycle,
    at,
    deterministic,
    snapshot,
    decision,
    journalEntries: result.journalEntries.map((e) => ({
      ...e,
      amount: e.amount.toString(),
      price: e.price.toString(),
    })),
    poolFallback: result.poolFallback,
    maxNotionalUsd: result.maxNotionalUsd,
  };
  writeFileSync(
    join(CYCLE_DATA_DIR, `cycle-${cycle}.json`),
    JSON.stringify(record, null, 2),
    "utf8",
  );
  const dashboardData = buildDashboardData(result.state, snapshot, {
    journalAddress: deployment?.address ?? null,
    explorer: SEPOLIA_EXPLORER,
    // Pass the cap explicitly: parsing it back out of the decision
    // notes fails on cycles where no trade hit the cap (e.g. cycle 2,
    // where the turnover cap bound instead of the liquidity cap).
    liquidityCapUsd: result.maxNotionalUsd,
  });
  writeFileSync(
    DASHBOARD_STATE_PATH,
    JSON.stringify(dashboardData, null, 2),
    "utf8",
  );
  console.log(`\nState: agent/cycle-state.json | Record: agent/data/cycle-${cycle}.json`);
  console.log(`Dashboard data: dashboard/state.json (${result.journalEntries.length} journal entries built, 0 sent)`);
}

const isMain =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error("CYCLE FATAL:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
