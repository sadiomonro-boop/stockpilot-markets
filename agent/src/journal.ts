// Sepolia TradeJournal writer. The journal is the verifiable on-chain
// mirror of the paper trades: one recordTrade() call per executed trade.
// Testnet only (Base Sepolia). The key is read ONLY from the environment
// (TRADE_JOURNAL_KEY) at run time — never from a file, never printed.

import { existsSync, readFileSync } from "node:fs";
import {
  createPublicClient,
  createWalletClient,
  http,
  keccak256,
  toHex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { SEPOLIA_RPC } from "./config.js";
import { agentIdentity, formatJournalReason } from "./identity.js";
import type { AgentIdentity } from "./identity.js";
import type { ExecutedTrade } from "./types.js";

export const TRADE_JOURNAL_ABI = [
  {
    inputs: [
      { name: "symbol", type: "string" },
      { name: "isBuy", type: "bool" },
      { name: "amount", type: "uint256" },
      { name: "price", type: "uint256" },
      { name: "reasonHash", type: "bytes32" },
    ],
    name: "recordTrade",
    outputs: [{ name: "id", type: "uint256" }],
    stateMutability: "nonpayable",
    type: "function",
  },
] as const;

/** keccak256 of the UTF-8 reason string — deterministic, reproducible. */
export function reasonHash(reason: string): `0x${string}` {
  return keccak256(toHex(reason));
}

/** Pending nonce for an address on Base Sepolia (includes mempool txs). */
export async function getPendingNonce(address: `0x${string}`): Promise<number> {
  const client = createPublicClient({
    chain: baseSepolia,
    transport: http(SEPOLIA_RPC),
  });
  return client.getTransactionCount({ address, blockTag: "pending" });
}

/** Record one executed trade on-chain. Returns the tx hash.
 *  amount: token units with 8 decimals (B20 decimals). price: USD with 8
 *  decimals (Chainlink style). Pass an explicit `nonce` when several
 *  writes are sent in quick succession — the node can hand out a stale
 *  pending nonce otherwise (observed: 3/10 writes failed that way).
 *  Pass `identity` (Day 4) to write the v2 entry format: the reason is
 *  prefixed with the agent's ENS name (see buildJournalEntryV2) so the
 *  on-chain reasonHash commits to the agent identity too. The on-chain
 *  arguments are identical to v1 — no contract change needed. */
export async function recordTradeOnChain(
  contractAddress: `0x${string}`,
  privateKey: `0x${string}`,
  trade: ExecutedTrade,
  opts?: { nonce?: number; identity?: AgentIdentity },
): Promise<string> {
  const account = privateKeyToAccount(privateKey);
  const wallet = createWalletClient({
    account,
    chain: baseSepolia,
    transport: http(SEPOLIA_RPC),
  });
  const entry = buildJournalEntryV2(trade, opts?.identity ?? agentIdentity());
  const hash = await wallet.writeContract({
    address: contractAddress,
    abi: TRADE_JOURNAL_ABI,
    functionName: "recordTrade",
    args: [entry.symbol, entry.isBuy, entry.amount, entry.price, entry.reasonHash],
    ...(opts?.nonce !== undefined ? { nonce: opts.nonce } : {}),
  });
  return hash;
}

/** TradeJournal v2 entry format (Day 4 decision: METADATA-ONLY, no
 *  redeploy — see ENS-IDENTITY.md §TradeJournal v2).
 *
 *  The v1 contract stores (symbol, isBuy, amount, price, reasonHash)
 *  and has no agent field. Adding one would need a new contract, a
 *  redeploy, a new owner key step, and a migration of the 30 live
 *  entries — for a value that is CONSTANT across every trade (the
 *  agent's name), which is exactly what a hash commitment is for.
 *  Instead the v2 format keeps the v1 on-chain arguments byte-for-byte
 *  and embeds the identity in the human-readable reason string:
 *  `[stockpilotmarkets.eth] <reason>`. The stored reasonHash is the
 *  keccak256 of that prefixed string, so anyone can recompute it from
 *  the trade record + the published identity and verify which agent
 *  made the trade. Pure function: no network, fully unit-testable.
 *
 *  Verification rule (important — two formats exist on-chain): the 30
 *  entries written before Day 4 use the v1 format, reasonHash =
 *  keccak256(trade.reason). Entries from Day 4 on use v2, reasonHash =
 *  keccak256(`[${ensName}] ` + trade.reason). A verifier tries v1
 *  first, then v2. */
export interface JournalEntryV2 {
  symbol: string;
  isBuy: boolean;
  /** Token units, 8 decimals (B20 style). */
  amount: bigint;
  /** USD, 8 decimals (Chainlink style). */
  price: bigint;
  /** The v2 reason string: `[<ensName>] <trade.reason>`. */
  reason: string;
  /** keccak256 of `reason` — the value stored on-chain. */
  reasonHash: `0x${string}`;
  /** The identity the entry is attributed to. */
  agentIdentity: AgentIdentity;
}

export function buildJournalEntryV2(
  trade: ExecutedTrade,
  identity: AgentIdentity = agentIdentity(),
): JournalEntryV2 {
  const reason = formatJournalReason(identity, trade.reason);
  return {
    symbol: trade.symbol,
    isBuy: trade.side === "BUY",
    amount: BigInt(Math.round(trade.tokens * 1e8)),
    price: BigInt(Math.round(trade.price * 1e8)),
    reason,
    reasonHash: reasonHash(reason),
    agentIdentity: identity,
  };
}

/** Read the deployed journal address from contracts/deployment-sepolia.json.
 *  Returns null when the contract is not deployed yet (journal is skipped,
 *  paper trades still run locally). */
export function readDeployment(
  path: string,
): { address: `0x${string}`; txHash?: string; chainId?: number } | null {
  try {
    if (!existsSync(path)) return null;
    const raw = JSON.parse(readFileSync(path, "utf8")) as {
      address?: string;
      txHash?: string;
      chainId?: number;
    };
    if (!raw.address || !raw.address.startsWith("0x")) return null;
    return {
      address: raw.address as `0x${string}`,
      txHash: raw.txHash,
      chainId: raw.chainId,
    };
  } catch {
    return null;
  }
}
