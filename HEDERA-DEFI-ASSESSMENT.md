# Hedera DeFi-Action Assessment — "Smartest DeFi Agent" ($7,000)

**Date:** 3 Dec 2026 · **Verdict: FEASIBLE and cheap — worth doing
once the testnet account exists.** No DeFi action was executed for
this assessment (execution needs the parent's go-ahead — it is a new
on-chain step). All prices, pools, and contract IDs below were read
live on 3 Dec 2026 from the sources cited.

## The prize, as briefed

Hedera "Smartest DeFi Agent" ($7,000, top 3) requires **a real DeFi
action ON Hedera testnet or mainnet**. "Most Profitable Agent" is
NOT feasible and was not chased. The action below is the smallest
real DeFi action that qualifies: a DEX swap on Hedera testnet.

## Recommended action

**Swap 1 testnet HBAR → SAUCE on SaucerSwap V2 (testnet), then
optionally swap the SAUCE back to HBAR** — a real swap through a
real AMM pool, verifiable on HashScan and the mirror node, using the
same throwaway testnet account as the HCS mirror.

Why this action and not another:

- **SaucerSwap is live on testnet right now.** Verified 3 Dec 2026
  via the public testnet REST API
  (`https://test-api.saucerswap.finance/v2/pools`, HTTP 200, 29
  pools): pool #1 is a **HBAR/SAUCE V2 pool, contract
  `0.0.2661057`**, fee 0.3%, reserves **29,005 HBAR** and
  **1,138,952 SAUCE**. A 1-HBAR swap is ~0.003% of the HBAR side —
  price impact is negligible.
- **HeliSwap is NOT an option.** It announced a sunset in
  September 2025 and ended operations 30 Oct 2025 (Token Terminal /
  CoinChapter, 2026). Any guide still listing it is stale.
- **It matches the entry's story.** The Base Sepolia side already
  proves execution with a WETH→USDC swap (see EXECUTION-PLAN.md);
  the Hedera side proves the same agent can act on Hedera too —
  swap + HCS mirror + journal, all testnet, all verifiable.

## Exact steps (to run after the parent's go-ahead)

Prerequisite — the same funded testnet account as the HCS mirror
(see HEDERA-MIRROR.md §Status): faucet
`https://faucet.hedera.com`, EVM address
`0xa9d58949fec8bf411307fddd665108ef69433f3e` → 100 testnet HBAR.
The account must hold HBAR **and** be associated with SAUCE before
it can receive SAUCE (Hedera requires an explicit token association
per account per token).

| # | Step | How | Cost (testnet HBAR) |
| --- | --- | --- | --- |
| 1 | Associate SAUCE (`0.0.1183558`) with the operator account | `TokenAssociateTransaction` (Hiero SDK) | ~1 HBAR (≈ $0.05 at the Hedera fee schedule — confirm from the receipt) |
| 2 | Get a free quote: 1 HBAR → SAUCE | `quoteExactInput` on QuoterV2 `0.0.1390002` via the testnet JSON-RPC relay (`https://testnet.hashio.io/api`) — read-only | 0 |
| 3 | Swap 1 HBAR → SAUCE | `exactInput` on V2 SwapRouter `0.0.1414040`, path WHBAR[new] `0.0.15058` → SAUCE `0.0.1183558`, 0.3% fee tier, 0.5% slippage, recipient = operator account | gas only (Hedera contract call; a few HBAR at most — confirm from the receipt) |
| 4 | Verify | Mirror node: account balance + the swap tx on HashScan (`https://hashscan.io/testnet/account/<id>`) | 0 |
| 5 | (Optional) Swap the SAUCE back → HBAR | Same router, reverse path | gas only |

**Total: well under 5 testnet HBAR** (faucet grants 100). At the
live testnet HBAR price the SaucerSwap test API reported 3 Dec 2026
($0.0500492/HBAR), the whole action is worth under $0.25 of testnet
HBAR — and $0 of real money.

## Contract IDs used (SaucerSwap docs, "Contract deployments", updated 7 Sep 2026)

| Contract | Testnet ID |
| --- | --- |
| WHBAR[new] (wrapped HBAR for the swap path) | `0.0.15058` |
| SAUCE token | `0.0.1183558` |
| SaucerSwapV2SwapRouter | `0.0.1414040` |
| SaucerSwapV2QuoterV2 | `0.0.1390002` |
| SaucerSwapV2Factory | `0.0.1197038` |
| HBAR/SAUCE V2 pool (live, verified via test API) | `0.0.2661057` |

Note: the docs still list the old WHBAR `0.0.15057`, but the live
testnet pool uses **WHBAR[new] `0.0.15058`** — the swap path must
use `0.0.15058`, not the documented old ID. (Found by reading the
live pool data, not the docs.)

## Honest limits

- **The swap is not part of the stock strategy.** Hedera testnet
  has no B20 tokenized stocks (same as Base Sepolia), so the swap
  cannot be a portfolio trade — it is the execution-layer proof on
  Hedera, exactly like the WETH→USDC swap is on Base Sepolia. The
  README and submission must say so.
- **The action alone does not guarantee the prize.** The "Smartest
  DeFi Agent" judging criteria beyond "a real DeFi action" are not
  published in the material reviewed; the swap qualifies the entry,
  it does not win it. What it does buy: a real, verifiable Hedera
  DeFi action + the HCS audit trail, which is strictly more than an
  entry with no Hedera execution at all.
- **Testnet SAUCE prices in the test API look unreliable**
  (`priceUsd` 2.9479 for testnet SAUCE vs ~29k HBAR reserves
  implies an implausible TVL) — the quote in step 2 must come from
  the on-chain QuoterV2, not the REST price field, and the swap
  amount (1 HBAR) is small enough that the exact quote does not
  matter.
- **Execution risk is low but not zero**: the V2 router call needs
  the exact `exactInput` params struct (path encoding with the fee
  tier) — the SaucerSwap V2 swap docs
  (`docs.saucerswap.finance/developers/v2/swap/swap-hbar-for-tokens`)
  give the TypeScript pattern; a dry run against the QuoterV2 first
  (step 2) catches path errors before any HBAR moves.

## Recommendation

**Do it — after the faucet account exists and with the parent's
go-ahead.** It is ~30 minutes of work (one small script + verify),
costs < 5 testnet HBAR, needs no new wallet, no mainnet, no real
money, and it turns the Hedera part of the entry from "mirror only"
into "mirror + a real DeFi action" — the difference between
qualifying for "Built on Hedera" ($1,000, $3 × 300) and also
qualifying for "Smartest DeFi Agent" ($7,000). If the faucet step
stays blocked, the entry still stands on the mirror code + docs;
the swap is the first thing to run once the account is funded.

## Sources (read 3 Dec 2026)

- SaucerSwap testnet pools (live API):
  `https://test-api.saucerswap.finance/v2/pools` — pool #1
  HBAR/SAUCE `0.0.2661057`, 29,005 HBAR / 1,138,952 SAUCE,
  HBAR $0.0500492.
- SaucerSwap contract deployments:
  `https://docs.saucerswap.finance/developers/contracts`
  (V2 router `0.0.1414040`, quoter `0.0.1390002`,
  WHBAR `0.0.15057`, SAUCE `0.0.1183558`).
- SaucerSwap V2 swap guide:
  `https://docs.saucerswap.finance/developers/v2/swap/swap-hbar-for-tokens`
- HeliSwap sunset: Token Terminal project page (Sep 2025 sunset,
  withdrawals by 30 Oct 2025); CoinChapter, Oct 2025.
- Hedera faucet / account creation:
  `https://docs.hedera.com/evm/quickstart/get-test-hbar`
- HCS message fee $0.0008: Hedera blog, "How to Start Developing
  on Hedera" (Jan 2026 price change $0.0001 → $0.0008).
