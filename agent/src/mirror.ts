// HCS mirror runner (Day 6, ETHGlobal Agentic Markets).
//
//   npm run mirror
//
// Submits one Hedera Consensus Service message per TradeJournal v2
// journal entry from the Day-5 cycle records (agent/data/cycle-*.json)
// to a testnet HCS topic, then verifies the messages by reading the
// topic back from the public testnet mirror node.
//
// TESTNET ONLY, throwaway project keypair only (see hedera-keygen.ts).
// No user wallet is ever touched; no mainnet; nothing is spent except
// testnet HBAR from the faucet.
//
// State lives in agent/data/hedera-mirror.json (topic ID + one record
// per mirrored entry: sequence number, tx ID, HashScan link). Re-runs
// are idempotent: entries whose reasonHash is already in the state
// file are skipped, so a re-run only mirrors new cycles.
//
// Exit codes: 0 = all pending entries mirrored + verified; 1 = the
// testnet account is missing/unfunded (faucet step not done yet) or
// another fatal error — the exact error is printed and NOTHING is
// faked: no topic, no sequence number, no HashScan link is recorded
// unless the network actually returned it.

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import {
  buildMirrorMessage,
  createHederaMirrorSubmitter,
  hashscanMessageUrl,
  hashscanTopicUrl,
  MIRROR_TOPIC_MEMO,
  readTopicMessages,
  resolveOperatorAccountId,
} from "./hedera-mirror.js";
import type { MirrorTradeInput } from "./hedera-mirror.js";
import type { MirrorSubmitter } from "./hedera-mirror.js";

const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/src
const AGENT_DIR = join(HERE, "..", "..");
const CYCLE_DATA_DIR = join(AGENT_DIR, "data");
const MIRROR_STATE_PATH = join(CYCLE_DATA_DIR, "hedera-mirror.json");

const DEFAULT_KEY_PATH = join(
  process.env.HOME ?? "~",
  "workspace",
  "ethglobal-agentic-markets",
  "hedera-testnet-key.json",
);

export interface MirrorStateEntry {
  cycle: number;
  symbol: string;
  side: "BUY" | "SELL";
  reasonHash: string;
  sequenceNumber: number;
  transactionId: string;
  hashscanUrl: string;
  mirroredAt: string;
}

export interface MirrorState {
  version: 1;
  network: "hedera-testnet";
  topicId: string | null;
  topicMemo: string;
  operatorAccountId: string;
  entries: MirrorStateEntry[];
}

function loadMirrorState(): MirrorState | null {
  if (!existsSync(MIRROR_STATE_PATH)) return null;
  try {
    return JSON.parse(readFileSync(MIRROR_STATE_PATH, "utf8")) as MirrorState;
  } catch {
    return null;
  }
}

function saveMirrorState(state: MirrorState): void {
  writeFileSync(MIRROR_STATE_PATH, JSON.stringify(state, null, 2), "utf8");
}

interface CycleRecord {
  cycle: number;
  decision: {
    trades: {
      symbol: string;
      side: "BUY" | "SELL";
      tokens: number;
      price: number;
      valueUsd: number;
      at: string;
      cycle: number;
    }[];
  };
  journalEntries: { reason: string; reasonHash: `0x${string}`; symbol: string }[];
}

/** Collect every (trade, journal entry) pair from the cycle records,
 *  in cycle order. The journal entry at the same index as the trade
 *  is that trade's entry (see cycle.ts: entries are built from the
 *  executed trades in order). */
export function collectMirrorInputs(): MirrorTradeInput[] {
  const files = readdirSync(CYCLE_DATA_DIR)
    .filter((f) => /^cycle-\d+\.json$/.test(f))
    .sort();
  const inputs: MirrorTradeInput[] = [];
  for (const file of files) {
    const record = JSON.parse(
      readFileSync(join(CYCLE_DATA_DIR, file), "utf8"),
    ) as CycleRecord;
    const trades = record.decision?.trades ?? [];
    const entries = record.journalEntries ?? [];
    if (trades.length !== entries.length) {
      throw new Error(
        `${file}: ${trades.length} trades but ${entries.length} journal entries — refusing to guess the pairing`,
      );
    }
    for (let i = 0; i < trades.length; i++) {
      const t = trades[i];
      const e = entries[i];
      if (t.symbol !== e.symbol) {
        throw new Error(
          `${file} index ${i}: trade symbol ${t.symbol} != journal symbol ${e.symbol}`,
        );
      }
      inputs.push({
        cycle: t.cycle,
        at: t.at,
        symbol: t.symbol,
        side: t.side,
        tokens: t.tokens,
        priceUsd: t.price,
        valueUsd: t.valueUsd,
        reason: e.reason,
        reasonHash: e.reasonHash,
      });
    }
  }
  return inputs;
}

async function main(): Promise<void> {
  const keyPath = process.env.HEDERA_MIRROR_KEY_PATH ?? DEFAULT_KEY_PATH;
  if (!existsSync(keyPath)) {
    console.error(
      `No Hedera testnet key file at ${keyPath}.\n` +
        "Generate one first: npm run hedera:keygen (throwaway testnet keypair, mode 600).",
    );
    process.exit(1);
  }
  const key = JSON.parse(readFileSync(keyPath, "utf8")) as {
    accountId: string;
    evmAddress: string;
    privateKeyDer: string;
  };
  if (!key.accountId || !key.privateKeyDer) {
    console.error(`Key file ${keyPath} is missing accountId/privateKeyDer.`);
    process.exit(1);
  }

  const inputs = collectMirrorInputs();
  console.log(`\n=== Hedera HCS mirror (testnet) ===\n`);
  // The key file stores the alias form (0.0.a9d5...); the network and
  // every ID check use the numeric form — resolve it via the mirror
  // node (REST, no gRPC) before anything else touches the network.
  const operatorAccountId = await resolveOperatorAccountId(key.accountId);
  console.log(`Operator (throwaway testnet account): ${operatorAccountId}`);
  console.log(`Journal entries to mirror: ${inputs.length}`);

  const prior = loadMirrorState();
  const mirroredHashes = new Set((prior?.entries ?? []).map((e) => e.reasonHash));
  const pending = inputs.filter((i) => !mirroredHashes.has(i.reasonHash));
  console.log(`Already mirrored: ${inputs.length - pending.length} | Pending: ${pending.length}`);
  if (prior?.topicId) console.log(`Topic (from state): ${prior.topicId} — ${hashscanTopicUrl(prior.topicId)}`);

  const submitter: MirrorSubmitter = createHederaMirrorSubmitter(
    operatorAccountId,
    key.privateKeyDer,
  );
  try {
    // 1. The account must exist AND be funded before anything else.
    //    A hollow account the faucet has not created yet fails here
    //    with the network's exact error — recorded, not worked around.
    let balanceTinybars: bigint;
    try {
      balanceTinybars = await submitter.getOperatorBalanceTinybars();
    } catch (err) {
      console.error(
        `\nMIRROR BLOCKED — operator account ${operatorAccountId} cannot be read:\n` +
          `  ${err instanceof Error ? err.message : String(err)}\n` +
          `This means the faucet step has not been done yet: paste the EVM address\n` +
          `  0x${key.evmAddress}\n` +
          `into https://faucet.hedera.com (RECEIVE 100 TESTNET HBAR) from a browser,\n` +
          `then re-run npm run mirror. No topic was created, nothing was submitted.`,
      );
      process.exit(1);
    }
    console.log(`Operator balance: ${(Number(balanceTinybars) / 1e8).toFixed(4)} testnet HBAR`);
    if (balanceTinybars <= 0n) {
      console.error(
        `\nMIRROR BLOCKED — operator account ${operatorAccountId} has 0 testnet HBAR.\n` +
          `Fund it at https://faucet.hedera.com with EVM address 0x${key.evmAddress}, then re-run.`,
      );
      process.exit(1);
    }

    // 2. Topic: reuse the saved one, else create it.
    let topicId = prior?.topicId ?? null;
    if (!topicId) {
      topicId = await submitter.createTopic(MIRROR_TOPIC_MEMO);
      console.log(`Topic created: ${topicId} — ${hashscanTopicUrl(topicId)}`);
    }

    // 3. One message per pending entry.
    const state: MirrorState = prior ?? {
      version: 1,
      network: "hedera-testnet",
      topicId,
      topicMemo: MIRROR_TOPIC_MEMO,
      operatorAccountId,
      entries: [],
    };
    state.topicId = topicId;
    for (const input of pending) {
      const message = buildMirrorMessage(input);
      const { sequenceNumber, transactionId } = await submitter.submitMessage(topicId, message);
      const entry: MirrorStateEntry = {
        cycle: input.cycle,
        symbol: input.symbol,
        side: input.side,
        reasonHash: input.reasonHash,
        sequenceNumber,
        transactionId,
        hashscanUrl: hashscanMessageUrl(topicId, sequenceNumber),
        mirroredAt: new Date().toISOString(),
      };
      state.entries.push(entry);
      console.log(
        `  mirrored cycle ${input.cycle} ${input.side} ${input.symbol} ` +
          `-> seq ${sequenceNumber} (${transactionId})`,
      );
      saveMirrorState(state); // persist after each message — a crash mid-run loses nothing
    }

    // 4. Verify by reading the topic back from the public mirror node.
    const readBack = await readTopicMessages(topicId, 100);
    const readBackSeqs = new Set(readBack.map((m) => m.sequenceNumber));
    const missing = state.entries.filter((e) => !readBackSeqs.has(e.sequenceNumber));
    if (missing.length > 0) {
      console.error(
        `\nVERIFY FAILED — ${missing.length} submitted message(s) not visible on the mirror node yet: ` +
          missing.map((e) => `seq ${e.sequenceNumber}`).join(", "),
      );
      process.exit(1);
    }
    console.log(
      `\nVerified: ${state.entries.length}/${state.entries.length} mirrored entries readable ` +
        `on the testnet mirror node (topic ${topicId}).`,
    );
    console.log(`Topic: ${hashscanTopicUrl(topicId)}`);
    console.log(`State: agent/data/hedera-mirror.json`);
  } finally {
    submitter.close();
  }
}

const isMain =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error("MIRROR FATAL:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
