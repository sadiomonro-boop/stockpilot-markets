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
> **Status — Day 7 (3 Dec 2026):** agent tests **119/119 pass**;
> the paper-trading loop runs end to end (`npm run cycle`, see below)
> with a determinism self-check; the live demo dashboard is deployed at
> **https://sadiomonro-boop.github.io/stockpilot-markets/**; the first
> real testnet swap is **executed and verified on-chain** (see below);
> the demo video (2 min 36 s, TTS narration, no camera) is ready for
> the submission form (`stockpilot-markets-demo.mp4`).
> The Hedera HCS mirror is **LIVE**: topic
> [`0.0.11709561`](https://hashscan.io/testnet/topic/0.0.11709561),
> **20/20** journal entries mirrored and verified on the mirror node
> (see [HEDERA-MIRROR.md](HEDERA-MIRROR.md)); a Hedera
> testnet DeFi action (1-HBAR → SAUCE on SaucerSwap V2) is **executed
> and verified on-chain** — see [HEDERA-DEFI-SWAP.md](HEDERA-DEFI-SWAP.md)
> (assessed first in [HEDERA-DEFI-ASSESSMENT.md](HEDERA-DEFI-ASSESSMENT.md)).
> Strategy v2
> (liquidity-aware sizing, ≤1% price-impact cap) backtested on the last
> 2 weeks of live StockPilot data — see [BACKTEST.md](BACKTEST.md):
> window PnL −$141.05 (−1.45%), win rate 9.09% (1W/10L), max drawdown
> 8.92%; the cap never bound a window trade (0/20, largest trade $237.82
> vs the $347.53 cap). ENS identity prepared (not registered):
> `stockpilotmarkets.eth` verified available, ~$8 USDC/year — see
> [ENS-IDENTITY.md](ENS-IDENTITY.md). Live market snapshot runs
> (`npm run snapshot`):
> Uniswap v3 WETH/USDC 0.3% pool on Base Sepolia (4,228.46 USDC/WETH at
> block 66714684) + 10/10 Chainlink NAV stock quotes. Full evidence:
> [FEASIBILITY.md](FEASIBILITY.md) · design: [ARCHITECTURE.md](ARCHITECTURE.md).
> TradeJournal (Base Sepolia):
> [`0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4`](https://sepolia.basescan.org/address/0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4).
>
> **Executed testnet swap (3 Dec 2026, Base Sepolia): 0.002 WETH →
> 8.423671 USDC** via Universal Router V2_1_2, pool
> `0x46880b404CD35c165EDdefF7421019F8dD25F4Ad` (0.3% fee), tx
> [`0x79f4686a78e7c269cab8e7e83ca4bf4ece164a72fa163e7f6b6591a8b662e699`](https://sepolia.basescan.org/tx/0x79f4686a78e7c269cab8e7e83ca4bf4ece164a72fa163e7f6b6591a8b662e699)
> (block 66740128, status success; preview was 8.424406 USDC, minimum
> 8.382283 at 0.5% slippage — full preview + executed record:
> `agent/data/swap-preview.json` and `agent/data/executed-swap.json`).
> Honest note on the sender: the swap was sent from a throwaway
> testnet-only execution wallet
> (`0x263f5AeFFd47081C84337761a63F22Eeb3C9acaB`), funded with 0.01
> testnet ETH by the user from his main wallet — because the agent
> wallet (Binance Agentic Wallet) has no testnet support, so it cannot
> operate on Base Sepolia. The USDC output went to the agent wallet
> (`0xF34c2A37e64F4F7B7e0920E008EB121599441F4c`). No mainnet, no real
> money. The first send attempt reverted on a calldata-shape defect
> (the SDK's default router version encodes the V3 input without the
> `minHopPriceX36` field the deployed V2_1_2 router decodes); the fix
> and the guard that now catches it are in `agent/src/swap-prep.ts`
> (`assertV3SwapCalldataShape`) with a regression test in
> `agent/test/swap-calldata.test.ts` — see [EXECUTION-PLAN.md](EXECUTION-PLAN.md).
>
> **Executed Hedera DeFi swap (3 Dec 2026, testnet): 1 HBAR →
> 53.936414 SAUCE** on SaucerSwap V2, pool `0.0.2661057` (0.3% fee), tx
> [`0.0.7314364@1796274546.327970840`](https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7314364-1796274546-327970840)
> (hash `0x4d4f6d9b76ccee177bc6141e60528fcc309e0bbd09f1a459345b8e6302bf0314`,
> status success; quote was 53.936414 SAUCE, minimum 53.397049 at 1%
> slippage — received exactly the quote). Total fees 1.56024349 testnet
> HBAR (SAUCE association 1.2286638 + swap 0.33157969), budget was < 5.
> Honest note: this is an execution proof, NOT a portfolio trade and NOT
> revenue — Hedera testnet has no B20 tokenized stocks. It was sent as a
> raw EVM transaction via the testnet JSON-RPC relay because the Hedera
> gRPC path had not been proven from this VM at the time (balance
> queries returned BUSY on every testnet node; submits were later
> proven to work for the HCS mirror — see
> [HEDERA-MIRROR.md](HEDERA-MIRROR.md)); same router, same calldata,
> same account — only the transport differs. Full proof:
> [HEDERA-DEFI-SWAP.md](HEDERA-DEFI-SWAP.md) (record:
> `agent/data/hedera-defi-swap.json`).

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
- **Day 3 — 3 Dec 2026:** strategy v2 — liquidity-aware sizing
  (`agent/src/sizing.ts`, ≤1% price-impact cap, $347.53 max notional on
  the Day-2 pool; null-pool fallback to the v1 fixed-size rule with a
  warning); backtest on the last 2 weeks of live StockPilot data
  (`agent/src/backtest.ts`, `npm run backtest`, results:
  [BACKTEST.md](BACKTEST.md)) — the v1 replay reproduces the live agent
  exactly (30 trades, $9,574.42), and v2 matches v1 on every window
  metric because the cap never bound a window trade (0/20); the one
  honest v2 cost is slower initial deployment (allocation drip-fed over
  4 cycles instead of 1). Tests grew 37 → **58/58 pass**. The Uniswap
  feedback form was **submitted 3 Dec 2026, 09:43 WIB** (confirmation
  on page: "Thanks for sharing your feedback"); [FEEDBACK.md](FEEDBACK.md)
  is the feedback as submitted — the Uniswap prize requirement
  (FEEDBACK.md + form) is complete.
- **Day 4 — 3 Dec 2026:** ENS identity prepared — **not registered**
  (costs real money, needs the user's approval). Live lookup retry
  resolved: `vitalik.eth` → `0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045`
  in 675 ms via `ethereum-rpc.publicnode.com` (the Day-1 failure was
  the RPC, not the code; `eth.llamarpc.com` failed with HTTP 525).
  Primary candidate **`stockpilotmarkets.eth` verified available** on
  both ENS registrars, quoted **$8.00 USDC/year** (ENSv2, + mainnet
  gas) — full preparation, text records, and registration steps:
  [ENS-IDENTITY.md](ENS-IDENTITY.md). Identity wired into the code
  (`agent/src/identity.ts`): every market snapshot and every executed
  trade carries `agentIdentity` (planned ENS name + agent wallet
  `0xF34c…1F4c`); strategy hash
  `0xc8f67199…df46` is the value the `strategy` text record will
  carry. **TradeJournal v2 decision: metadata-only, no redeploy** —
  the v2 entry format (`[stockpilotmarkets.eth] <reason>`, hashed
  on-chain as `reasonHash`) works with the deployed v1 contract, so
  the 30 live entries stand and no contract was written or deployed.
  Tests grew 58 → **73/73 pass**.
- **Day 5 — 3 Dec 2026:** paper-trading loop end to end
  (`agent/src/cycle.ts`, `npm run cycle`): snapshot → strategy v2
  decision → paper fills → v2 journal entries (built locally, **not
  sent**) → state update, with a determinism self-check (pure core run
  twice, byte-identical) on every run. Two live cycles run: cycle 1 —
  10 buys, each capped at **$351.86** by the ≤1% impact cap on the live
  pool (4,228.46 USDC/WETH, block 66713677); cycle 2 — 10 top-up buys of
  $250.00 each, paced by the 25% turnover cap; portfolio $10,000.00,
  cash $3,981.36 after cycle 2; 20 journal entries built, 0 sent.
  Live demo dashboard deployed on GitHub Pages:
  **https://sadiomonro-boop.github.io/stockpilot-markets/** — portfolio,
  latest market snapshot (pool price, price impact, 10 NAV quotes),
  trade history with TradeJournal links, and the agent identity
  (planned ENS name `stockpilotmarkets.eth`). Execution-proof prep
  only: the first real testnet swap (WETH → USDC, 0.002 WETH →
  8.430304 USDC via Universal Router V2_1_2) is prepared as an unsigned
  preview + step-by-step plan in [EXECUTION-PLAN.md](EXECUTION-PLAN.md)
  — **not signed, not sent**; the wallet step (re-sign-in via QR +
  testnet-ETH check) needs the user's approval first. The swap gas
  estimate honestly reverts pre-funding (wallet holds 0 WETH, 0
  allowance); the WETH→Permit2 approve is estimated at 46,341 gas.
  Tests grew 73 → **83/83 pass** (new: cycle determinism / null-pool
  fallback / journal-entry shape, dashboard data builder).
- **Day 6 — 3 Dec 2026:** Hedera HCS mirror of the trade journal
  (`agent/src/hedera-mirror.ts` + `npm run mirror`): one HCS message
  per journal entry on Hedera **testnet**, carrying the same
  `reasonHash` the TradeJournal stores, so the Hedera trail and the
  Base Sepolia trail cross-check — full design + a real example
  message: [HEDERA-MIRROR.md](HEDERA-MIRROR.md). **Live mirror
  EXECUTED + VERIFIED 3 Dec ~12:40 WIB:** topic
  [`0.0.11709561`](https://hashscan.io/testnet/topic/0.0.11709561),
  **20/20** Day-5 entries mirrored (sequences 1–20), every reasonHash
  on the topic matching the journal entries and the state file
  (`agent/data/hedera-mirror.json`); total mirror cost 0.2338 testnet
  HBAR (topic create 0.199 HBAR). Transport, proven live: there is NO
  HCS precompile, so the mirror cannot go through the JSON-RPC relay
  (official Hedera docs: system contracts are only HTS 0x167,
  Exchange Rate 0x168, PRNG 0x169) — submits go through the Hedera SDK
  over gRPC (which works; only the balance query returns BUSY), reads
  go through the mirror-node REST API. The throwaway testnet keypair
  (mode 600, project-only, no user wallet) was funded with 100
  testnet HBAR by the user from his phone. Also assessed that day — and **executed after Day 6** (see
  the executed-swap paragraph above): a real Hedera DeFi
  action for "Smartest DeFi Agent" — a 1-HBAR → SAUCE swap on
  SaucerSwap V2 testnet, **1.56024349 testnet HBAR total fees** (< 5;
  live HBAR/SAUCE pool `0.0.2661057` verified via the testnet
  API; HeliSwap is sunset since Oct 2025 and is not an option) —
  [HEDERA-DEFI-ASSESSMENT.md](HEDERA-DEFI-ASSESSMENT.md). E2E test
  of the full pipeline (snapshot → cycle → dashboard → mirror
  message) with live-pool and null-pool paths. Tests grew 83 →
  **94/94 pass**.
- **Execution — 3 Dec 2026 (after Day 6):** the first real testnet swap
  is **executed and verified**: 0.002 WETH → **8.423671 USDC** on Base
  Sepolia via Universal Router V2_1_2, pool
  `0x46880b404CD35c165EDdefF7421019F8dD25F4Ad` (0.3% fee), tx
  [`0x79f4686a78e7c269cab8e7e83ca4bf4ece164a72fa163e7f6b6591a8b662e699`](https://sepolia.basescan.org/tx/0x79f4686a78e7c269cab8e7e83ca4bf4ece164a72fa163e7f6b6591a8b662e699)
  (block 66740128, status success, gas used 139,908; preview 8.424406
  USDC, minimum 8.382283 at 0.5% slippage). Steps, all on Base Sepolia:
  throwaway execution wallet `0x263f…c9acaB` funded with 0.01 testnet
  ETH by the user from his main wallet (the agent wallet has no
  testnet support); wrap 0.002 ETH → WETH
  ([tx](https://sepolia.basescan.org/tx/0xd745ce3ebf84fab8c5ad63f7c75db84cfe10b1dddf51a685361800f211d8e889),
  block 66737623); approve WETH → Permit2
  ([tx](https://sepolia.basescan.org/tx/0xe8f296e6497955ed89e708ac52b66df71fd0a7765b8208ea54862833a47f204a),
  block 66737694); Permit2 allowance for the router (no EIP-712 permit
  signature — the calldata carries no `PERMIT2_PERMIT` command, so the
  documented fallback allowance is used;
  [tx](https://sepolia.basescan.org/tx/0xa728adb77d6abd20125de7d0a4d630996c2023dde0c2801e49d26077360c29e5),
  block 66737761); fresh preview re-run (same pool, same router, same
  0.002 WETH, expected out within 0.07% of the plan); send; verify
  (Transfer logs: WETH spent exactly 0.002, USDC received 8.423671 by
  the agent wallet). **First send attempt reverted — fixed in the open:**
  the SDK defaults `urVersion` to V2_0 and encodes the V3 input without
  the 6th `minHopPriceX36` field, while the deployed V2_1_2 router
  decodes six fields; the pool swap, callback, and Permit2 pull all
  simulate fine in isolation (direct `pool.swap` returns 8.423671
  USDC). The fix passes `urVersion: V2_1_2` explicitly in
  `agent/src/swap-prep.ts`, and `assertV3SwapCalldataShape` now guards
  the calldata at build time and at send time, with a regression test
  (`agent/test/swap-calldata.test.ts`). Records:
  `agent/data/swap-preview.json` + `agent/data/executed-swap.json`.
  Tests grew 94 → **97/97 pass**.
- **Day 7 — 3 Dec 2026:** demo video + submission polish. Demo video
  (2 min 36 s, TTS narration, no camera, no music) covers the dashboard
  tour, the paper loop (Cycles 1–2), the executed swap proof, and the
  honest limits — file `stockpilot-markets-demo.mp4`, built with a local
  Piper voice + ffmpeg slideshow of the Day-5 dashboard screenshots and
  the swap receipt. README status updated to Day 7; the stale Day-3
  line is fixed (Uniswap feedback form submitted 3 Dec 09:43 WIB);
  the dashboard "How it works" step 6 now records the executed swap
  instead of the pre-swap preview. Hedera HCS mirror: the live run
  landed after this build (topic `0.0.11709561`, 20/20 entries —
  see the Day-6 bullet above). The Hedera DeFi swap
  (1 HBAR → SAUCE) runs under a separate coordinator and is not part
  of this video or README update.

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
   **Strategy v2 (Day 3):** every trade is additionally sized from live
   Uniswap v3 pool liquidity — no trade may exceed the notional whose
   estimated price impact reaches 1% ($347.53 on the Day-2 pool); when
   the pool is unreadable the agent falls back to the v1 fixed-size
   rule with a warning. Backtest: [BACKTEST.md](BACKTEST.md).
3. **Paper trading** — virtual $10,000 USDC starting capital, fills at
   NAV, no fees, no slippage, no leverage, no shorting.
4. **Audit trail** — each paper trade is recorded on-chain via
   `TradeJournal.recordTrade(symbol, side, amount, price, reasonHash)`
   on Base Sepolia, emitting an event per trade.
5. **Dashboard** — static page (`dashboard/`) rendering portfolio
   value, positions, PnL, trade history with Sepolia explorer links,
   the agent's latest reasoning, the live market snapshot (Uniswap pool
   price, price impact, NAV quotes), and the agent identity. Live:
   https://sadiomonro-boop.github.io/stockpilot-markets/

## Run it

```bash
cd agent
npm install
npm test            # strategy + portfolio unit tests, API parsing (live)
npm run backtest    # v1 vs v2 replay on the last 2 weeks of live data
npm run cycle       # Day-5 loop: snapshot -> decide -> paper-trade -> journal entries (built, not sent) -> state + dashboard data
npm run swap:prep   # Day-5 execution prep: unsigned Universal Router swap preview (NOT signed, NOT sent)
npm run hedera:keygen # Day-6: generate the throwaway Hedera TESTNET keypair (mode 600, outside the repo)
npm run mirror      # Day-6: mirror journal entries to Hedera HCS testnet (needs the funded testnet account — see HEDERA-MIRROR.md)
npm run hedera:defi-quote # Hedera DeFi: dry-run quote, 1 HBAR -> SAUCE on SaucerSwap V2 testnet (no tx)
npm run hedera:swap-relay # Hedera DeFi: the executed swap — associate SAUCE + swap via the testnet JSON-RPC relay (see HEDERA-DEFI-SWAP.md)
npm run hedera:defi-status # Hedera DeFi: read-only HBAR + SAUCE balances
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
