// Agent identity (Day 4, ETHGlobal Agentic Markets).
//
// StockPilot Markets' planned ENS identity. PREPARATION ONLY: the name
// `stockpilotmarkets.eth` was verified AVAILABLE on-chain 3 Dec 2026
// (v1 BaseRegistrar.available + v2 ETHRegistrar.isAvailable both true,
// via https://ethereum-rpc.publicnode.com — see
// agent/data/ens-check-day4.json), but it is NOT registered yet.
// Registration costs real money (~$8 USDC/year on the ENSv2 registrar
// + mainnet gas) and needs the user's explicit approval — see
// ENS-IDENTITY.md. Until then every identity field in this module is
// labelled `planned`, never `registered`, and no code here touches a
// wallet or sends a transaction.
//
// What this module provides:
//   - the planned identity (ENS name + agent wallet + Agent ID),
//   - parseEnsAddressResult(): validate/normalise a mocked or live
//     resolver response into a checksummed address or null,
//   - computeStrategyHash(): the deterministic keccak256 of the
//     strategy-v2 configuration — the value the ENS text record
//     `strategy` will carry once the name is registered,
//   - formatJournalReason(): the TradeJournal v2 entry format — the
//     identity rides in the human-readable reason string, whose
//     keccak256 is what lands on-chain (see journal.ts).

import { getAddress, keccak256, toHex } from "viem";
import { STRATEGY, UNIVERSE } from "./config.js";

/** The ONE primary candidate name (Day 4 decision). Verified available
 *  3 Dec 2026; the hyphenated `stockpilot-markets.eth` and
 *  `stockpilotagent.eth` are also free but are backups only. */
export const AGENT_ENS_NAME = "stockpilotmarkets.eth" as const;

/** Registration status of AGENT_ENS_NAME. "planned" until the user
 *  approves and pays for registration; then "registered". */
export const AGENT_ENS_STATUS = "planned" as const;

/** The agent's EVM wallet — the Binance Agentic Wallet (Agent ID
 *  yanzpw17.ai), approved by the user 3 Dec 2026 as the agent wallet
 *  for this event. Public address; no key material anywhere. */
export const AGENT_WALLET =
  "0xF34c2A37e64F4F7B7e0920E008EB121599441F4c" as const;

/** The agent's Agent ID (Binance Agentic Wallet / SPACE ID). */
export const AGENT_ID = "yanzpw17.ai" as const;

/** The TradeJournal contract the agent writes to (Base Sepolia v1). */
export const TRADE_JOURNAL_ADDRESS =
  "0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4" as const;

export interface AgentIdentity {
  /** Planned ENS name (e.g. "stockpilotmarkets.eth"). */
  ensName: string;
  /** "planned" until the name is actually registered on-chain. */
  ensStatus: "planned" | "registered";
  /** Agent wallet address (EVM). */
  wallet: `0x${string}`;
  /** Agent ID (e.g. "yanzpw17.ai"). */
  agentId: string;
  /** TradeJournal contract the agent writes to. */
  journalContract: `0x${string}`;
}

/** The agent's identity as it should appear in snapshots and journal
 *  entries. A fresh object each call (no shared mutable state). */
export function agentIdentity(): AgentIdentity {
  return {
    ensName: AGENT_ENS_NAME,
    ensStatus: AGENT_ENS_STATUS,
    wallet: AGENT_WALLET,
    agentId: AGENT_ID,
    journalContract: TRADE_JOURNAL_ADDRESS,
  };
}

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;

/** Parse one ENS address-resolution result into a checksummed address
 *  or null. Accepts the raw value a resolver (live or mocked) returns:
 *    - null / undefined  -> null (name unregistered or no record set)
 *    - the zero address  -> null (ENS uses it for "no address")
 *    - a 40-hex-char address (any case) -> its EIP-55 checksum form
 *  Anything else (wrong length, non-hex, non-string) throws a
 *  TypeError — a resolver returning garbage must fail loudly, never
 *  silently become a null that looks like "unregistered". */
export function parseEnsAddressResult(value: unknown): `0x${string}` | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") {
    throw new TypeError(`ENS resolution result must be a string or null, got ${typeof value}`);
  }
  if (!/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new TypeError(`ENS resolution result is not a valid address: ${value}`);
  }
  if (value.toLowerCase() === ZERO_ADDRESS) return null;
  return getAddress(value);
}

/** Deterministic hash of the strategy-v2 configuration: the exact value
 *  the ENS text record `strategy` will carry. Canonical JSON over the
 *  strategy parameters (including the Day-3 sizing cap) + the traded
 *  universe (symbols only, in config order), hashed with keccak256.
 *  Recompute any time the strategy changes and update the text record
 *  with it. */
export function computeStrategyHash(): `0x${string}` {
  const canonical = JSON.stringify({
    version: 2,
    strategy: STRATEGY,
    universe: UNIVERSE.map((u) => u.symbol),
  });
  return keccak256(toHex(canonical));
}

/** The TradeJournal v2 entry format (metadata-only — see journal.ts
 *  and ENS-IDENTITY.md): the agent identity is prefixed to the
 *  human-readable reason, so the on-chain reasonHash commits to both
 *  the trade reason AND the agent that made it, with no contract
 *  change. The prefix is stable and machine-parseable:
 *  `[<ensName>] <reason>` (e.g. `[stockpilotmarkets.eth] BUY …`). */
export function formatJournalReason(
  identity: AgentIdentity,
  reason: string,
): string {
  return `[${identity.ensName}] ${reason}`;
}
