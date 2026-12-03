# ENS Identity — StockPilot Markets (prepared, NOT registered)

Status: **PREPARATION ONLY — 3 Dec 2026 (Day 4).** Nothing on this
page has been registered, paid for, or written on-chain. Registration
costs real money and needs the user's explicit approval; this document
is the complete preparation so that approval can be a single yes.

## The name

**Primary candidate: `stockpilotmarkets.eth`**

| Check (3 Dec 2026, ~02:13 UTC) | Result |
| --- | --- |
| Resolves to an address? (`getEnsAddress`) | No — `null` (unregistered) |
| v1 `BaseRegistrar.available(labelhash)` | `true` |
| v2 `ETHRegistrar.isAvailable(label)` | `true` |
| Checked via | `https://ethereum-rpc.publicnode.com` (free public mainnet RPC) |
| 1-year cost, ENSv2 registrar (`getRegisterPrice`, USDC) | **$8.000021 USDC + $0 premium** |
| 1-year cost, v1 controller (`rentPrice`) | **0.002999742022189442 ETH** (live contract quote; ENS docs list $5/year for 5+ character names) |

Backup names, also verified available the same way (both registrars,
same check): `stockpilot-markets.eth` and `stockpilotagent.eth`.
The primary is preferred: no hyphen, echoes the repo name
(`stockpilot-markets`) as one word, and reads as one word.

### Why the ENSv2 price is the one to budget

ENS's current registration path is the ENSv2 `ETHRegistrar`
(`0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81`), which charges in
USDC/DAI — **$8/year for a 5+ character name**, no premium on this
label. The v1 `ETHRegistrarController`
(`0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547`) still answers
`rentPrice` (0.0030 ETH/year, the old $5/year list price), but v1
registration is the legacy path. Budget **~$8 USDC for the name plus
mainnet gas for the two registration transactions (commit + register)**;
gas varies with congestion and is quoted live in the ENS app at
registration time — no gas has been paid and no payment is included
in this estimate.

### Live lookup retry (Day-1 open item — RESOLVED)

Day 1's `vitalik.eth` lookup failed twice via `cloudflare-eth.com`
(15 s timeout, then a `resolveWithGateways` revert). Retried Day 4
with alternate free public mainnet RPCs (`agent/src/ens-check-day4.ts`,
report: `agent/data/ens-check-day4.json`):

| RPC | Result |
| --- | --- |
| `https://eth.llamarpc.com` | **FAILED** — HTTP 525 (SSL handshake error from this VM), after 3,638 ms |
| `https://ethereum-rpc.publicnode.com` | **OK — `vitalik.eth` → `0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045` in 675 ms** (matches the known address) |

The viem ENS read path works; the Day-1 failure was the RPC, not the
code. `ethereum-rpc.publicnode.com` is now the recorded working
mainnet RPC for ENS reads (a third RPC, `eth.drpc.org`, was not tried
— the retry stops at the first success).

## Text records to set after registration

| Key | Value | Notes |
| --- | --- | --- |
| `description` | `StockPilot Markets — deterministic paper-trading agent for Coinbase tokenized stocks (virtual $10,000), trades sized from live Uniswap v3 pool liquidity on Base Sepolia, every trade journaled on-chain. ETHGlobal Agentic Markets, Continuity Track.` | Standard ENS key |
| `url` | `https://github.com/sadiomonro-boop/stockpilot-markets` | Standard ENS key |
| `strategy` | `0xc8f671992e80319a84c92928093318cb8c655b396eeab8c32b47e2959230df46` | keccak256 of the canonical strategy-v2 config (params + universe). Recompute with `computeStrategyHash()` in `agent/src/identity.ts` whenever the strategy changes, and update this record with it. |
| `journal` | `0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4` | TradeJournal v1 on Base Sepolia (chain 84532). Explorer: https://sepolia.basescan.org/address/0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4 |
| `agent` | `yanzpw17.ai` | Agent ID (Binance Agentic Wallet / SPACE ID) |
| `wallet` | `0xF34c2A37e64F4F7B7e0920E008EB121599441F4c` | Agent EVM wallet (Binance Agentic Wallet) — also the address record the name should resolve to |

Resolver: the default ENS public resolver (set automatically by the
ENS app at registration). Records are set in the ENS app
(`app.ens.domains`) after registration, or by contract calls from the
name's owner/controller. Setting the address record points the name at
the agent wallet; setting records requires a signing step from the
name's owner — a user-approved step, not done here.

## Registration steps (for the user — NOT executed)

1. **Decide the owner wallet.** The name's owner should be a wallet
   the user controls long-term. The agent wallet
   (`0xF34c…1F4c`, Binance Agentic Wallet) is the natural owner for an
   agent identity, but it is operated via the `baw` CLI, not a browser
   wallet — confirm with the user which wallet registers and owns the
   name before any step. No wallet is linked or connected here.
2. **Fund it:** ~$8 USDC (1 year) + ETH for gas on Ethereum mainnet.
3. **Register:** `app.ens.domains` → search `stockpilotmarkets.eth` →
   1 year → commit → wait ~60 s → register. (Two transactions.)
4. **Set the address record** to the agent wallet
   `0xF34c2A37e64F4F7B7e0920E008EB121599441F4c`.
5. **Set the text records** from the table above.
6. **Optional:** set the name as the wallet's primary name (reverse
   record) so it shows as the agent's identity everywhere.

## How the identity is already wired into the code (Day 4)

No registration was needed for any of this — the identity is carried
as data, labelled `planned` until the name exists on-chain:

- `agent/src/identity.ts` — `AGENT_ENS_NAME`, `AGENT_ENS_STATUS`
  (`"planned"`), `AGENT_WALLET`, `AGENT_ID`, `agentIdentity()`,
  `parseEnsAddressResult()` (mocked/live resolver parsing),
  `computeStrategyHash()`, `formatJournalReason()`.
- `agent/src/market-data.ts` — every `MarketSnapshot` carries
  `agentIdentity` (see `assembleSnapshot`).
- `agent/src/portfolio.ts` — every `ExecutedTrade` produced by
  `applyTrade` carries `agentIdentity`.
- `agent/src/journal.ts` — `buildJournalEntryV2()` builds the v2
  journal entry; `recordTradeOnChain()` writes it (see below).
- Tests: `agent/test/identity.test.ts` (15 tests, mocked — no network).

## TradeJournal v2 — decision: METADATA-ONLY, no redeploy

**Decision (Day 4): do NOT redeploy the TradeJournal. The v2 entry
format is metadata-only and works with the deployed v1 contract.**

Reasoning:

- The v1 contract (`0x91e643Be…0F4`, Base Sepolia, 30 live entries)
  stores `(symbol, isBuy, amount, price, reasonHash)` and has no
  agent field. Adding one would require a new contract, a redeploy
  (gas + a wallet/owner step), and a migration story for the 30 live
  entries.
- The agent's name is **constant across every trade** — it is not
  per-trade data. Storing a constant per trade wastes gas; what a
  constant needs is a commitment, and the contract already has one:
  `reasonHash`.
- So the v2 format keeps the v1 on-chain arguments byte-for-byte and
  embeds the identity in the human-readable reason string:
  `[stockpilotmarkets.eth] <reason>`. The stored `reasonHash` is the
  keccak256 of that prefixed string, so anyone can recompute it from
  the published trade record + the published identity and verify
  which agent made the trade.

No v2 contract was written: a redeploy cannot be tested on this VM
(`forge` is not installed, same as Days 1–3), and — more importantly —
no redeploy is needed. If a future requirement ever needs a real
on-chain agent field (e.g. several agents sharing one journal), that
is a Day 6+ decision with a fresh contract, not a Day-4 one.

**Verification rule — two formats exist on-chain:**

- Entries written before Day 4 (the 30 live entries) use v1:
  `reasonHash = keccak256(trade.reason)`.
- Entries from Day 4 on use v2:
  `reasonHash = keccak256("[" + ensName + "] " + trade.reason)`.
- A verifier tries v1 first, then v2. Both are covered by tests in
  `agent/test/identity.test.ts`.

## Evidence

- Live check script: `agent/src/ens-check-day4.ts`
  (`npm run ens:check` — read-only, no wallet, no transactions).
- Live check report (JSON): `agent/data/ens-check-day4.json`.
- Identity module: `agent/src/identity.ts`.
- V2 entry builder: `buildJournalEntryV2` in `agent/src/journal.ts`.
