# Execution Plan — First Real Testnet Swap (PREP ONLY)

> **Status: PREVIEW ONLY — NOT SIGNED, NOT SENT.** Prepared 3 Dec 2026
> (Day 5). No transaction has been sent, no signature has been produced,
> no wallet has been connected, and no key has been touched. This document
> is the unsigned-transaction preview plus the step-by-step plan for the
> wallet step, which needs the user's explicit approval first (see
> §Wallet step below). The preview was built by
> `agent/src/swap-prep.ts` (`npm run swap:prep`); the machine-readable
> preview is `agent/data/swap-preview.json`.

## The swap

| Field | Value |
|---|---|
| Pair | WETH → USDC (exact-input, single hop) |
| Chain | Base Sepolia (chain 84532, testnet — no real money) |
| Pool | Uniswap v3 WETH/USDC, 0.3% fee, `0x46880b404CD35c165EDdefF7421019F8dD25F4Ad` |
| Pool state at preview | tick 192823, price **4,228.46 USDC/WETH**, block **66714684**, via `https://sepolia.base.org` |
| Amount in | **0.002 WETH** (`2000000000000000` raw, 18 decimals) — ~$8.46 at the pool price |
| Expected out | **8.430304 USDC** (`8430304` raw, 6 decimals) |
| Minimum out (0.5% slippage) | **8.388152 USDC** (`8388152` raw) |
| Execution price | **4,215.15 USDC/WETH** (spot 4,228.46 minus the 0.3% pool fee and 0.024% price impact) |
| Price impact | **0.024%** (equivalent USDC notional, sizing proxy) |
| Router | Universal Router **V2_1_2**, `0x8702463e73f74d0b6765aBceb314Ef07aCb92650` (bytecode verified present on-chain) |
| Recipient | Agent wallet `0xF34c2A37e64F4F7B7e0920E008EB121599441F4c` (Binance Agentic Wallet, Agent ID `yanzpw17.ai`) |
| Deadline | Unix `1796266004` (**2026-12-03T02:46:44Z** — 20 minutes after the preview was built) |
| Calldata | 1,034 chars (516 bytes), see §Unsigned transaction below |
| Value (ETH attached) | `0x00` — the input is WETH (an ERC-20), not native ETH |

### Why 0.002 WETH

- Small enough to be a safe first testnet swap, large enough to be a real
  swap rather than dust.
- Far below the strategy-v2 liquidity cap (~$351.86 max notional on the
  live pool): the swap's ~$8.46 notional is ~2.4% of the cap.
- Price impact 0.024% — the pool barely notices it.

### How the quote was computed

`sdkPool.getOutputAmount()` needs a tick data provider, and the pool's
real initialized ticks would require a TickLens read — so the quote uses
the same documented constant-product approximation as
`estimatePriceImpact` in `agent/src/market-data.ts` (virtual reserves
x = L/sqrtP, y = L*sqrtP), in the WETH → USDC direction, with the 0.3%
pool fee haircut on the input. The swap is tiny against ~$35k of virtual
USDC and stays inside the current tick, where the approximation is exact.
The trade is built unchecked (explicit in/out amounts); the router SDK
only encodes the path from the Route, it never re-quotes. **The pool
price is execution/sizing input only, never an oracle.**

### Gas

| Item | Value |
|---|---|
| Swap gas estimate | **Unavailable** — the simulation reverts (`Execution reverted for an unknown reason`) because the wallet currently holds **0 WETH** and has given **no allowance**, so the router cannot pull the input. This is the expected pre-funding state, not a problem with the calldata. A fresh estimate must be taken after funding + approval (step 5 below). |
| WETH approve gas estimate | **46,341 units** (simulated cleanly — an approve needs no balance) |
| Gas price at preview | 6,000,000 wei (6 gwei); max fee 7,000,000 wei (7 gwei) |
| Approve cost at preview fees | 46,341 × 7 gwei ≈ **0.000324387 testnet ETH** (testnet ETH has no monetary value) |

### Wallet state at preview (read-only)

| Item | Value |
|---|---|
| Agent wallet | `0xF34c2A37e64F4F7B7e0920E008EB121599441F4c` |
| Testnet ETH | **0 wei — needs funding (faucet) before any transaction** |
| WETH | **0 — needs 0.002 WETH (wrap testnet ETH or faucet)** |
| USDC | 0 |
| WETH allowance to Permit2 | **0 — approval needed before the swap** |

### Permit2 (read this before executing)

The Universal Router pulls input tokens through **Permit2**
(`0x000000000022D473030F116dDEE9F6B43aC78BA3`), not directly. So the
approval targets Permit2 — approving the router address itself would do
nothing. After the ERC-20 approval, the router spends via a Permit2
permit, which is an EIP-712 signature the wallet signs at execution
time (off-chain, no gas). If the wallet tooling cannot produce that
permit signature, the fallback is to set a Permit2 allowance for the
router directly — that decision is made at execution time, in the open,
and recorded here.

## Unsigned transaction (preview)

```text
to:       0x8702463e73f74d0b6765aBceb314Ef07aCb92650   (Universal Router V2_1_2)
from:     0xF34c2A37e64F4F7B7e0920E008EB121599441F4c   (agent wallet)
value:    0x00
deadline: 1796266004 (2026-12-03T02:46:44Z)
data:     0x3593564c000000000000000000000000000000000000000000000000000000000000006000000000000000000000000000000000000000000000000000000000000000a0000000000000000000000000000000000000000000000000000000006b10d81400000000000000000000000000000000000000000000000000000000000000010000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000100000000000000000000000000f34c2a37e64f4f7b7e0920e008eb121599441f4c00000000000000000000000000000000000000000000000000071afd498d000000000000000000000000000000000000000000000000000000000000007ffe3800000000000000000000000000000000000000000000000000000000000000a00000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000002b4200000000000000000000000000000000000006000bb8036cbd53842c5426634e7929541ec2318f3dcf7e000000000000000000000000000000000000000000
```

> The preview deadline (**2026-12-03T02:46:44Z**) is already short-lived
> by design. **Do not send this exact calldata after it expires** —
> re-run `npm run swap:prep` at execution time for a fresh quote,
> deadline, and gas estimate, and verify the new preview matches this
> plan (same pool, same 0.002 WETH, same router) before sending.
>
> **Correction (3 Dec, Execution Phase 2c): the calldata above is
> 5-field and can never execute.** `swap-prep` called
> `SwapRouter.swapCallParameters` without `urVersion`, so the SDK
> defaulted to V2_0 and encoded the V3 input WITHOUT the 6th
> `minHopPriceX36` field, while the deployed V2_1_2 router decodes six
> fields — the first send attempt reverted with no reason data for
> exactly this reason (the pool swap, callback, and Permit2 pull all
> simulate fine in isolation). `swap-prep` now passes
> `urVersion: V2_1_2` explicitly and asserts the 6-field shape
> (`assertV3SwapCalldataShape`, also enforced by `exec:send` before
> sending), with a regression test in
> `agent/test/swap-calldata.test.ts`. The executed swap used the
> corrected 1,162-char calldata: tx
> `0x79f4686a78e7c269cab8e7e83ca4bf4ece164a72fa163e7f6b6591a8b662e699`
> (0.002 WETH → 8.423671 USDC, block 66740128).

## Step-by-step execution plan

### Wallet step — needs the user's approval FIRST (not done today)

0. **Report to the user and wait for his yes.** The Binance Agentic
   Wallet session expired 1 Dec, so the first wallet step is a
   **re-sign-in via QR on the user's phone + Binance app** (`baw` CLI),
   followed by a **testnet-ETH balance check** on Base Sepolia. Per the
   user's rule (3 Dec 06:54 WIB), every wallet input/linking step is
   reported to him first and waits for his yes. **Nothing below happens
   until that approval lands.** No key is ever exported; the wallet is
   operated only via the `baw` CLI.

### Funding (after the wallet step)

1. **Fund testnet ETH.** Get Base Sepolia ETH for the agent wallet
   from a faucet (enough for ~2 transactions: approve + swap; the
   approve costs ~0.00032 ETH at preview fees). Verify the balance
   on-chain (`eth_getBalance`) before proceeding.
2. **Get 0.002 WETH.** Wrap testnet ETH into WETH (WETH contract
   `0x4200000000000000000000000000000000000006`) or use a WETH faucet.
   Verify `balanceOf` ≥ 0.002 WETH.

### Approval + permit

3. **Approve WETH → Permit2.** Send `approve(Permit2,
   2000000000000000)` from the agent wallet (estimated gas 46,341
   units). Verify the allowance on-chain before proceeding.
4. **Permit2 permit for the router.** Sign the EIP-712 Permit2 permit
   allowing the Universal Router to spend 0.002 WETH (off-chain
   signature, no gas). If the wallet tooling cannot sign it, set a
   Permit2 allowance for the router instead and record which path was
   used.

### The swap

5. **Re-run the preview.** `npm run swap:prep` — fresh pool quote,
   fresh deadline (20 min), fresh gas estimate (it should now simulate
   cleanly because the wallet is funded and approved). Confirm the new
   preview matches this plan: same pool, same 0.002 WETH, same router,
   expected out within ~1% of 8.43 USDC. If anything differs materially,
   stop and re-check.
6. **Send the swap.** Send the unsigned transaction from §Unsigned
   transaction (with the FRESH calldata from step 5, not the preview
   above): `to` = router, `data` = calldata, `value` = 0, from the agent
   wallet. Wait for confirmation.
7. **Verify.** Check the receipt on Basescan
   (`https://sepolia.basescan.org/tx/<hash>`): status success, USDC
   received ≥ the minimum-out (8.388152 USDC at the preview's slippage),
   WETH spent 0.002. Record the tx hash in the README and BUILD-LOG.
   That tx hash — and only that tx hash — is the execution proof.

### After the swap

8. **Record the proof.** Update the README ("No swap has been executed
   yet" → the tx hash + Basescan link), update BUILD-LOG Day 5/6 with
   the result, and keep `agent/data/swap-preview.json` alongside the
   executed-tx record so anyone can compare preview vs execution.

## What is NOT in this plan

- No mainnet transaction, no real money, no token launch.
- No ENS registration (separate decision, see ENS-IDENTITY.md).
- No TradeJournal write from the swap (the swap is the execution-layer
  proof; paper stock trades are journaled separately, and only after a
  user-approved wallet step).
- No permit, approval, or swap is signed or sent by the preparation
  step. This file is a plan + preview, not an execution.
