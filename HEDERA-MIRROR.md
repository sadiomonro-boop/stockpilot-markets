# Hedera HCS Mirror — StockPilot Markets trade journal

**Status (3 Dec 2026): code complete, live mirror PENDING a funded
testnet account.** Nothing below is faked: no topic exists yet, no
message has been submitted, no sequence number is claimed. The exact
blocker and the one step that unblocks it are in §Status.

## What it is

A second, independent, timestamped audit trail for the same paper
trades the Base Sepolia `TradeJournal` records: one Hedera Consensus
Service (HCS) message per journal entry, on **Hedera testnet only**,
in a topic owned by a throwaway project keypair. HCS gives every entry
a consensus timestamp and a sequence number that anyone can read back
from the public mirror node or HashScan — no key, no login.

Why this exists (the "Built on Hedera" story): the journal is
verifiable in two places, and the two trails cross-check — every HCS
message carries the same `reasonHash` (keccak256) the TradeJournal v2
entry stores on Base Sepolia, so anyone can recompute it from the
trade record and confirm both trails describe the same trade by the
same agent (`stockpilotmarkets.eth`, planned ENS name).

## Design

- **One message per journal entry** (not a batched digest). HCS is a
  per-message audit trail: one entry, one sequence number. At the
  published $0.0008/message (Hedera fee schedule, Jan 2026), the 20
  Day-5 entries cost ~$0.016 of testnet HBAR — batching would save
  nothing worth the lost granularity. A batched cycle digest
  (`buildMirrorDigest`) exists in code as a documented alternative
  for a future high-volume mode.
- **Message format** (`agent/src/hedera-mirror.ts`,
  `buildMirrorMessage`): compact JSON, ≤ 1024 bytes (the HCS limit —
  the builder throws instead of truncating, because truncation would
  break the `reasonHash` cross-check). Real example (cycle 1,
  AAPLc — the exact bytes the runner will submit):

```json
{"v":1,"kind":"trade","agent":"stockpilotmarkets.eth","journalContract":"0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4","journalChain":"base-sepolia","network":"hedera-testnet","cycle":1,"at":"2026-12-03T02:23:27.697Z","symbol":"AAPLc","side":"BUY","tokens":0.9988683273821318,"priceUsd":352.2630555,"valueUsd":351.86440904580405,"reason":"[stockpilotmarkets.eth] BUY AAPLc: target 9.50% vs current 0.00% of portfolio ($950.00 vs $0.00); liquidity-sized x0.370 (capped at $351.86 for <=1% price impact)","reasonHash":"0x648bcc8a63ba1a31c77050e54a721b5dee2e4354dc98743b3942cf3b50218593"}
```

- **Topic**: memo `StockPilot Markets - trade journal mirror`,
  created once by the runner and reused (`agent/data/hedera-mirror.json`
  records the topic ID + one row per mirrored entry: cycle, symbol,
  side, `reasonHash`, sequence number, tx ID, HashScan link).
  Re-runs are idempotent — entries whose `reasonHash` is already in
  the state file are skipped.
- **Verification**: after submitting, the runner reads the topic back
  from the public testnet mirror node
  (`https://testnet.mirrornode.hedera.com/api/v1/topics/<id>/messages`)
  and refuses to report success unless every submitted sequence
  number is visible there.

## Keypair (throwaway, testnet only)

- Generated 3 Dec 2026 with `@hashgraph/sdk`
  (`PrivateKey.generateECDSA()`), script `agent/src/hedera-keygen.ts`
  (`npm run hedera:keygen`).
- Stored **outside the repo** at
  `~/workspace/ethglobal-agentic-markets/hedera-testnet-key.json`,
  mode `600`. The private key is never printed, never exported,
  never committed, never reused anywhere else. No user wallet is
  involved — this keypair belongs to the project only.
- EVM address (public — this is what the faucet form needs):
  `0xa9d58949fec8bf411307fddd665108ef69433f3e`
- Hedera account ID the faucet will auto-create from that address:
  `0.0.a9d58949fec8bf411307fddd665108ef69433f3e` (alias form; the
  faucet assigns a numeric ID on creation — the runner reads the
  account by the ID in the key file, so update the file with the
  numeric ID if the faucet reports one).

## Status — live mirror PENDING (exact blocker)

`npm run mirror` was run 3 Dec 2026 ~09:45 WIB. It collected the 20
journal entries from `agent/data/cycle-1.json` + `cycle-2.json`,
then stopped cleanly at the balance check with the network's exact
error:

```
MIRROR BLOCKED — operator account 0.0.a9d58949fec8bf411307fddd665108ef69433f3e cannot be read:
  transaction 0.0.0@1796265872.605673148 failed precheck with status INVALID_ACCOUNT_ID against node account id 0.0.5
```

`INVALID_ACCOUNT_ID` means the account does not exist on testnet
yet — the faucet step has not been done. The faucet itself cannot be
driven from this VM: `https://faucet.hedera.com` (and
`portal.hedera.com`) sit behind a Cloudflare "Just a moment..."
bot challenge — `curl` gets HTTP 403 with the challenge page, and
the form needs a browser session. (The Hedera testnet gRPC/mirror-node
APIs themselves work fine from this VM — the balance query above
reached a testnet node and got a real precheck answer.)

**The one step that unblocks it** (browser session or the user from
his phone, ~1 minute, free):

1. Open https://faucet.hedera.com
2. Paste the EVM address `0xa9d58949fec8bf411307fddd665108ef69433f3e`
   and click **RECEIVE 100 TESTNET HBAR** (auto-creates the account
   with 100 testnet HBAR; no login needed per the Hedera docs).
3. Re-run `npm run mirror` in `agent/` — it creates the topic,
   submits the 20 messages, verifies them on the mirror node, and
   writes `agent/data/hedera-mirror.json` + the HashScan links.

## Cost (testnet HBAR only, $0 real money)

| Step | Published fee | This mirror |
| --- | --- | --- |
| Topic create (once) | ~$0.02 | 1× |
| ConsensusSubmitMessage | $0.0008/message (Hedera fee schedule, Jan 2026) | 20× ≈ $0.016 |
| Faucet grant | free | 100 testnet HBAR |

At the live testnet HBAR price the SaucerSwap test API reported
3 Dec 2026 ($0.0500492/HBAR), the whole mirror costs well under
1 testnet HBAR.

## Files

- `agent/src/hedera-mirror.ts` — message build, digest, topic-ID
  validation, HashScan/mirror-node URLs, SDK submitter, mirror-node
  read-back.
- `agent/src/mirror.ts` — runner (`npm run mirror`).
- `agent/src/hedera-keygen.ts` — throwaway keypair generator
  (`npm run hedera:keygen`).
- `agent/test/hedera-mirror.test.ts` — message build, digest, URL
  builders, mocked topic plumbing (8 tests).
- `agent/test/e2e.test.ts` — snapshot → cycle → dashboard →
  mirror-message pipeline, live-pool + null-pool paths (3 tests).
- `agent/data/hedera-mirror.json` — mirror state (created on the
  first successful run; does not exist yet).
