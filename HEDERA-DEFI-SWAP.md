# Hedera DeFi Swap — 1 testnet HBAR → SAUCE on SaucerSwap V2

**Status: EXECUTED + VERIFIED on Hedera testnet, 3 Dec 2026.** One real DEX
swap through a real AMM pool, verifiable on the public mirror node and
HashScan. This is the "Smartest DeFi Agent" execution proof for the entry.

## The swap

| | |
| --- | --- |
| Swap | **1 testnet HBAR → 53.936414 SAUCE** |
| DEX | SaucerSwap V2 (testnet), pool `0.0.2661057` (HBAR/SAUCE, 0.3% fee) |
| Router | `0.0.1414040` (`exactInput`, path WHBAR[new] `0.0.15058` → SAUCE `0.0.1183558`) |
| Quoter | `0.0.1390002` (on-chain `quoteExactInput`, not the REST price field) |
| Quote (fresh, 05:09:11Z) | 53.936414 SAUCE (min 53.397049 at 1% slippage) |
| Received (verified) | **53.936414 SAUCE** — exactly the quote, above the minimum |
| Swap tx | `0.0.7314364@1796274546.327970840` |
| Swap tx hash | `0x4d4f6d9b76ccee177bc6141e60528fcc309e0bbd09f1a459345b8e6302bf0314` |
| Swap tx (mirror node) | https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7314364-1796274546-327970840 |
| HashScan (account) | https://hashscan.io/testnet/account/0.0.11708454 |
| Swap fee | 0.33157969 HBAR (gas used 196,201) |
| SAUCE association (one-time) | `0.0.7314364@1796274372.896786325`, fee 1.2286638 HBAR — https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7314364-1796274372-896786325 |
| **Total spent (fees only)** | **1.56024349 testnet HBAR** (budget: < 5) |
| Operator HBAR balance after | 97.43975651 (was 100; 1 HBAR converted to SAUCE, 1.56024349 paid in fees) |
| Operator SAUCE balance after | 53.936414 SAUCE |
| Operator | `0.0.11708454` (`0xa9d58949fec8bf411307fddd665108ef69433f3e`) — the same throwaway testnet account as the HCS mirror |
| Executed | 3 Dec 2026, 05:09:18Z (12:09 WIB) |
| Transport | Raw EVM transaction via the testnet JSON-RPC relay (`https://testnet.hashio.io/api`) — see §How it was sent |

Full machine-readable record: `agent/data/hedera-defi-swap.json`.

## Honest limits — read this before citing the swap

- **This is an execution proof, NOT a portfolio trade and NOT revenue.**
  Hedera testnet has no B20 tokenized stocks, so the swap cannot be a
  stock trade — exactly like the WETH → USDC swap is the execution proof
  on Base Sepolia. The 1 HBAR was converted into ~54 SAUCE (testnet
  tokens, worth ~$0.05 of testnet HBAR); nothing was earned.
- **The action qualifies the entry for "Smartest DeFi Agent"; it does not
  guarantee the prize.** The judging criteria beyond "a real DeFi action"
  are not published in the material reviewed.
- **No SAUCE was swapped back.** The SAUCE stays in the throwaway testnet
  account; unwinding it would spend more testnet HBAR for no new proof.

## How it was sent (and why not the SDK path)

The plan in [HEDERA-DEFI-ASSESSMENT.md](HEDERA-DEFI-ASSESSMENT.md) was to
send via the Hedera SDK (HAPI/gRPC). That path is **blocked from this VM**:
TCP connects to the testnet nodes, but every gRPC query times out, and
with the proxy variables unset the SDK reports `Received RST_STREAM with
code 2` — the egress path resets the HTTP/2 stream. The same failure hits
the HCS mirror runner's balance check, so the mirror cron is affected by
the same network fault (not by this swap).

The swap therefore went out as a **raw EVM transaction through the testnet
JSON-RPC relay** (HTTPS, works fine from this VM): the same router, the
same `multicall(exactInput + refundETH)` calldata, the same 1-HBAR value,
the same account and key — only the transport differs. The SAUCE
association went out the same way, via the HTS system-contract precompile
(`0x167`, `associateToken`). Nothing about the swap itself changed: the
quote came from the on-chain QuoterV2, the send was preceded by a relay
dry run (simulated out exactly 53.936414 SAUCE, gas estimate 193,946),
and the result was verified against the mirror node (balance delta +
transaction record), not against the relay's word.

## How to verify (no key, no login)

1. SAUCE balance: `https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.11708454/tokens`
   — `0.0.1183558`, balance `53936414` (6 decimals = 53.936414 SAUCE).
2. Swap tx: `https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7314364-1796274546-327970840`
   — `ETHEREUMTRANSACTION`, `SUCCESS`, `charged_tx_fee` 33157969 tinybars,
   `entity_id` `0.0.1414040` (the router).
3. Association tx: `https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.7314364-1796274372-896786325`
   — `SUCCESS`, fee 122866380 tinybars.
4. Account: https://hashscan.io/testnet/account/0.0.11708454

## Files

- `agent/src/hedera-defi-swap.ts` — verified contract IDs, path encoding,
  slippage math, calldata builders, quote (relay), dry run, SDK + relay
  execution, mirror-node verification.
- `agent/src/defi-swap.ts` — runner: `npm run hedera:defi-quote` (dry run),
  `npm run hedera:swap` (SDK/gRPC path — blocked on this VM),
  `npm run hedera:swap-relay` (the path that ran),
  `npm run hedera:defi-status` (read-only balances).
- `agent/test/hedera-defi-swap.test.ts` — path encoding, slippage math,
  calldata build + decode, URL builders, relay unit conversions (17 tests).
- `agent/data/hedera-defi-swap.json` — the executed record (quote, both
  tx IDs + fees, verification).

## Cost (testnet HBAR only, $0 real money)

| Step | Fee (testnet HBAR) |
| --- | --- |
| SAUCE association (one-time, HTS precompile) | 1.2286638 |
| Swap (router call, gas used 196,201) | 0.33157969 |
| **Total** | **1.56024349** |

The 1 HBAR of principal is not "spent" — it became 53.936414 SAUCE held
by the same account. At the live testnet HBAR price ($0.0500777, SaucerSwap
test API, 3 Dec 2026), the whole action cost ~$0.08 of testnet HBAR.
