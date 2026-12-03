// Dashboard data builder (Day 5, ETHGlobal Agentic Markets).
//
// Pure function: agent state + latest market snapshot -> the JSON the
// static dashboard renders. No network, no clock except the caller's
// `updatedAt` (pass it in for determinism in tests; the cycle runner
// passes the snapshot's generatedAt).
//
// The object keeps every field the pre-Day-5 dashboard read
// (startCapitalUsd, cashUsd, positions, cyclesRun, lastDecision,
// recentDecisions, recentTrades, priceHistory, quotes, universe,
// journalAddress, explorer) and ADDS the Day-5 sections a judge needs
// without running anything:
//   - agentIdentity: planned ENS name + wallet + strategy hash
//     (status "planned" until the name is registered — never claimed
//     otherwise; see ENS-IDENTITY.md),
//   - marketSnapshot: the latest pool read (address, fee, tick, price,
//     block, RPC), the $100/$1,000 price-impact estimates, the 10 NAV
//     quotes, and any snapshot warnings (incl. the null-pool fallback),
//   - tradeJournalLinks: one Basescan link per recorded trade (only
//     when the trade actually has a journalTx; otherwise the status
//     string — never a fake link),
//   - liquidityCap: the max notional the sizing cap allowed this cycle
//     (from the last decision's sizing notes when present, else null).

import { agentIdentity, computeStrategyHash } from "./identity.js";
import type { MarketSnapshot } from "./market-data.js";
import { dashboardSnapshot } from "./state.js";
import type { AgentState } from "./types.js";

export interface DashboardTradeLink {
  symbol: string;
  side: "BUY" | "SELL";
  cycle: number;
  at: string;
  journalStatus: string;
  /** Basescan tx URL, or null when the trade has no on-chain tx yet. */
  journalTxUrl: string | null;
}

export interface DashboardData {
  updatedAt: string;
  startCapitalUsd: number;
  cashUsd: number;
  positions: AgentState["positions"];
  cyclesRun: number;
  lastDecision: AgentState["decisions"][number] | null;
  recentDecisions: AgentState["decisions"];
  recentTrades: AgentState["trades"];
  priceHistory: AgentState["history"];
  quotes: { symbol: string; price: number | null; source: string }[];
  universe: string[];
  journalAddress: `0x${string}` | null;
  explorer: string;
  agentIdentity: ReturnType<typeof agentIdentity> & { strategyHash: `0x${string}` };
  marketSnapshot: {
    generatedAt: string;
    pool: MarketSnapshot["pool"];
    priceImpact: MarketSnapshot["priceImpact"];
    stocks: MarketSnapshot["stocks"];
    baseBlockNumber: string | null;
    warnings: string[];
    poolAvailable: boolean;
  } | null;
  tradeJournalLinks: DashboardTradeLink[];
  /** Max trade notional (USD) the liquidity cap allowed on the latest
   *  snapshot's pool, or null when the pool was unavailable. */
  liquidityCapUsd: number | null;
}

/** Build the dashboard JSON from state + snapshot. `snapshot` may be
 *  null (e.g. no snapshot has been built yet) — then marketSnapshot is
 *  null and the dashboard shows the "no snapshot yet" state. */
export function buildDashboardData(
  state: AgentState,
  snapshot: MarketSnapshot | null,
  opts: {
    journalAddress?: `0x${string}` | null;
    explorer?: string;
    updatedAt?: string;
    /** Liquidity cap notional from the cycle that produced this data. */
    liquidityCapUsd?: number | null;
    quotes?: { symbol: string; price: number | null; source: string }[];
    universe?: string[];
  } = {},
): DashboardData {
  const base = dashboardSnapshot(state, {
    journalAddress: opts.journalAddress ?? null,
    explorer: opts.explorer ?? "https://sepolia.basescan.org",
    quotes:
      opts.quotes ??
      (snapshot
        ? snapshot.stocks.map((s) => ({ symbol: s.symbol, price: s.priceUsd, source: s.source }))
        : []),
    universe:
      opts.universe ??
      (snapshot ? snapshot.stocks.map((s) => s.symbol) : []),
  }) as Record<string, unknown>;

  const explorer = (opts.explorer ?? "https://sepolia.basescan.org") as string;
  const trades = (state.trades ?? []).slice(-20).reverse();
  const tradeJournalLinks: DashboardTradeLink[] = trades.map((t) => ({
    symbol: t.symbol,
    side: t.side,
    cycle: t.cycle,
    at: t.at,
    journalStatus: t.journalStatus,
    journalTxUrl: t.journalTx ? `${explorer}/tx/${t.journalTx}` : null,
  }));

  // Liquidity cap: explicit value wins; otherwise parse it out of the
  // last decision's sizing notes ("capped at $X for <=1% price impact"
  // or the "$X" in a "scaled $A -> $B" note); null when unknowable.
  let liquidityCapUsd: number | null = opts.liquidityCapUsd ?? null;
  if (liquidityCapUsd === null) {
    const last = state.decisions[state.decisions.length - 1];
    if (last) {
      for (const note of last.notes) {
        const m = note.match(/capped at \$([\d,]+\.\d{2})/);
        if (m) {
          liquidityCapUsd = Number(m[1].replace(/,/g, ""));
          break;
        }
        const m2 = note.match(/scaled \$[\d,]+\.\d{2} -> \$([\d,]+\.\d{2})/);
        if (m2) {
          liquidityCapUsd = Number(m2[1].replace(/,/g, ""));
          break;
        }
      }
    }
  }

  return {
    updatedAt: opts.updatedAt ?? snapshot?.generatedAt ?? (base.updatedAt as string),
    startCapitalUsd: base.startCapitalUsd as number,
    cashUsd: base.cashUsd as number,
    positions: base.positions as AgentState["positions"],
    cyclesRun: base.cyclesRun as number,
    lastDecision: base.lastDecision as DashboardData["lastDecision"],
    recentDecisions: base.recentDecisions as DashboardData["recentDecisions"],
    recentTrades: base.recentTrades as DashboardData["recentTrades"],
    priceHistory: base.priceHistory as DashboardData["priceHistory"],
    quotes: base.quotes as DashboardData["quotes"],
    universe: base.universe as string[],
    journalAddress: (base.journalAddress as `0x${string}` | null) ?? null,
    explorer,
    agentIdentity: { ...agentIdentity(), strategyHash: computeStrategyHash() },
    marketSnapshot: snapshot
      ? {
          generatedAt: snapshot.generatedAt,
          pool: snapshot.pool,
          priceImpact: snapshot.priceImpact,
          stocks: snapshot.stocks,
          baseBlockNumber: snapshot.baseBlockNumber,
          warnings: snapshot.warnings,
          poolAvailable: snapshot.pool !== null,
        }
      : null,
    tradeJournalLinks,
    liquidityCapUsd,
  };
}
