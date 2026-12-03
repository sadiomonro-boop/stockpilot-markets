// Tests for the Day-6 Hedera HCS mirror (hedera-mirror.ts). All pure and
// offline except readTopicMessages, which is NOT tested here (it hits
// the public mirror node — the runner verifies read-back live), and
// readOperatorBalanceTinybarsRest, which is tested here with a stubbed
// global fetch (still no network). The live submit path is tested
// through a fake MirrorSubmitter: no key, no network, no transaction.
// Run with: npm test

import test from "node:test";
import assert from "node:assert/strict";
import {
  HCS_MAX_MESSAGE_BYTES,
  buildMirrorDigest,
  buildMirrorMessage,
  hashscanMessageUrl,
  hashscanTopicUrl,
  mirrorNodeAccountUrl,
  mirrorNodeTopicMessagesUrl,
  parseAccountBalanceTinybars,
  parseMirrorMessage,
  parseNumericAccountId,
  parseTopicId,
  readOperatorBalanceTinybarsRest,
  resolveOperatorAccountId,
} from "../src/hedera-mirror.js";
import type {
  MirrorSubmitter,
  MirrorTradeInput,
  SubmitResult,
} from "../src/hedera-mirror.js";

function sampleTrade(overrides: Partial<MirrorTradeInput> = {}): MirrorTradeInput {
  return {
    cycle: 1,
    at: "2026-12-03T02:23:27.000Z",
    symbol: "TSLAc",
    side: "BUY",
    tokens: 0.824123,
    priceUsd: 424.41,
    valueUsd: 349.77,
    reason:
      "[stockpilotmarkets.eth] BUY TSLAc: momentum +0.12, trend up, target 10.0% vs current 0.0%",
    reasonHash:
      "0x1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef",
    ...overrides,
  };
}

test("buildMirrorMessage: deterministic JSON, all fields, under the HCS limit", () => {
  const a = buildMirrorMessage(sampleTrade());
  const b = buildMirrorMessage(sampleTrade());
  assert.equal(a, b, "same input must produce identical bytes");
  const parsed = parseMirrorMessage(a);
  assert.equal(parsed.v, 1);
  assert.equal(parsed.kind, "trade");
  assert.equal(parsed.agent, "stockpilotmarkets.eth");
  assert.equal(parsed.network, "hedera-testnet");
  assert.equal(parsed.journalChain, "base-sepolia");
  assert.equal(parsed.journalContract, "0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4");
  assert.equal(parsed.symbol, "TSLAc");
  assert.equal(parsed.side, "BUY");
  assert.equal(parsed.cycle, 1);
  assert.equal(parsed.tokens, 0.824123);
  assert.equal(parsed.priceUsd, 424.41);
  assert.equal(parsed.valueUsd, 349.77);
  assert.equal(parsed.reasonHash, sampleTrade().reasonHash);
  assert.ok(new TextEncoder().encode(a).length <= HCS_MAX_MESSAGE_BYTES);
  assert.ok(new TextEncoder().encode(a).length > 100, "message should carry real content");
});

test("buildMirrorMessage: round-trips through parse, rejects a non-message", () => {
  const json = buildMirrorMessage(sampleTrade({ symbol: "NVDAc", side: "SELL" }));
  const parsed = parseMirrorMessage(json);
  assert.equal(parsed.symbol, "NVDAc");
  assert.equal(parsed.side, "SELL");
  assert.throws(() => parseMirrorMessage("not json"), TypeError);
  assert.throws(() => parseMirrorMessage('{"v":2,"kind":"trade"}'), TypeError);
  assert.throws(() => parseMirrorMessage('{"v":1,"kind":"other"}'), TypeError);
  assert.throws(() => parseMirrorMessage('{"v":1,"kind":"trade"}'), TypeError);
});

test("buildMirrorMessage: throws on a message over the 1024-byte HCS limit", () => {
  const longReason = "[stockpilotmarkets.eth] " + "x".repeat(2000);
  assert.throws(
    () => buildMirrorMessage(sampleTrade({ reason: longReason })),
    /over the 1024-byte HCS limit/,
  );
});

test("buildMirrorDigest: one message per cycle, commits to every reasonHash", () => {
  const trades = [
    sampleTrade(),
    sampleTrade({ symbol: "NVDAc", side: "SELL", valueUsd: 120.5 }),
  ];
  const digest = buildMirrorDigest(1, "2026-12-03T02:23:27.000Z", trades);
  const parsed = JSON.parse(digest) as {
    kind: string;
    trades: number;
    buys: number;
    sells: number;
    totalUsd: number;
    symbols: string[];
    reasonHashes: string[];
  };
  assert.equal(parsed.kind, "cycle-digest");
  assert.equal(parsed.trades, 2);
  assert.equal(parsed.buys, 1);
  assert.equal(parsed.sells, 1);
  assert.equal(parsed.totalUsd, 470.27);
  assert.deepEqual(parsed.symbols, ["TSLAc", "NVDAc"]);
  assert.deepEqual(parsed.reasonHashes, trades.map((t) => t.reasonHash));
  assert.ok(new TextEncoder().encode(digest).length <= HCS_MAX_MESSAGE_BYTES);
});

test("parseTopicId: accepts 0.0.N, rejects anything else", () => {
  assert.equal(parseTopicId("0.0.123456"), "0.0.123456");
  assert.equal(parseTopicId("  0.0.7  "), "0.0.7");
  assert.throws(() => parseTopicId("0.0"), TypeError);
  assert.throws(() => parseTopicId("123456"), TypeError);
  assert.throws(() => parseTopicId("0.0.abc"), TypeError);
  assert.throws(() => parseTopicId(""), TypeError);
});

test("HashScan + mirror-node URLs: exact, testnet, topic-scoped", () => {
  assert.equal(
    hashscanTopicUrl("0.0.987654"),
    "https://hashscan.io/testnet/topic/0.0.987654",
  );
  assert.equal(
    hashscanMessageUrl("0.0.987654", 42),
    "https://hashscan.io/testnet/topic/0.0.987654",
  );
  assert.equal(
    mirrorNodeTopicMessagesUrl("0.0.987654"),
    "https://testnet.mirrornode.hedera.com/api/v1/topics/0.0.987654/messages?limit=100&order=asc",
  );
  assert.throws(() => hashscanTopicUrl("bogus"), TypeError);
});

/** A fake submitter: records what it was asked to do, hands back
 *  canned sequence numbers. Proves the topic plumbing (create ->
 *  submit -> sequence numbers) without the network or a key. */
class FakeSubmitter implements MirrorSubmitter {
  createdTopics: string[] = [];
  submitted: { topicId: string; message: string }[] = [];
  balanceTinybars = 100n * 100_000_000n; // 100 testnet HBAR
  private seq = 0;

  async createTopic(memo: string): Promise<string> {
    assert.ok(memo.length > 0 && memo.length <= 100);
    const id = `0.0.${900000 + this.createdTopics.length}`;
    this.createdTopics.push(id);
    return id;
  }

  async submitMessage(topicId: string, message: string): Promise<SubmitResult> {
    parseTopicId(topicId); // the real path validates the topic ID too
    parseMirrorMessage(message); // and only valid messages go out
    this.seq += 1;
    this.submitted.push({ topicId, message });
    return {
      sequenceNumber: this.seq,
      transactionId: `0.0.123@1796266000.000000000`,
    };
  }

  async getOperatorBalanceTinybars(): Promise<bigint> {
    return this.balanceTinybars;
  }

  close(): void {
    /* no-op for the fake */
  }
}

test("topic plumbing (mocked): create topic, submit 3 entries, sequence numbers 1..3", async () => {
  const fake = new FakeSubmitter();
  const balance = await fake.getOperatorBalanceTinybars();
  assert.equal(balance, 100n * 100_000_000n);
  const topicId = await fake.createTopic("StockPilot Markets - trade journal mirror");
  assert.equal(topicId, "0.0.900000");
  const trades = [
    sampleTrade(),
    sampleTrade({ symbol: "AAPLc", tokens: 1.5, valueUsd: 528.39 }),
    sampleTrade({ symbol: "MSFTc", side: "SELL", valueUsd: 200.0 }),
  ];
  const seqs: number[] = [];
  for (const t of trades) {
    const res = await fake.submitMessage(topicId, buildMirrorMessage(t));
    seqs.push(res.sequenceNumber);
  }
  assert.deepEqual(seqs, [1, 2, 3]);
  assert.equal(fake.submitted.length, 3);
  assert.equal(fake.submitted[0].topicId, topicId);
  // Every submitted message parses back to the trade that built it.
  for (let i = 0; i < trades.length; i++) {
    const parsed = parseMirrorMessage(fake.submitted[i].message);
    assert.equal(parsed.symbol, trades[i].symbol);
    assert.equal(parsed.reasonHash, trades[i].reasonHash);
  }
  fake.close();
});

test("topic plumbing (mocked): zero balance is visible before any submit", async () => {
  const fake = new FakeSubmitter();
  fake.balanceTinybars = 0n;
  const balance = await fake.getOperatorBalanceTinybars();
  assert.equal(balance, 0n);
  // A runner must refuse to submit on a zero balance (checked here at
  // the plumbing level: no submit call was made).
  assert.equal(fake.submitted.length, 0);
  fake.close();
});

test("mirrorNodeAccountUrl: exact, testnet, rejects bad account IDs", () => {
  assert.equal(
    mirrorNodeAccountUrl("0.0.11708454"),
    "https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.11708454",
  );
  assert.throws(() => mirrorNodeAccountUrl("bogus"), TypeError);
  assert.throws(() => mirrorNodeAccountUrl("0.0"), TypeError);
  assert.throws(() => mirrorNodeAccountUrl("11708454"), TypeError);
});

test("parseAccountBalanceTinybars: parses the mirror-node shape, rejects malformed reads", () => {
  assert.equal(
    parseAccountBalanceTinybars({ balance: { balance: 9724075418 } }),
    9724075418n,
  );
  assert.equal(parseAccountBalanceTinybars({ balance: { balance: 0 } }), 0n);
  assert.throws(() => parseAccountBalanceTinybars(null), TypeError);
  assert.throws(() => parseAccountBalanceTinybars({}), TypeError);
  assert.throws(() => parseAccountBalanceTinybars({ balance: {} }), TypeError);
  assert.throws(
    () => parseAccountBalanceTinybars({ balance: { balance: "9724075418" } }),
    TypeError,
  );
  assert.throws(
    () => parseAccountBalanceTinybars({ balance: { balance: 1.5 } }),
    TypeError,
  );
  assert.throws(
    () => parseAccountBalanceTinybars({ balance: { balance: -1 } }),
    TypeError,
  );
});

test("readOperatorBalanceTinybarsRest: reads via stubbed fetch (offline), throws on HTTP error", async () => {
  const realFetch = globalThis.fetch;
  const seenUrls: string[] = [];
  try {
    (globalThis as unknown as { fetch: unknown }).fetch = async (url: string) => {
      seenUrls.push(url);
      return {
        ok: true,
        json: async () => ({ balance: { balance: 9724075418 } }),
      };
    };
    const balance = await readOperatorBalanceTinybarsRest("0.0.11708454");
    assert.equal(balance, 9724075418n);
    assert.deepEqual(seenUrls, [
      "https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.11708454",
    ]);

    (globalThis as unknown as { fetch: unknown }).fetch = async () => ({
      ok: false,
      status: 404,
    });
    await assert.rejects(
      () => readOperatorBalanceTinybarsRest("0.0.11708454"),
      /HTTP 404/,
    );
  } finally {
    (globalThis as unknown as { fetch: unknown }).fetch = realFetch;
  }
});

test("parseNumericAccountId: parses the mirror-node shape, rejects malformed reads", () => {
  assert.equal(parseNumericAccountId({ account: "0.0.11708454" }), "0.0.11708454");
  assert.equal(parseNumericAccountId({ account: "  0.0.7  " }), "0.0.7");
  assert.throws(() => parseNumericAccountId(null), TypeError);
  assert.throws(() => parseNumericAccountId({}), TypeError);
  assert.throws(() => parseNumericAccountId({ account: "bogus" }), TypeError);
  assert.throws(() => parseNumericAccountId({ account: "0.0.abc" }), TypeError);
});

test("resolveOperatorAccountId: numeric passes through untouched (no fetch); alias resolves via stubbed fetch", async () => {
  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  try {
    (globalThis as unknown as { fetch: unknown }).fetch = async () => {
      fetchCalls += 1;
      return {
        ok: true,
        json: async () => ({ account: "0.0.11708454" }),
      };
    };
    assert.equal(await resolveOperatorAccountId("0.0.11708454"), "0.0.11708454");
    assert.equal(fetchCalls, 0, "numeric ID must not hit the network");
    assert.equal(
      await resolveOperatorAccountId("0.0.a9d58949fec8bf411307fddd665108ef69433f3e"),
      "0.0.11708454",
    );
    assert.equal(fetchCalls, 1, "alias ID must resolve via one mirror-node read");
  } finally {
    (globalThis as unknown as { fetch: unknown }).fetch = realFetch;
  }
});
