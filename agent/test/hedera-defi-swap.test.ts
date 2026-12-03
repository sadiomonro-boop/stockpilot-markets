// Tests for the Hedera DeFi swap (hedera-defi-swap.ts). All pure and
// offline: path encoding, slippage math, calldata build + decode, URL
// builders, formatting. The live quote / dry-run / send path is NOT
// tested here (it moves testnet HBAR) — the runner verifies it live
// against the quoter, the relay dry run, and the mirror node.
// Run with: npm test

import test from "node:test";
import assert from "node:assert/strict";
import { decodeFunctionData, decodeFunctionResult, encodeFunctionResult } from "viem";
import {
  buildAssociateCalldata,
  buildSwapCalldata,
  decodeAssociateResponseCode,
  decodeMulticallAmountOut,
  encodeSwapPath,
  formatHbar,
  formatHbarFromWei,
  formatSauce,
  gasLimitForEstimate,
  hashscanAccountUrl,
  hederaIdToSolidityAddress,
  minOutForQuote,
  mirrorNodeAccountTokensUrl,
  mirrorNodeTransactionUrl,
  OPERATOR_EVM_ADDRESS,
  POOL_FEE_TIER,
  SAUCE_TOKEN_ID,
  SWAP_AMOUNT_TINYBARS,
  tinybarsToWei,
  WHBAR_NEW_ID,
} from "../src/hedera-defi-swap.js";

const ROUTER_ABI = [
  {
    type: "function",
    name: "exactInput",
    stateMutability: "payable",
    inputs: [
      {
        name: "params",
        type: "tuple",
        components: [
          { name: "path", type: "bytes" },
          { name: "recipient", type: "address" },
          { name: "deadline", type: "uint256" },
          { name: "amountIn", type: "uint256" },
          { name: "amountOutMinimum", type: "uint256" },
        ],
      },
    ],
    outputs: [{ name: "amountOut", type: "uint256" }],
  },
  {
    type: "function",
    name: "multicall",
    stateMutability: "payable",
    inputs: [{ name: "data", type: "bytes[]" }],
    outputs: [{ name: "results", type: "bytes[]" }],
  },
  {
    type: "function",
    name: "refundETH",
    stateMutability: "payable",
    inputs: [],
    outputs: [],
  },
] as const;

test("hederaIdToSolidityAddress: verified contract IDs map to the known EVM addresses", () => {
  assert.equal(
    hederaIdToSolidityAddress("0.0.15058"),
    "0x0000000000000000000000000000000000003aD2",
  );
  assert.equal(
    hederaIdToSolidityAddress("0.0.1183558"),
    "0x0000000000000000000000000000000000120f46",
  );
  assert.equal(
    hederaIdToSolidityAddress("0.0.1414040"),
    "0x0000000000000000000000000000000000159398",
  );
  assert.equal(
    hederaIdToSolidityAddress("0.0.1390002"),
    "0x00000000000000000000000000000000001535B2",
  );
});

test("hederaIdToSolidityAddress: rejects non-0.0.N IDs", () => {
  assert.throws(() => hederaIdToSolidityAddress("15058"), /invalid Hedera ID/);
  assert.throws(() => hederaIdToSolidityAddress("0.0.x"), /invalid Hedera ID/);
  assert.throws(() => hederaIdToSolidityAddress(""), /invalid Hedera ID/);
});

test("encodeSwapPath: WHBAR -> SAUCE at the 0.3% tier is token|fee|token", () => {
  const path = encodeSwapPath(WHBAR_NEW_ID, SAUCE_TOKEN_ID, POOL_FEE_TIER);
  assert.equal(
    path,
    "0x0000000000000000000000000000000000003aD2000bb80000000000000000000000000000000000120f46",
  );
  assert.equal(path.length, 2 + 40 + 6 + 40, "20B + 3B + 20B");
});

test("encodeSwapPath: the documented OLD WHBAR (0.0.15057) encodes differently — never use it", () => {
  const oldPath = encodeSwapPath("0.0.15057", SAUCE_TOKEN_ID, POOL_FEE_TIER);
  const newPath = encodeSwapPath(WHBAR_NEW_ID, SAUCE_TOKEN_ID, POOL_FEE_TIER);
  assert.notEqual(oldPath, newPath);
  assert.match(oldPath, /3aD1/i);
});

test("encodeSwapPath: rejects an out-of-range fee tier", () => {
  assert.throws(() => encodeSwapPath(WHBAR_NEW_ID, SAUCE_TOKEN_ID, 0x1000000), /invalid V2 fee tier/);
  assert.throws(() => encodeSwapPath(WHBAR_NEW_ID, SAUCE_TOKEN_ID, -1), /invalid V2 fee tier/);
});

test("minOutForQuote: 1% slippage on a ~39.15 SAUCE quote", () => {
  assert.equal(minOutForQuote(39_150_000n, 100), 38_758_500n);
  assert.equal(minOutForQuote(39_150_000n, 0), 39_150_000n);
  assert.equal(minOutForQuote(39_150_000n, 10000), 0n);
  assert.throws(() => minOutForQuote(-1n, 100), /must not be negative/);
  assert.throws(() => minOutForQuote(100n, 10001), /invalid slippage/);
});

test("formatHbar / formatSauce: tinybars and smallest units to human units", () => {
  assert.equal(formatHbar(100_000_000n), "1");
  assert.equal(formatHbar(150_000_000n), "1.5");
  assert.equal(formatHbar(1n), "0.00000001");
  assert.equal(formatHbar(0n), "0");
  assert.equal(formatSauce(39_150_000n), "39.15");
  assert.equal(formatSauce(1_000_000n), "1");
  assert.equal(formatSauce(0n), "0");
});

test("buildSwapCalldata: multicall of exactInput + refundETH, values match the trade", () => {
  const deadline = Math.floor(Date.now() / 1000) + 600;
  const built = buildSwapCalldata(39_150_000n, 100, deadline, OPERATOR_EVM_ADDRESS);
  assert.equal(built.amountOutMinimum, 38_758_500n);
  assert.equal(built.deadline, deadline);
  assert.equal(
    built.path,
    "0x0000000000000000000000000000000000003aD2000bb80000000000000000000000000000000000120f46",
  );
  // The multicall decodes to exactly two calls: exactInput then refundETH.
  const { functionName, args } = decodeFunctionData({ abi: ROUTER_ABI, data: built.multicall });
  assert.equal(functionName, "multicall");
  const [calls] = args as [readonly `0x${string}`[]];
  assert.equal(calls.length, 2);
  // (Decoded bytes come back lowercase; the built calldata embeds the
  // EIP-55 checksummed path — same bytes, different hex case.)
  assert.equal(calls[0].toLowerCase(), built.exactInput.toLowerCase());
  assert.equal(calls[1].toLowerCase(), built.refundEth.toLowerCase());
  // The exactInput struct decodes with the right recipient / amounts.
  const exact = decodeFunctionData({ abi: ROUTER_ABI, data: built.exactInput });
  assert.equal(exact.functionName, "exactInput");
  const [params] = exact.args as [
    {
      path: `0x${string}`;
      recipient: string;
      deadline: bigint;
      amountIn: bigint;
      amountOutMinimum: bigint;
    },
  ];
  // (viem decodes the path bytes as lowercase hex; the built path is
  // EIP-55 checksummed — the bytes are identical, only the case differs.)
  assert.equal(params.path.toLowerCase(), built.path.toLowerCase());
  assert.equal(params.recipient.toLowerCase(), OPERATOR_EVM_ADDRESS.toLowerCase());
  assert.equal(params.deadline, BigInt(deadline));
  assert.equal(params.amountIn, SWAP_AMOUNT_TINYBARS);
  assert.equal(params.amountOutMinimum, 38_758_500n);
});

test("buildSwapCalldata: refuses a zero quote and a past deadline", () => {
  const future = Math.floor(Date.now() / 1000) + 600;
  const past = Math.floor(Date.now() / 1000) - 60;
  assert.throws(
    () => buildSwapCalldata(0n, 100, future, OPERATOR_EVM_ADDRESS),
    /zero quote/,
  );
  assert.throws(
    () => buildSwapCalldata(39_150_000n, 100, past, OPERATOR_EVM_ADDRESS),
    /deadline is not in the future/,
  );
});

test("decodeMulticallAmountOut: reads the exactInput output from a multicall return", () => {
  const inner = encodeFunctionResult({
    abi: ROUTER_ABI,
    functionName: "exactInput",
    result: 38_900_123n,
  });
  const outer = encodeFunctionResult({
    abi: ROUTER_ABI,
    functionName: "multicall",
    result: [inner, "0x"],
  });
  assert.equal(decodeMulticallAmountOut(outer), 38_900_123n);
});

test("decodeMulticallAmountOut: throws on an empty multicall return", () => {
  const outer = encodeFunctionResult({
    abi: ROUTER_ABI,
    functionName: "multicall",
    result: [],
  });
  assert.throws(() => decodeMulticallAmountOut(outer), /no results/);
});

test("gasLimitForEstimate: estimate + 25% headroom", () => {
  assert.equal(gasLimitForEstimate(200_000n), 250_000n);
  assert.equal(gasLimitForEstimate(154_217n), 192_771n);
  assert.throws(() => gasLimitForEstimate(0n), /must be positive/);
});

test("mirrorNodeTransactionUrl: SDK @-form maps to the REST dash form", () => {
  assert.equal(
    mirrorNodeTransactionUrl("0.0.11708454@1796267266.177292076"),
    "https://testnet.mirrornode.hedera.com/api/v1/transactions/0.0.11708454-1796267266-177292076",
  );
  assert.throws(() => mirrorNodeTransactionUrl("0.0.11708454"), /invalid Hedera transaction ID/);
});

test("URL builders: HashScan account + mirror-node token balances", () => {
  assert.equal(
    hashscanAccountUrl("0.0.11708454"),
    "https://hashscan.io/testnet/account/0.0.11708454",
  );
  assert.equal(
    mirrorNodeAccountTokensUrl("0.0.11708454"),
    "https://testnet.mirrornode.hedera.com/api/v1/accounts/0.0.11708454/tokens",
  );
});

test("tinybarsToWei / formatHbarFromWei: 1 tinybar = 1e10 wei, 1 HBAR = 1e18 wei", () => {
  assert.equal(tinybarsToWei(100_000_000n), 1_000_000_000_000_000_000n);
  assert.equal(tinybarsToWei(1n), 10_000_000_000n);
  assert.equal(formatHbarFromWei(1_000_000_000_000_000_000n), "1");
  assert.equal(formatHbarFromWei(1_726_000_000_000_000_000n), "1.726");
});

test("buildAssociateCalldata: HTS associateToken(operator, SAUCE) encodes both addresses", () => {
  const data = buildAssociateCalldata();
  // associateToken selector + operator address + SAUCE solidity address.
  assert.match(data, /^0x[0-9a-f]{8}/);
  assert.ok(data.toLowerCase().includes("a9d58949fec8bf411307fddd665108ef69433f3e"));
  assert.ok(data.toLowerCase().includes("0000000000000000000000000000000000120f46"));
});

test("decodeAssociateResponseCode: 22 decodes as SUCCESS", () => {
  const ok = encodeFunctionResult({
    abi: [
      {
        type: "function",
        name: "associateToken",
        stateMutability: "nonpayable",
        inputs: [
          { name: "account", type: "address" },
          { name: "token", type: "address" },
        ],
        outputs: [{ name: "responseCode", type: "int64" }],
      },
    ] as const,
    functionName: "associateToken",
    result: 22n,
  });
  assert.equal(decodeAssociateResponseCode(ok), 22n);
});
