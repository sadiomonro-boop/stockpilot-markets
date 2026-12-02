# Feasibility — Uniswap execution on Base Sepolia

**Date:** 3 Dec 2026 (Day 1, ETHGlobal Agentic Markets)
**Method:** read-only on-chain calls against the public Base Sepolia RPC
(`https://sepolia.base.org`, chain 84532), run twice with identical pool
state — first at block **66,667,144**, re-run at block **66,668,915**.
No wallet was connected, no key was used, no transaction was sent.
Reproduce it: `cd agent && npm run build && node dist/src/smoke-day1.js`
(source: [`agent/src/smoke-day1.ts`](agent/src/smoke-day1.ts)).

## Addresses used (all verified live, not from memory)

| What | Address | Source |
| --- | --- | --- |
| Uniswap v3 factory | `0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24` | [Uniswap docs — v3 deployments](https://docs.uniswap.org/contracts/v3/deployments) |
| WETH (Base Sepolia) | `0x4200000000000000000000000000000000000006` | Uniswap docs, canonical |
| Test USDC (Base Sepolia) | `0x036CbD53842c5426634e7929541eC2318f3dCF7e` | [Circle docs — USDC contract addresses](https://developers.circle.com/stablecoins/usdc-contract-addresses); verified on-chain: `symbol() = USDC`, `decimals() = 6` |
| Uniswap v4 PoolManager | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` | [Uniswap docs — v4 deployments](https://docs.uniswap.org/contracts/v4/deployments) (Base Sepolia section) |
| Uniswap v4 StateView | `0x571291b572ed32ce6751a2cb2486ebee8defb9b4` | Same page, same section |
| StockPilot TradeJournal | `0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4` | Live contract, code present on Base Sepolia |

## 1. Uniswap v3 — WETH/USDC pools EXIST and are readable

`factory.getPool(WETH, USDC, fee)` returns a pool at **all four** fee tiers.
`slot0` + `liquidity` were read for each; the price below is the
decimal-adjusted USDC-per-WETH price computed by `@uniswap/v3-sdk`
(`Pool.token1Price`, big-integer math — see the note on precision).

| Fee | Pool | tick | Liquidity (raw) | Implied price |
| --- | --- | --- | --- | --- |
| 0.01% | [`0x57183717A087d2fe3Ad890873877244c3B96156c`](https://sepolia.basescan.org/address/0x57183717A087d2fe3Ad890873877244c3B96156c) | 202271 | 53,256,167,144,933 | **1,643.99 USDC/WETH** |
| 0.05% | [`0x94bfc0574FF48E92cE43d495376C477B1d0EEeC0`](https://sepolia.basescan.org/address/0x94bfc0574FF48E92cE43d495376C477B1d0EEeC0) | 194286 | 2,452,976,585,167 | **3,653.02 USDC/WETH** |
| 0.3% | [`0x46880b404CD35c165EDdefF7421019F8dD25F4Ad`](https://sepolia.basescan.org/address/0x46880b404CD35c165EDdefF7421019F8dD25F4Ad) | 193035 | 541,083,441,415,564 | **4,140.05 USDC/WETH** |
| 1% | [`0x4664755562152EDDa3a3073850FB62835451926a`](https://sepolia.basescan.org/address/0x4664755562152EDDa3a3073850FB62835451926a) | 193321 | 57,734,017,049 | **4,023.30 USDC/WETH** |

**What this means.** Real testnet swaps are possible: the 0.3% pool is the
deepest by far (liquidity 5.41 × 10¹⁴, ~10× the 0.01% pool and ~200× the
0.05% pool) and is the natural venue for the execution-layer proof.
**But the four pools disagree on price by up to 2.5×** ($1,644 vs $4,140).
These are thin testnet pools with no arbitrage keeping them in line, so a
testnet pool price is **not a price oracle** — it is usable for execution
and for liquidity/price-impact sizing only. Stock prices keep coming from
Chainlink NAV (see §3).

## 2. Uniswap v4 — pools exist in storage, but NOT usable

`StateView.getSlot0` / `getLiquidity` were read for the WETH/USDC pool keys
(currency0 = USDC, currency1 = WETH, hooks = zero address) at the three
standard fee tiers. All three return non-zero `sqrtPriceX96`, so the pools
were initialized — but at economically meaningless prices, with negligible
liquidity. Implied price uses `P = 10¹² / 1.0001^tick` (6-decimal USDC vs
18-decimal WETH); `sqrtPriceX96` and `tick` agree with each other in every
case, so the reads are of genuine initialized pools, not empty storage.

| Fee / tickSpacing | Pool ID (prefix) | tick | Liquidity (raw) | Implied price |
| --- | --- | --- | --- | --- |
| 0.05% / 10 | `0x9a5c9db1dae14304…` | 887271 | 0 | ~$0 / WETH (empty) |
| 0.3% / 60 | `0xcafe1ec4f71a632f…` | 130020 | 66,365,434 | ~$2,260,000 / WETH |
| 1% / 200 | `0x025d03111ace126a…` | 170100 | 1,223,259,019,367 | ~$41,000 / WETH |

**What this means.** These look like test pools someone initialized at
arbitrary ticks, not a liquid market. No v4 pool is usable for execution or
sizing today. v4 stays a documented stretch: if a liquid v4 WETH/USDC pool
appears on Base Sepolia later in the week, the execution layer can target
it through the same `PoolManager`/`StateView` addresses above; until then,
**all execution work targets v3**.

## 3. Tokenized stocks — NO contracts on Base Sepolia, as expected

All 10 B20 token addresses from the live universe (Base **mainnet**,
`agent/token-list.json`) were checked with `eth_getCode` on Base Sepolia.
**None has code deployed — 0 of 10.**

| Symbol | Base-mainnet contract | On Base Sepolia |
| --- | --- | --- |
| AAPLc | `0xb200000000000000000000C2e324d24d7eEcd1fb` | no contract |
| AMZNc | `0xb200000000000000000000d9192b6B456483C2E8` | no contract |
| GOOGLc | `0xb2000000000000000000002D0BA3164cc74f58B7` | no contract |
| METAc | `0xb2000000000000000000008bC8786B856E61707C` | no contract |
| MSFTc | `0xB200000000000000000000Ab99cFa739E253872B` | no contract |
| MSTRc | `0xb2000000000000000000004884b426556b92883d` | no contract |
| NVDAc | `0xb20000000000000000000078ee7ce2fE4908108C` | no contract |
| SNDKc | `0xb200000000000000000000397293Cb8cda9a10c5` | no contract |
| SPCXc | `0xb2000000000000000000007b9fcbd005511aCBd5` | no contract |
| TSLAc | `0xb2000000000000000000001e800a7f5189430cD0` | no contract |

**What this means.** No Uniswap pool for any traded stock can exist on
Base Sepolia, so **no real testnet swap of a tokenized stock is possible**.
Stock trades stay paper: simulated against real Chainlink NAV quotes and
sized from live v3 pool liquidity (see §5). Any real on-chain swap the
agent performs this week is a WETH/USDC testnet swap — the execution-layer
proof — and will be labelled exactly as such, never as a stock trade.

## 4. Sponsor SDKs — installed and verified running

| SDK | Installed version | Verification (Day 1) |
| --- | --- | --- |
| `viem` | 2.57.19 | All on-chain reads above ran through it |
| `@uniswap/sdk-core` | 7.22.0 | `Token` constructs; WETH/USDC tokens built |
| `@uniswap/v3-sdk` | 3.31.11 | `Pool` built from live `slot0`/`liquidity` for all 4 pools; prices computed |
| `@uniswap/universal-router-sdk` | 5.17.0 | Imports cleanly; exports `SwapRouter`, `UniswapTrade`, `RoutePlanner` (execution path, Day 5) |
| `@hashgraph/sdk` | 2.81.0 | `Client.forTestnet()` constructs (HCS mirror is Day 6 stretch) |

**ENS decision:** viem's built-in ENS actions are used — **no
`@ensdomains/ensjs` dependency was added**. `getEnsAddress` imports
correctly, but a live mainnet lookup of `vitalik.eth` via
`https://cloudflare-eth.com` **failed twice from this VM**: first a 15 s
timeout, then on re-run a revert (`resolveWithGateways` reverted,
"Internal error"). Public RPCs are flaky here — the same flakiness the
live agent already works around with multiple RPCs. The ENS read path is
therefore *import-verified only* on Day 1, not *live-verified*; the live
check is retried on Day 4 with an alternate mainnet RPC before any ENS
claim is made. Nothing about ENS is claimed as done beyond this.

**Packaging note (for future builders):** the `@uniswap/*` ESM builds use
extensionless relative imports and fail under plain Node ESM resolution
(`ERR_MODULE_NOT_FOUND …/dist/esm/src/addresses`). The smoke script loads
them through their working CJS builds via `createRequire`. This is a
packaging quirk of the SDKs, not a bug in this repo.

## 5. Verdict — the execution architecture this forces

> **Real testnet swaps are possible for liquid pairs, impossible for the
> traded stocks. The entry therefore splits execution in two, honestly:**
> (a) **real** WETH/USDC swaps on Uniswap v3 (0.3% pool) on Base Sepolia
> as the execution-layer proof, with the transaction hash published; and
> (b) **paper** stock trades, simulated against real Chainlink NAV quotes,
> sized from the live 0.3% pool's liquidity, and journaled on-chain in the
> TradeJournal exactly as the live agent already does. v4 is not used
> until a liquid pool exists. No swap is ever claimed that did not happen.

Concretely, Days 2–5 build:

1. **Market snapshot** — Chainlink NAV (stocks) + v3 pool reads (liquidity,
   price impact on the 0.3% WETH/USDC pool) in one module.
2. **Liquidity-aware sizing** — a paper trade's size is capped by what the
   live pool could absorb at a bounded price impact; the cap, not the
   strategy's target weight, decides the fill.
3. **Execution proof** — at least one real WETH/USDC swap on the v3 0.3%
   pool on Base Sepolia (testnet funds only), receipt linked from the
   dashboard and the journal.
4. **Journal** — every paper trade keeps its on-chain TradeJournal entry;
   entries gain a field pointing at the pool/quote that sized them.

## 6. What was NOT done (and will not be claimed)

- No swap or any other transaction was sent on Day 1 — nothing in §1–§2
  is a trade, only reads.
- No ENS name was registered, looked up live, or claimed.
- No Hedera topic was created and nothing was mirrored to HCS.
- No price in §1–§2 is presented as a market price — testnet pool prices
  diverge and are not oracles.

## 7. Open items / risks

- **Base Sepolia RPC is slow from this VM** (the full read-only check
  took ~4 minutes). Day 2+ work should keep the multi-RPC fallback
  pattern the live agent already uses, and cache pool reads per cycle.
- **ENS live lookup timed out** (see §4) — retry Day 4 with an alternate
  mainnet RPC before any ENS claim.
- **Testnet pool state drifts** — liquidity and prices above are a
  snapshot at blocks 66,667,144 / 66,668,915 (identical across both runs);
  the Day 5 execution run re-reads them live and records the fresh values
  with its receipt.
- **`SEPOLIA_CHAIN_ID` in `agent/src/config.ts` is `11155111`** (Ethereum
  Sepolia), not `84532` (Base Sepolia). It is currently unused —
  `agent/src/journal.ts` uses viem's `baseSepolia` chain object — so it
  is a latent bug, not a live one. Day 2 cleanup: correct it to `84532`.
