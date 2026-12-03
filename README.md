# StockPilot Markets — research-to-portfolio agent for onchain markets

> **ETHGlobal Agentic Markets entry (3–10 Dec 2026, Continuity Track).**
> Extends the live [StockPilot](https://github.com/sadiomonro-boop/stockpilot-agent)
> paper-trading agent with a Uniswap testnet execution layer, an ENS agent
> identity, and a live demo dashboard. **Paper trading only — no real money,
> no mainnet trading, no token launched.** See [FEASIBILITY.md](FEASIBILITY.md)
> and [ARCHITECTURE.md](ARCHITECTURE.md).
>
> Original StockPilot entry (Base Stocks Maxxing — Agentic Stock Finance):
> research notes in [RESEARCH.md](RESEARCH.md).
>
> **Status — Day 2 verified (3 Dec 2026):** agent tests **37/37 pass**;
> live market snapshot runs (`npm run snapshot`): Uniswap v3 WETH/USDC
> 0.3% pool on Base Sepolia (4,125.07 USDC/WETH at block 66706904) +
> 10/10 Chainlink NAV stock quotes. Full evidence:
> [FEASIBILITY.md](FEASIBILITY.md) · design: [ARCHITECTURE.md](ARCHITECTURE.md).
> TradeJournal (Base Sepolia):
> [`0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4`](https://sepolia.basescan.org/address/0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4).
> No swap has been executed yet — none is claimed.

## What is new in this event (vs StockPilot)

StockPilot existed before this event (built 15 Nov 2026 for the Base Stocks
Maxxing — Agentic Stock Finance track): a deterministic, rules-based
paper-trading agent for Coinbase tokenized stocks, reading the Coinbase API
+ Chainlink NAV feeds, rebalancing a virtual $10,000 portfolio, and logging
every paper trade on-chain in `TradeJournal` on Base Sepolia. That prior
work is the base this repo was seeded from — see the git history before
3 Dec 2026.

Everything below was built **during ETHGlobal Agentic Markets (3–10 Dec
2026)** for this entry, and is what the event judges should weigh:

- **Day 1 — 3 Dec 2026:** event repo created; Uniswap (`@uniswap/sdk-core`,
  `@uniswap/v3-sdk`, `@uniswap/universal-router-sdk`), ENS (viem built-in),
  and Hedera (`@hashgraph/sdk`) SDKs installed and smoke-tested;
  **Uniswap-on-Sepolia feasibility confirmed on-chain** (v3 WETH/USDC pools
  exist at all four fee tiers; v4 pools unusable; 0/10 B20 stock contracts
  on Sepolia) — evidence: [FEASIBILITY.md](FEASIBILITY.md); design:
  [ARCHITECTURE.md](ARCHITECTURE.md).
- **Day 2 — 3 Dec 2026:** market-data layer (`agent/src/market-data.ts` +
  `npm run snapshot`): one JSON market snapshot combining live Uniswap v3
  pool reads (deepest pool first, factory lookup with recorded-address
  fallback) with the 10 Chainlink NAV stock quotes, plus price-impact
  estimates ($100 / $1,000 notionals); latent `SEPOLIA_CHAIN_ID` bug fixed
  (11155111 → 84532); [FEEDBACK.md](FEEDBACK.md) for the Uniswap Developer
  Feedback Form; tests grew 29 → **37/37 pass**.

# StockPilot — research-to-portfolio agent for tokenized stocks

**Entry for the Base Stocks Maxxing — Agentic Stock Finance track ($20,000 pool).**
Deadline: 5 Dec 2026 23:59 UTC. Research notes: [RESEARCH.md](RESEARCH.md).

StockPilot is a deterministic, rules-based agent that tracks market
narratives, conducts research, and manages a portfolio of Coinbase
tokenized stocks (B20) on Base — on paper. It reads live data, scores
each stock, rebalances to target weights under risk caps, logs every
decision with its reasons, and mirrors every paper trade on-chain in a
`TradeJournal` contract on Base Sepolia (testnet) as a verifiable audit
trail.

## What it does

1. **Data** — Coinbase Tokenized Stocks API (358 stocks, no key,
   paginated) + Chainlink total-return NAV feeds on Base mainnet for the
   10 majors (AAPL, AMZN, GOOGL, META, MSFT, MSTR, NVDA, SNDK, SPCX,
   TSLA). Public Base RPCs are flaky, so the agent tries several RPCs
   and falls back to the REST API `nav_price` when on-chain reads fail.
2. **Strategy (deterministic, explainable)** — momentum over 3 cycles
   (clipped ±25%) with a trend filter (never overweight a name below
   its moving average); equal base weights tilted by score; max 20%
   per position, max 25% turnover per cycle, 5% cash reserve. The
   first cycle has no history, so it says so and starts with an
   equal-weight allocation; momentum tilts begin as history accrues.
3. **Paper trading** — virtual $10,000 USDC starting capital, fills at
   NAV, no fees, no slippage, no leverage, no shorting.
4. **Audit trail** — each paper trade is recorded on-chain via
   `TradeJournal.recordTrade(symbol, side, amount, price, reasonHash)`
   on Base Sepolia, emitting an event per trade.
5. **Dashboard** — static page (`dashboard/`) rendering portfolio
   value, positions, PnL, trade history with Sepolia explorer links,
   and the agent's latest reasoning.

## Run it

```bash
cd agent
npm install
npm test            # strategy + portfolio unit tests, API parsing (live)
npm run agent:once  # one full cycle: fetch -> decide -> trade -> journal
npm run agent:report
```

The journal write needs a deployed contract and a key:

```bash
# Deploy (testnet only; key via env, never committed):
DEPLOYER_KEY=0x... ./script/deploy-sepolia.sh
# Then run a cycle with journaling:
TRADE_JOURNAL_KEY=0x... npm run agent:once
```

Without a key/address the journal step is skipped and the paper trades
still run locally. View the dashboard with any static server:

```bash
cd dashboard && python3 -m http.server 8000
# open http://localhost:8000
```

## Contracts

- `contracts/TradeJournal.sol` — owner-only `recordTrade`, `TradeRecorded`
  event, `getTrade(id)`. Tests: `forge test` (9 tests).
- Deployment (Base Sepolia): see `contracts/deployment-sepolia.json`
  after running the deploy script.

## Honest disclaimers

- **Paper trading only.** No real money, no mainnet trading, no token
  launched, no custody. The agent never touches real stocks or funds.
- **Not investment advice.** The strategy is a simple momentum/rebalance
  ruleset for a hackathon demo; it is not a recommendation to buy or
  sell anything.
- **Not available to US users.** This is a personal paper-trading agent
  for one non-US user; there is no US-user onboarding and nothing here
  enables trading for US users.
- Tokenized-stock prices come from Coinbase's API and Chainlink feeds;
  most of the 358 tokens have no NAV feed and no supply yet (thin early
  market). The agent only trades the 10 majors with live NAV.
- Past paper performance says nothing about future results.
