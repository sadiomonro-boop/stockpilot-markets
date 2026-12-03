# Hedera HCS Mirror — StockPilot Markets trade journal

**Status (3 Dec 2026): LIVE — 20/20 journal entries mirrored and
verified.** Topic
[`0.0.11709561`](https://hashscan.io/testnet/topic/0.0.11709561)
(memo "StockPilot Markets - trade journal mirror"), sequences 1–20,
every reasonHash on the topic matching the journal entries
(`agent/data/cycle-1.json` + `cycle-2.json`) and the state file
(`agent/data/hedera-mirror.json`). Total cost 0.2338 testnet HBAR for
the 20 messages (topic create 0.199 HBAR). Nothing is faked: the
transport finding and the exact verification are in §Status.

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

## Status — LIVE (3 Dec ~12:40 WIB), 20/20 verified

The mirror ran live 3 Dec 2026 and is verified by an independent
read-back (not the runner's word): the public mirror node returns 20
messages on topic `0.0.11709561`, sequences 1–20, each a valid trade
message (`v: 1`, `kind: "trade"`, `agent: "stockpilotmarkets.eth"`,
66-char `reasonHash`), and the sorted reasonHash set on the topic
equals the sorted set in `agent/data/hedera-mirror.json` and in the
journal files — 20 = 20 = 20. First consensus timestamp
1796275602.225883251, last 1796275628.498788921. Operator balance
after the run: 97.00699395 testnet HBAR.

**How it got unblocked.** The user claimed 100 testnet HBAR from his
phone on the Hedera faucet (3 Dec ~10:07 WIB); account
`0.0.11708454` was created with the grant. The original blocker was
not funding but transport: the SDK's balance query returned BUSY on
every testnet node from this VM (probed 3 Dec, 10 attempts, all
BUSY), and the 12:30 WIB retry cron was removed because a blind
re-run would fail the same way.

**The transport finding (checked against the official Hedera docs,
docs.hedera.com/evm/development/deploying, 3 Dec): there is NO HCS
precompile.** Hedera's system contracts as precompiles are only HTS
`0x167`, Exchange Rate `0x168`, PRNG `0x169` — HCS has no EVM entry
point, so the mirror CANNOT be submitted through the testnet
JSON-RPC relay the way the DeFi swap was. The working split, proven
live in this run:

- **Submits** (topic create, message submit) go through the Hedera
  SDK over gRPC — a probe `TopicCreateTransaction` reached the
  network and returned receipt SUCCESS with topic ID `0.0.11709561`
  (tx `0.0.11708454@1796275227.859957495`). Submits work; only the
  balance query is BUSY.
- **Reads** (operator balance, topic read-back) go through the public
  mirror-node REST API, never gRPC — `agent/src/hedera-mirror.ts`
  now reads the balance via
  `/api/v1/accounts/<id>` (`readOperatorBalanceTinybarsRest`) and
  resolves the key file's alias-form account ID
  (`0.0.a9d5...`) to the numeric `0.0.11708454` via the same API
  (`resolveOperatorAccountId`, in the runner before the submitter is
  built). Sequence numbers come from the submit receipt with a
  mirror-node read-back fallback (match by reasonHash), so a BUSY
  receipt query can never leave a submitted message unrecorded.

One timing note from the run: the first `npm run mirror` submitted
all 20 messages but its final verification read the topic before the
mirror node had caught up with sequence 20 and exited 1 — the state
file already held all 20 entries, so a re-run 20 s later verified
20/20 with 0 new submits. The runner is idempotent; a re-run never
re-submits a recorded entry.

History (kept for the record): the first `npm run mirror`
(3 Dec ~09:45 WIB) stopped cleanly at the balance check with
`INVALID_ACCOUNT_ID` — the account did not exist yet because the
faucet step had not been done. The faucet cannot be driven from this
VM (`https://faucet.hedera.com` sits behind a Cloudflare bot
challenge; `curl` gets HTTP 403), so the claim was the user's one
phone step.

## Cost (testnet HBAR only, $0 real money)

| Step | Published fee | This mirror (actual, 3 Dec) |
| --- | --- | --- |
| Topic create (once) | ~$0.02 | 0.199 HBAR (100 → 97.2408 after create) |
| ConsensusSubmitMessage | $0.0008/message (Hedera fee schedule, Jan 2026) | 20× = 0.2338 HBAR total (~0.0117/message) |
| Faucet grant | free | 100 testnet HBAR |

Operator balance after the run: 97.00699395 testnet HBAR.

## Files

- `agent/src/hedera-mirror.ts` — message build, digest, topic-ID
  validation, HashScan/mirror-node URLs, SDK submitter (submits via
  gRPC, balance + alias resolution via mirror-node REST), mirror-node
  read-back.
- `agent/src/mirror.ts` — runner (`npm run mirror`).
- `agent/src/hedera-keygen.ts` — throwaway keypair generator
  (`npm run hedera:keygen`).
- `agent/test/hedera-mirror.test.ts` — message build, digest, URL
  builders, REST balance/alias-resolution (stubbed fetch), mocked
  topic plumbing (13 tests).
- `agent/test/e2e.test.ts` — snapshot → cycle → dashboard →
  mirror-message pipeline, live-pool + null-pool paths (3 tests).
- `agent/data/hedera-mirror.json` — mirror state (topic
  `0.0.11709561`, 20 entries, sequences 1–20).
