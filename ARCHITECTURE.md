# Architecture — StockPilot Markets

**Scope:** [SCOPE.md](../SCOPE.md) (frozen 3 Dec 2026) ·
**Feasibility evidence:** [FEASIBILITY.md](FEASIBILITY.md) ·
**Base:** live StockPilot agent (daily since 15 Nov 2026, virtual $10,000,
TradeJournal on Base Sepolia `0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4`).

One sentence: a deterministic rules-based agent researches tokenized
stocks, sizes every trade from live Uniswap liquidity, paper-trades the
stocks, proves the execution path with real WETH/USDC testnet swaps, and
writes everything to two public audit trails.

## Data flow

```
Coinbase tokenized-stocks API (358 symbols, no key)
        │  + Chainlink NAV feeds on Base mainnet (10 majors, 8 dp)
        ▼
┌────────────────── MARKET SNAPSHOT (Day 2) ──────────────────┐
│  per symbol: NAV price · momentum/trend inputs               │
│  per pool:   v3 WETH/USDC 0.3% pool liquidity, tick,         │
│              price impact for a candidate size               │
└──────────────────────────────┬──────────────────────────────┘
                               ▼
┌────────────────── STRATEGY v2 (Day 3) ─────────────────────┐
│  deterministic, no discretion: momentum (clipped ±25%) +     │
│  trend filter → target weights (≤20%/name, ≤25% turnover,    │
│  5% cash reserve) → LIQUIDITY CAP: a trade is sized down to  │
│  what the live pool absorbs at ≤X% price impact               │
└──────────────────────────────┬──────────────────────────────┘
                               ▼
        ┌──────────────────────┴──────────────────────┐
        ▼                                             ▼
┌─ PAPER LEG (stocks) ──────────┐   ┌─ REAL LEG (proof, Day 5) ───┐
│ fills simulated at NAV        │   │ real WETH/USDC swap on v3   │
│ no funds move, ever           │   │ 0.3% pool, Base Sepolia     │
│                               │   │ testnet funds only; receipt │
│                               │   │ published, never a stock    │
└───────────────┬───────────────┘   └───────────────┬───────────────┘
                ▼                                   ▼
┌──────────────────────────────────────────────────────────────────┐
│ JOURNAL (on-chain, Base Sepolia)                                 │
│ TradeJournal.recordTrade(symbol, side, amount, price, reasonHash)│
│ v2 adds: pool + quote reference that sized the trade             │
│ every entry attributable to the agent's ENS name (Day 4)         │
└───────────────┬──────────────────────────────────────────────────┘
                ▼
┌──────────────────────────────────────────────────────────────────┐
│ HEDERA MIRROR (stretch, Day 6 — drops cleanly)                   │
│ trade log appended to a Hedera Consensus Service topic as a      │
│ second, independent timestamped audit trail                      │
└──────────────────────────────────────────────────────────────────┘
                ▼
┌──────────────────────────────────────────────────────────────────┐
│ DASHBOARD (static, deployed Day 5)                               │
│ portfolio · positions · trades · journal links · swap receipt ·  │
│ pool snapshot that sized each trade                              │
└──────────────────────────────────────────────────────────────────┘
```

## Modules (all in this repo)

| Module | Location | Status |
| --- | --- | --- |
| Research + data (`data.ts`, `config.ts`) | `agent/src/` | live from base; Day 2 adds pool reads |
| Strategy (`strategy.ts`, `portfolio.ts`) | `agent/src/` | live from base; Day 3 adds liquidity cap |
| Journal (`journal.ts`) | `agent/src/` | live from base; Day 4 adds ENS reference |
| Market snapshot (new) | `agent/src/market.ts` | Day 2 |
| Execution proof (new) | `agent/src/execute.ts` | Day 5 (first and only sends) |
| ENS identity (new) | `agent/src/identity.ts` | Day 4 (registration needs user approval) |
| HCS mirror (new) | `agent/src/hcs.ts` | Day 6, stretch |
| Contracts (`TradeJournal.sol`) | `contracts/` | live from base; v2 entry fields Day 4 |
| Dashboard (static) | `dashboard/` | live from base; Day 5 redeploy with new panels |
| Day-1 smoke + feasibility checks | `agent/src/smoke-day1.ts` | done — see FEASIBILITY.md |

## What runs on-chain vs off-chain

| | On-chain (Base Sepolia) | Off-chain (Node/TypeScript) |
| --- | --- | --- |
| Reads | TradeJournal entries · v3 factory/`slot0`/`liquidity` · v4 StateView · ERC-20 `symbol`/`decimals` | Coinbase API · Chainlink NAV via Base mainnet RPCs |
| Writes | `recordTrade` per paper trade (live since 15 Nov) · ≥1 real WETH/USDC swap (Day 5) | everything else: research, scoring, sizing, dashboard build |
| Identity | ENS name + text records (Day 4, paid — user approval first) | name resolution via viem ENS actions |
| Audit mirror | — | HCS topic appends (Hedera testnet, Day 6) |

## Testnet vs paper split (the honest line)

| Trade | Venue | Funds | Evidence |
| --- | --- | --- | --- |
| Tokenized stocks (AAPLc … TSLAc) | paper only — no B20 contracts exist on Base Sepolia ([proof](FEASIBILITY.md#3-tokenized-stocks--no-contracts-on-base-sepolia-as-expected)) | virtual $10,000 USDC | Chainlink NAV quote + TradeJournal entry |
| WETH/USDC execution proof | real Uniswap v3 0.3% pool on Base Sepolia | testnet ETH/USDC only | swap receipt + Basescan link |
| Everything else | — | no real money anywhere | repo + dashboard + video |

**Rules that do not change this week:** paper trading only; no mainnet
trading; no token launched; no custody; no wallet is ever connected or
linked without the user being told first; no paid step without the user's
explicit approval; no claim of a swap, pool, or integration that did not
actually run.
