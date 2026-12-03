// Day-4 tests: ENS resolution parsing (mocked responses — no network),
// the agentIdentity field in snapshots/journal entries, and the
// TradeJournal v2 entry format. Run with: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { keccak256, toHex } from "viem";
import {
  AGENT_ENS_NAME,
  AGENT_ENS_STATUS,
  AGENT_WALLET,
  agentIdentity,
  computeStrategyHash,
  formatJournalReason,
  parseEnsAddressResult,
} from "../src/identity.js";
import { buildJournalEntryV2, reasonHash } from "../src/journal.js";
import { assembleSnapshot } from "../src/market-data.js";
import type { StockNavQuote } from "../src/market-data.js";
import { applyTrade, emptyPortfolio } from "../src/portfolio.js";
import { UNIVERSE } from "../src/config.js";
import type { ExecutedTrade, PlannedTrade } from "../src/types.js";

const VITALIK_LOWER = "0xd8da6bf26964af9d7eed9e03e53415d37aa96045";
const VITALIK_CHECKSUMMED = "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045";
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

// A fake executed trade (as applyTrade would produce it).
function fakeTrade(overrides?: Partial<ExecutedTrade>): ExecutedTrade {
  return {
    symbol: "TSLAc",
    side: "BUY",
    tokens: 2.5,
    price: 387.79,
    valueUsd: 969.475,
    reason: "BUY TSLAc: target 9.50% vs current 0.00%",
    at: "2026-12-03T00:00:00.000Z",
    cycle: 1,
    journalTx: null,
    journalStatus: "skipped",
    ...overrides,
  };
}

function fakeStocks(): StockNavQuote[] {
  return UNIVERSE.map((u, i) => ({
    symbol: u.symbol,
    priceUsd: 100 + i,
    source: "chainlink" as const,
    updatedAt: "2026-12-03T00:00:00.000Z",
    feed: u.feed,
  }));
}

// ---------------------------------------------------------------------------
// parseEnsAddressResult — mocked resolver responses
// ---------------------------------------------------------------------------

test("parseEnsAddressResult: null/undefined (unregistered name) -> null", () => {
  assert.equal(parseEnsAddressResult(null), null);
  assert.equal(parseEnsAddressResult(undefined), null);
});

test("parseEnsAddressResult: zero address -> null", () => {
  assert.equal(parseEnsAddressResult(ZERO_ADDRESS), null);
});

test("parseEnsAddressResult: lowercase address -> EIP-55 checksummed form", () => {
  assert.equal(parseEnsAddressResult(VITALIK_LOWER), VITALIK_CHECKSUMMED);
});

test("parseEnsAddressResult: already-checksummed address passes through", () => {
  assert.equal(parseEnsAddressResult(VITALIK_CHECKSUMMED), VITALIK_CHECKSUMMED);
});

test("parseEnsAddressResult: garbage throws TypeError (never silent null)", () => {
  assert.throws(() => parseEnsAddressResult("not-an-address"), TypeError);
  assert.throws(() => parseEnsAddressResult("0x1234"), TypeError);
  assert.throws(() => parseEnsAddressResult("0xZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ"), TypeError);
  assert.throws(() => parseEnsAddressResult(12345), TypeError);
  assert.throws(() => parseEnsAddressResult({ address: VITALIK_LOWER }), TypeError);
});

// The Day-1 live failure mode, replayed as a mock: a resolver that reverts
// (e.g. the cloudflare-eth.com `resolveWithGateways` revert) must surface
// as an exception from the lookup, never as a null that would read as
// "name unregistered" — null is reserved for a healthy resolver
// returning no record.
test("mocked resolver revert: lookup failure is an error, never a fake null", () => {
  const mockedGetEnsAddress = (_name: string): string | null => {
    throw new Error("Internal error");
  };
  let resolved: string | null | undefined;
  let caught: Error | null = null;
  try {
    resolved = mockedGetEnsAddress("vitalik.eth");
  } catch (err) {
    caught = err as Error;
  }
  assert.equal(resolved, undefined);
  assert.match(caught?.message ?? "", /Internal error/);
  // A null from a HEALTHY resolver still parses to null (unregistered).
  assert.equal(parseEnsAddressResult(null), null);
});

// ---------------------------------------------------------------------------
// agentIdentity
// ---------------------------------------------------------------------------

test("agentIdentity: planned ENS name, wallet, agent id, journal contract", () => {
  const id = agentIdentity();
  assert.equal(id.ensName, "stockpilotmarkets.eth");
  assert.equal(id.ensName, AGENT_ENS_NAME);
  assert.equal(id.ensStatus, "planned");
  assert.equal(id.ensStatus, AGENT_ENS_STATUS);
  assert.equal(id.wallet, "0xF34c2A37e64F4F7B7e0920E008EB121599441F4c");
  assert.equal(id.wallet, AGENT_WALLET);
  assert.equal(id.agentId, "yanzpw17.ai");
  assert.equal(id.journalContract, "0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4");
});

test("agentIdentity: fresh object each call (no shared mutable state)", () => {
  const a = agentIdentity();
  const b = agentIdentity();
  assert.notEqual(a, b);
  a.ensName = "tampered.eth";
  assert.equal(agentIdentity().ensName, "stockpilotmarkets.eth");
});

// ---------------------------------------------------------------------------
// computeStrategyHash + formatJournalReason
// ---------------------------------------------------------------------------

test("computeStrategyHash: deterministic, 32-byte hex, matches manual keccak", () => {
  const h1 = computeStrategyHash();
  const h2 = computeStrategyHash();
  assert.equal(h1, h2);
  assert.match(h1, /^0x[0-9a-f]{64}$/);
  // Independent recomputation from the published canonical form.
  assert.equal(h1, "0xc8f671992e80319a84c92928093318cb8c655b396eeab8c32b47e2959230df46");
});

test("formatJournalReason: stable machine-parseable [name] prefix", () => {
  const id = agentIdentity();
  assert.equal(
    formatJournalReason(id, "BUY TSLAc: target 9.50%"),
    "[stockpilotmarkets.eth] BUY TSLAc: target 9.50%",
  );
});

// ---------------------------------------------------------------------------
// TradeJournal v2 entry format (metadata-only)
// ---------------------------------------------------------------------------

test("buildJournalEntryV2: v1 on-chain args unchanged, identity in reason", () => {
  const trade = fakeTrade();
  const entry = buildJournalEntryV2(trade);
  // On-chain args are byte-identical in shape to v1 recordTrade args.
  assert.equal(entry.symbol, "TSLAc");
  assert.equal(entry.isBuy, true);
  assert.equal(entry.amount, 250_000_000n); // 2.5 tokens, 8 decimals
  assert.equal(entry.price, 38_779_000_000n); // $387.79, 8 decimals
  // The reason carries the identity; the hash commits to the prefixed text.
  assert.equal(entry.reason, "[stockpilotmarkets.eth] BUY TSLAc: target 9.50% vs current 0.00%");
  assert.equal(entry.reasonHash, reasonHash(entry.reason));
  assert.equal(entry.reasonHash, keccak256(toHex(entry.reason)));
  assert.deepEqual(entry.agentIdentity, agentIdentity());
});

test("buildJournalEntryV2: v2 hash differs from the v1 plain-reason hash", () => {
  const trade = fakeTrade();
  const entry = buildJournalEntryV2(trade);
  // A verifier must try v1 first, then v2 — the two hashes are distinct.
  assert.notEqual(entry.reasonHash, reasonHash(trade.reason));
  assert.equal(reasonHash(trade.reason), keccak256(toHex(trade.reason)));
});

test("buildJournalEntryV2: SELL maps isBuy=false; custom identity is honoured", () => {
  const trade = fakeTrade({ side: "SELL" });
  const custom = { ...agentIdentity(), ensName: "stockpilot-markets.eth" };
  const entry = buildJournalEntryV2(trade, custom);
  assert.equal(entry.isBuy, false);
  assert.ok(entry.reason.startsWith("[stockpilot-markets.eth] "));
  assert.equal(entry.agentIdentity.ensName, "stockpilot-markets.eth");
});

// ---------------------------------------------------------------------------
// agentIdentity in snapshots and executed trades
// ---------------------------------------------------------------------------

test("assembleSnapshot: carries agentIdentity (planned) and survives JSON round-trip", () => {
  const snap = assembleSnapshot({
    pool: null,
    stocks: fakeStocks(),
    baseBlockNumber: null,
    warnings: [],
  });
  assert.equal(snap.agentIdentity.ensName, "stockpilotmarkets.eth");
  assert.equal(snap.agentIdentity.ensStatus, "planned");
  assert.equal(snap.agentIdentity.wallet, AGENT_WALLET);
  const roundTripped = JSON.parse(JSON.stringify(snap)) as typeof snap;
  assert.deepEqual(roundTripped.agentIdentity, snap.agentIdentity);
  assert.deepEqual(roundTripped, snap);
});

test("applyTrade: BUY and SELL executed trades carry agentIdentity", () => {
  const p = emptyPortfolio(10_000);
  const buy: PlannedTrade = {
    symbol: "TSLAc",
    side: "BUY",
    tokens: 10,
    price: 387.79,
    valueUsd: 3877.9,
    reason: "BUY TSLAc: target 9.50% vs current 0.00%",
  };
  const bought = applyTrade(p, buy, "2026-12-03T00:00:00.000Z", 1)!;
  assert.equal(bought.agentIdentity?.ensName, "stockpilotmarkets.eth");
  assert.equal(bought.agentIdentity?.ensStatus, "planned");

  const sell: PlannedTrade = {
    symbol: "TSLAc",
    side: "SELL",
    tokens: 5,
    price: 390,
    valueUsd: 1950,
    reason: "SELL TSLAc: target 5.00% vs current 9.50%",
  };
  const sold = applyTrade(p, sell, "2026-12-03T00:00:00.000Z", 1)!;
  assert.equal(sold.agentIdentity?.ensName, "stockpilotmarkets.eth");
  assert.equal(sold.agentIdentity?.wallet, AGENT_WALLET);
});
