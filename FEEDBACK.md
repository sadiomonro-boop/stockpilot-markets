# Uniswap Developer Feedback — StockPilot Markets (ETHGlobal Agentic Markets)

> Project: [StockPilot Markets](https://github.com/sadiomonro-boop/stockpilot-markets)
> — a Continuity Track entry extending the live StockPilot paper-trading agent
> with a Uniswap testnet execution layer (Base Sepolia).
> Date: 3 December 2026 (Day 2 of the event build).
> This file is submitted with the Uniswap Developer Feedback Form as part of
> the "Build with Uniswap" prize qualification.

## What we used (so far)

| Package | Version | How it was used |
| --- | --- | --- |
| `@uniswap/sdk-core` | 7.22.0 | `Token` objects for WETH / test USDC on Base Sepolia (chain 84532). |
| `@uniswap/v3-sdk` | 3.31.11 | `FeeAmount`, `Pool` built from live `slot0` + `liquidity` reads; `token1Price` as the pool price. |
| `@uniswap/universal-router-sdk` | 5.17.0 | Imported and exports verified. No swap has been built with it yet (planned Day 5) — nothing claimed beyond that. |
| `viem` | 2.57.19 | RPC reads (`slot0`, `liquidity`, factory `getPool`) on Base Sepolia. |

What the code does with them today: read-only market data. The agent reads
the WETH/USDC v3 pools on Base Sepolia (all four fee tiers, deepest first),
computes the pool price and a price-impact estimate for fixed notionals, and
combines that with Chainlink NAV stock quotes into one market snapshot
(`agent/src/market-data.ts`, `npm run snapshot`). No swap has been executed
yet; none is claimed. The pool price is used for execution sizing only —
testnet pool prices diverge up to 2.5x across fee tiers, so they are never
treated as an oracle.

## What worked well

1. **v3-sdk `Pool` + `token1Price` big-integer math.** Constructing a `Pool`
   from live `slot0`/`liquidity` and reading `token1Price` just works, and
   it avoids the precision trap of converting `sqrtPriceX96` through a JS
   `Number` (which loses everything at 2^96 scale). Our own bigint price
   function cross-checks the SDK price to within 0.001% on live data.
2. **`FeeAmount` and the `Token` model** are straightforward; chain id,
   decimals, and symbols line up with viem usage without glue code.
3. **The v3 contracts on Base Sepolia are readable with plain viem calls.**
   `factory.getPool` + `pool.slot0`/`pool.liquidity` answered on the public
   RPC with no special setup.

## What was unclear or cost us time

1. **The ESM builds do not load under plain Node ESM.** Importing
   `@uniswap/sdk-core` / `@uniswap/v3-sdk` / `@uniswap/universal-router-sdk`
   as ESM fails with `ERR_MODULE_NOT_FOUND` for extensionless relative
   imports (e.g. `dist/esm/src/addresses`). We had to load the CJS builds
   via `createRequire` instead. The packages work fine that way, but a
   first-time Node user following the docs hits this immediately, and the
   error points at the SDK's internals rather than at anything the user
   did wrong. ESM-compatible build output (or a note in the README about
   the CJS workaround) would help.
2. **Testnet deployment addresses are scattered.** The v3 factory, v4
   PoolManager / StateView, and Universal Router addresses for Base
   Sepolia live on different docs pages; there is no single
   "testnet addresses" reference in the SDK READMEs. We confirmed each
   address on-chain before trusting it, which is correct but slow.
3. **No end-to-end exact-input swap example for a testnet.** The v3 SDK
   docs cover quoting and pool math, and the Universal Router docs lean
   mainnet. A minimal, runnable "swap 100 USDC -> WETH on Base Sepolia"
   snippet (token approvals, router address, calldata via the Router SDK)
   would have saved the most time — it is the first thing a hackathon
   builder needs, and right now it has to be assembled from three
   separate pages.
4. **Testnet pool prices are not oracles, and nothing says so.** The four
   WETH/USDC fee-tier pools on Base Sepolia imply $1,644–$4,140 per WETH
   at the same block. That is expected for thin testnet pools with no
   arbitrage, but a short note in the docs ("testnet pools are for
   execution testing, not pricing") would stop builders from wiring a
   pool price straight into a strategy.

## What we have not used yet (so no feedback on it)

- Universal Router swap execution (planned Day 5), v4 hooks / PoolManager
  writes, the Uniswap API (routing / quote endpoints), and any mainnet
  flow. Feedback above covers only what we actually ran.

## Summary

The v3 SDK's pool math is solid and trustworthy on live data; the friction
is all around it — ESM packaging, finding testnet addresses, and the absence
of one complete testnet swap example. Fix those three and the first hour of
a hackathon build gets much shorter.
