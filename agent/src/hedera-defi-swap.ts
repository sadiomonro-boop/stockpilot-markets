// Hedera DeFi action — 1 testnet HBAR -> SAUCE on SaucerSwap V2
// (ETHGlobal Agentic Markets, "Smartest DeFi Agent" execution proof).
//
// TESTNET ONLY, throwaway project account only (0.0.11708454 — the same
// account as the HCS mirror). No user wallet is ever touched, no mainnet,
// no real money. Total spend is capped at 5 testnet HBAR (association +
// swap + fees); the runner refuses to send if the estimate would exceed it.
//
// What lives here:
//   - The verified SaucerSwap V2 testnet contract IDs (re-verified live
//     3 Dec 2026 against the testnet pools API + the mirror node — see
//     HEDERA-DEFI-ASSESSMENT.md; WHBAR[new] 0.0.15058, NOT the documented
//     old 0.0.15057; HeliSwap is sunset and is never used).
//   - Pure helpers: Hedera-ID -> EVM address, V2 path encoding, slippage
//     math, calldata builders (exactInput + refundETH inside multicall,
//     per the SaucerSwap V2 swap guide), URL builders, formatting.
//   - Live helpers: pool state (test API), quote (QuoterV2 via the
//     testnet JSON-RPC relay), dry-run + gas estimate (relay eth_call /
//     eth_estimateGas), association + swap execution (Hedera SDK), and
//     verification (mirror-node REST).
//
// The swap is an EXECUTION PROOF, not a portfolio trade: Hedera testnet
// has no B20 tokenized stocks, so the 1-HBAR -> SAUCE swap cannot be a
// stock trade — exactly like the WETH -> USDC swap is the execution proof
// on Base Sepolia. The README and HEDERA-DEFI-SWAP.md say so.

import {
  AccountBalanceQuery,
  Client,
  ContractExecuteTransaction,
  ContractFunctionParameters,
  Hbar,
  PrivateKey,
  Status,
  TokenAssociateTransaction,
  TokenId,
} from "@hashgraph/sdk";
import {
  createPublicClient,
  createWalletClient,
  decodeFunctionResult,
  encodeFunctionData,
  getAddress,
  http,
  parseAbi,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";

// ---------------------------------------------------------------------------
// Verified constants (live 3 Dec 2026 — re-verify with fetchPoolState()
// before any send; the runner refuses to proceed on a mismatch)
// ---------------------------------------------------------------------------

/** Throwaway project account (funded by the user from his phone, 100 HBAR). */
export const OPERATOR_ACCOUNT_ID = "0.0.11708454" as const;
export const OPERATOR_EVM_ADDRESS =
  "0xa9d58949fec8bf411307fddd665108ef69433f3e" as const;

/** SaucerSwap V2 testnet contracts (assessment + live pool API). */
export const SAUCERSWAP_V2_ROUTER_ID = "0.0.1414040" as const;
export const SAUCERSWAP_V2_QUOTER_ID = "0.0.1390002" as const;
export const WHBAR_NEW_ID = "0.0.15058" as const;
export const SAUCE_TOKEN_ID = "0.0.1183558" as const;
export const HBAR_SAUCE_POOL_ID = "0.0.2661057" as const;

/** 0.3% fee tier of the HBAR/SAUCE V2 pool (pool API, fee 3000). */
export const POOL_FEE_TIER = 3000;

/** The swap: exactly 1 testnet HBAR in (100,000,000 tinybars). */
export const SWAP_AMOUNT_TINYBARS = 100_000_000n;
/** The same 1 HBAR as an EVM msg.value (relay/wei units: 1 HBAR = 1e18
 *  wei, 1 tinybar = 1e10 wei). The router's amountIn stays in WHBAR
 *  smallest units (8 decimals = tinybars); only the relay value uses wei. */
export const SWAP_VALUE_WEI = 1_000_000_000_000_000_000n;
/** Slippage guard on the quote: 1%. */
export const SWAP_SLIPPAGE_BPS = 100;
/** Hard budget for the whole action (association + swap + all fees). */
export const MAX_TOTAL_SPEND_TINYBARS = 500_000_000n;

export const HBAR_DECIMALS = 8;
export const SAUCE_DECIMALS = 6;

export const HEDERA_TESTNET_RELAY_URL = "https://testnet.hashio.io/api" as const;
export const HEDERA_TESTNET_MIRROR_NODE =
  "https://testnet.mirrornode.hedera.com" as const;
export const HASHSCAN_TESTNET = "https://hashscan.io/testnet" as const;
export const SAUCERSWAP_TEST_API = "https://test-api.saucerswap.finance/v2/pools" as const;

/** How long a built swap stays valid (seconds from build to deadline). */
export const SWAP_DEADLINE_SECONDS = 600;
/** Gas headroom over the relay estimate for the execute call. */
export const GAS_LIMIT_NUMERATOR = 5n;
export const GAS_LIMIT_DENOMINATOR = 4n;
/** Max fee the execute transaction may charge (hard cap, inside budget). */
export const SWAP_MAX_FEE_TINYBARS = 300_000_000n;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

/** Convert a Hedera `0.0.N` ID to its 20-byte EVM (solidity) address. */
export function hederaIdToSolidityAddress(id: string): `0x${string}` {
  const m = /^0\.0\.(\d+)$/.exec(id.trim());
  if (!m) throw new TypeError(`invalid Hedera ID (expected 0.0.<digits>): ${id}`);
  const num = BigInt(m[1]);
  if (num >= 2n ** 160n) throw new RangeError(`Hedera ID out of EVM range: ${id}`);
  return getAddress(`0x${num.toString(16).padStart(40, "0")}`);
}

/** V2 swap path: tokenA (20B) | fee (3B) | tokenB (20B), as one hex blob. */
export function encodeSwapPath(
  tokenInId: string,
  tokenOutId: string,
  feeTier: number,
): `0x${string}` {
  if (!Number.isInteger(feeTier) || feeTier < 0 || feeTier > 0xffffff) {
    throw new RangeError(`invalid V2 fee tier (expected 0..16777215): ${feeTier}`);
  }
  const tokenIn = hederaIdToSolidityAddress(tokenInId).slice(2);
  const tokenOut = hederaIdToSolidityAddress(tokenOutId).slice(2);
  const fee = feeTier.toString(16).padStart(6, "0");
  return `0x${tokenIn}${fee}${tokenOut}`;
}

/** Minimum acceptable output for a quote at `slippageBps` (basis points). */
export function minOutForQuote(amountOut: bigint, slippageBps: number): bigint {
  if (amountOut < 0n) throw new RangeError("quote amountOut must not be negative");
  if (!Number.isInteger(slippageBps) || slippageBps < 0 || slippageBps > 10000) {
    throw new RangeError(`invalid slippage (expected 0..10000 bps): ${slippageBps}`);
  }
  return (amountOut * BigInt(10000 - slippageBps)) / 10000n;
}

/** Human-readable HBAR from tinybars (8 decimals). */
export function formatHbar(tinybars: bigint): string {
  const neg = tinybars < 0n;
  const abs = neg ? -tinybars : tinybars;
  const whole = abs / 100_000_000n;
  const frac = (abs % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole.toString()}${frac ? `.${frac}` : ""}`;
}

/** Human-readable SAUCE from its smallest unit (6 decimals). */
export function formatSauce(raw: bigint): string {
  const whole = raw / 1_000_000n;
  const frac = (raw % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${whole.toString()}${frac ? `.${frac}` : ""}`;
}

/** HashScan URL for the operator account (public proof link). */
export function hashscanAccountUrl(accountId: string): string {
  return `${HASHSCAN_TESTNET}/account/${accountId}`;
}

/** Mirror-node REST URL for one transaction. The SDK tx ID uses `@`
 *  (`0.0.11708454@1796267266.177292076`); the REST path uses dashes. */
export function mirrorNodeTransactionUrl(transactionId: string): string {
  const [payer, timestamp] = transactionId.split("@");
  if (!payer || !timestamp || !timestamp.includes(".")) {
    throw new TypeError(`invalid Hedera transaction ID (expected 0.0.N@seconds.nanos): ${transactionId}`);
  }
  return `${HEDERA_TESTNET_MIRROR_NODE}/api/v1/transactions/${payer}-${timestamp.replace(".", "-")}`;
}

/** Mirror-node REST URL for the account's token balances. */
export function mirrorNodeAccountTokensUrl(accountId: string): string {
  return `${HEDERA_TESTNET_MIRROR_NODE}/api/v1/accounts/${accountId}/tokens`;
}

// ---------------------------------------------------------------------------
// Router / quoter ABIs (Uniswap-V3-style V2 periphery, per the SaucerSwap
// V2 swap + quote guides). The router call is a multicall of exactInput
// + refundETH, carrying msg.value = amountIn HBAR.
// ---------------------------------------------------------------------------

/** HTS system-contract precompile (HIP-583) — token association via EVM. */
export const HTS_PRECOMPILE_ADDRESS =
  "0x0000000000000000000000000000000000000167" as const;
/** Hedera response code for SUCCESS (used by the precompile return). */
export const HEDERA_RESPONSE_SUCCESS = 22;

const QUOTER_ABI = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) external returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

const ROUTER_ABI = parseAbi([
  "function exactInput((bytes path, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum) params) external payable returns (uint256 amountOut)",
  "function multicall(bytes[] data) external payable returns (bytes[] results)",
  "function refundETH() external payable",
]);

const HTS_ABI = parseAbi([
  "function associateToken(address account, address token) external returns (int64 responseCode)",
]);

export interface SwapCalldata {
  /** The full multicall calldata to send to the router. */
  multicall: `0x${string}`;
  /** The inner exactInput calldata (first multicall element). */
  exactInput: `0x${string}`;
  /** The inner refundETH calldata (second multicall element). */
  refundEth: `0x${string}`;
  path: `0x${string}`;
  amountOutMinimum: bigint;
  deadline: number;
}

/** Build the router calldata for the 1-HBAR -> SAUCE exactInput swap.
 *  Throws when the quote is zero or the deadline is not in the future —
 *  a swap with no expected output must never be built. */
export function buildSwapCalldata(
  quoteAmountOut: bigint,
  slippageBps: number,
  deadlineUnixSeconds: number,
  recipientEvmAddress: string,
): SwapCalldata {
  if (quoteAmountOut <= 0n) {
    throw new RangeError("cannot build a swap from a zero quote — refusing to send");
  }
  const now = Math.floor(Date.now() / 1000);
  if (deadlineUnixSeconds <= now) {
    throw new RangeError("swap deadline is not in the future — refusing to build");
  }
  const path = encodeSwapPath(WHBAR_NEW_ID, SAUCE_TOKEN_ID, POOL_FEE_TIER);
  const amountOutMinimum = minOutForQuote(quoteAmountOut, slippageBps);
  const exactInput = encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: "exactInput",
    args: [
      {
        path,
        recipient: getAddress(recipientEvmAddress),
        deadline: BigInt(deadlineUnixSeconds),
        amountIn: SWAP_AMOUNT_TINYBARS,
        amountOutMinimum,
      },
    ],
  });
  const refundEth = encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: "refundETH",
  });
  const multicall = encodeFunctionData({
    abi: ROUTER_ABI,
    functionName: "multicall",
    args: [[exactInput, refundEth]],
  });
  return { multicall, exactInput, refundEth, path, amountOutMinimum, deadline: deadlineUnixSeconds };
}

/** Decode a multicall return value and pull out the exactInput output
 *  (the first element, a uint256 amountOut). Throws on a malformed
 *  return — a dry run that cannot be decoded is a failed dry run. */
export function decodeMulticallAmountOut(returnData: `0x${string}`): bigint {
  const results = decodeFunctionResult({
    abi: ROUTER_ABI,
    functionName: "multicall",
    data: returnData,
  }) as unknown as readonly `0x${string}`[];
  if (!results || results.length === 0) {
    throw new TypeError("multicall returned no results — cannot read the swap output");
  }
  const amountOut = decodeFunctionResult({
    abi: ROUTER_ABI,
    functionName: "exactInput",
    data: results[0],
  }) as unknown as bigint;
  return amountOut;
}

/** Gas limit for the execute call: estimate + 25% headroom. */
export function gasLimitForEstimate(estimate: bigint): bigint {
  if (estimate <= 0n) throw new RangeError("gas estimate must be positive");
  return (estimate * GAS_LIMIT_NUMERATOR) / GAS_LIMIT_DENOMINATOR;
}

// ---------------------------------------------------------------------------
// Live reads (public, no key)
// ---------------------------------------------------------------------------

export interface PoolState {
  poolId: string;
  tokenAId: string;
  tokenBId: string;
  fee: number;
  /** HBAR side reserve, human units. */
  reserveHbar: number;
  /** SAUCE side reserve, human units. */
  reserveSauce: number;
  hbarPriceUsd: number;
}

/** Read the HBAR/SAUCE V2 pool from the SaucerSwap testnet API and check
 *  it still matches the verified IDs. Throws on any mismatch — the
 *  runner stops instead of swapping against a different pool. */
export async function fetchPoolState(): Promise<PoolState> {
  const res = await fetch(SAUCERSWAP_TEST_API);
  if (!res.ok) throw new Error(`SaucerSwap test API failed: HTTP ${res.status}`);
  const pools = (await res.json()) as {
    contractId: string;
    tokenA: { id: string; decimals: number; priceUsd?: number };
    tokenB: { id: string; decimals: number; priceUsd?: number };
    amountA: string;
    amountB: string;
    fee: number;
  }[];
  const pool = pools.find((p) => p.contractId === HBAR_SAUCE_POOL_ID);
  if (!pool) throw new Error(`pool ${HBAR_SAUCE_POOL_ID} not in the SaucerSwap test API — STOP`);
  if (pool.tokenA.id !== WHBAR_NEW_ID || pool.tokenB.id !== SAUCE_TOKEN_ID) {
    throw new Error(
      `pool ${HBAR_SAUCE_POOL_ID} tokens changed (now ${pool.tokenA.id}/${pool.tokenB.id}) — STOP`,
    );
  }
  if (pool.fee !== POOL_FEE_TIER) {
    throw new Error(`pool fee changed (now ${pool.fee}, expected ${POOL_FEE_TIER}) — STOP`);
  }
  return {
    poolId: pool.contractId,
    tokenAId: pool.tokenA.id,
    tokenBId: pool.tokenB.id,
    fee: pool.fee,
    reserveHbar: Number(pool.amountA) / 10 ** pool.tokenA.decimals,
    reserveSauce: Number(pool.amountB) / 10 ** pool.tokenB.decimals,
    hbarPriceUsd: pool.tokenA?.priceUsd ?? NaN,
  };
}

/** The testnet JSON-RPC relay client (read-only calls + gas estimation). */
export function createRelayClient() {
  return createPublicClient({
    chain: hederaTestnet,
    transport: http(HEDERA_TESTNET_RELAY_URL),
  });
}

export interface Quote {
  amountOutRaw: bigint;
  amountOutHuman: string;
  gasEstimate: bigint;
  path: `0x${string}`;
}

/** Fresh quote for 1 HBAR -> SAUCE from QuoterV2 (on-chain, not the
 *  REST priceUsd field — the assessment found that field unreliable). */
export async function getQuote(
  relay = createRelayClient(),
): Promise<Quote> {
  const path = encodeSwapPath(WHBAR_NEW_ID, SAUCE_TOKEN_ID, POOL_FEE_TIER);
  const result = (await relay.readContract({
    address: hederaIdToSolidityAddress(SAUCERSWAP_V2_QUOTER_ID),
    abi: QUOTER_ABI,
    functionName: "quoteExactInput",
    args: [path, SWAP_AMOUNT_TINYBARS],
  })) as unknown as readonly [
    bigint,
    readonly bigint[],
    readonly number[],
    bigint,
  ];
  const [amountOut, , , gasEstimate] = result;
  if (amountOut <= 0n) throw new Error("quoter returned zero output for 1 HBAR — pool may be dry, STOP");
  return {
    amountOutRaw: amountOut,
    amountOutHuman: formatSauce(amountOut),
    gasEstimate,
    path,
  };
}

/** Dry-run the built swap against the relay (eth_call, value 1 HBAR,
 *  from the operator). Returns the simulated SAUCE out. A revert here
 *  means the real send would revert — the runner stops before spending. */
export async function dryRunSwap(
  calldata: SwapCalldata,
  relay = createRelayClient(),
): Promise<{ simulatedAmountOutRaw: bigint; gasEstimate: bigint }> {
  const router = hederaIdToSolidityAddress(SAUCERSWAP_V2_ROUTER_ID);
  const { data } = await relay.call({
    account: getAddress(OPERATOR_EVM_ADDRESS),
    to: router,
    data: calldata.multicall,
    value: SWAP_VALUE_WEI,
  });
  if (!data) throw new Error("dry-run call returned no data");
  const simulatedAmountOutRaw = decodeMulticallAmountOut(data);
  const gasEstimate = await relay.estimateGas({
    account: getAddress(OPERATOR_EVM_ADDRESS),
    to: router,
    data: calldata.multicall,
    value: SWAP_VALUE_WEI,
  });
  return { simulatedAmountOutRaw, gasEstimate };
}

/** Mirror-node REST: is the operator already associated with SAUCE,
 *  and what SAUCE balance does it hold (raw smallest units)? */
export async function readSauceAssociation(): Promise<{
  associated: boolean;
  balanceRaw: bigint;
}> {
  const res = await fetch(mirrorNodeAccountTokensUrl(OPERATOR_ACCOUNT_ID));
  if (!res.ok) throw new Error(`mirror node tokens read failed: HTTP ${res.status}`);
  const body = (await res.json()) as {
    tokens?: { token_id: string; balance: number }[];
  };
  const row = (body.tokens ?? []).find((t) => t.token_id === SAUCE_TOKEN_ID);
  return { associated: row !== undefined, balanceRaw: BigInt(row?.balance ?? 0) };
}

/** Mirror-node REST: HBAR balance of the operator (tinybars). */
export async function readHbarBalanceTinybars(): Promise<bigint> {
  const res = await fetch(
    `${HEDERA_TESTNET_MIRROR_NODE}/api/v1/accounts/${OPERATOR_ACCOUNT_ID}`,
  );
  if (!res.ok) throw new Error(`mirror node account read failed: HTTP ${res.status}`);
  const body = (await res.json()) as { balance?: { balance?: number } };
  const balance = body.balance?.balance;
  if (typeof balance !== "number") throw new Error("mirror node account read has no balance");
  return BigInt(balance);
}

export interface MirrorTransaction {
  result: string;
  chargedTxFee: number;
  consensusTimestamp: string;
  hash: string;
}

/** Mirror-node REST: one transaction by SDK tx ID (poll until it appears). */
export async function readMirrorTransaction(
  transactionId: string,
  attempts = 12,
  delayMs = 5000,
): Promise<MirrorTransaction> {
  const url = mirrorNodeTransactionUrl(transactionId);
  let lastError = "";
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(url);
    if (res.ok) {
      const body = (await res.json()) as {
        transactions?: MirrorTransaction[];
      };
      const tx = (body.transactions ?? [])[0];
      if (tx) return tx;
      lastError = "transaction not in mirror response yet";
    } else {
      lastError = `HTTP ${res.status}`;
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new Error(`mirror node never showed ${transactionId} (${lastError})`);
}

// ---------------------------------------------------------------------------
// Live execution (Hedera SDK — needs the operator key, read at runtime only)
// ---------------------------------------------------------------------------

/** Build the SDK client for the throwaway operator. Verifies the key's
 *  EVM address matches the funded account before returning — a wrong
 *  key must fail here, never send from the wrong account. */
export function createOperatorClient(operatorKeyDer: string): Client {
  const key = PrivateKey.fromStringDer(operatorKeyDer);
  const derived = key.publicKey.toEvmAddress().toLowerCase().replace(/^0x/, "");
  const expected = OPERATOR_EVM_ADDRESS.toLowerCase().replace(/^0x/, "");
  if (derived !== expected) {
    throw new Error(
      `operator key does not match the funded account (derived ${derived}, ` +
        `expected ${expected}) — refusing to send`,
    );
  }
  const client = Client.forTestnet();
  client.setOperator(OPERATOR_ACCOUNT_ID, key);
  return client;
}

/** Operator HBAR balance via the SDK (same pattern as the mirror runner). */
export async function getOperatorBalanceTinybars(client: Client): Promise<bigint> {
  const balance = await new AccountBalanceQuery()
    .setAccountId(OPERATOR_ACCOUNT_ID)
    .execute(client);
  return BigInt(balance.hbars.toTinybars().toString());
}

/** One-time SAUCE association for the operator account. Returns the tx
 *  ID; the fee is read back from the mirror node by the runner. */
export async function associateSauce(client: Client): Promise<string> {
  const tx = await new TokenAssociateTransaction()
    .setAccountId(OPERATOR_ACCOUNT_ID)
    .setTokenIds([TokenId.fromString(SAUCE_TOKEN_ID)])
    .execute(client);
  const receipt = await tx.getReceipt(client);
  if (receipt.status !== Status.Success) {
    throw new Error(`SAUCE association failed with status ${receipt.status.toString()}`);
  }
  return tx.transactionId.toString();
}

/** Send the built swap to the V2 router (multicall, payable 1 HBAR).
 *  Returns the tx ID; the receipt status + fee are verified by the
 *  runner from the mirror node. */
export async function executeSwap(
  client: Client,
  calldata: SwapCalldata,
  gasLimit: bigint,
): Promise<string> {
  const params = new ContractFunctionParameters().addBytesArray([
    Buffer.from(calldata.exactInput.slice(2), "hex"),
    Buffer.from(calldata.refundEth.slice(2), "hex"),
  ]);
  const tx = await new ContractExecuteTransaction()
    .setContractId(SAUCERSWAP_V2_ROUTER_ID)
    .setGas(Number(gasLimit))
    .setPayableAmount(Hbar.fromTinybars(Number(SWAP_AMOUNT_TINYBARS)))
    .setMaxTransactionFee(Hbar.fromTinybars(Number(SWAP_MAX_FEE_TINYBARS)))
    .setFunction("multicall", params)
    .execute(client);
  const receipt = await tx.getReceipt(client);
  if (receipt.status !== Status.Success) {
    throw new Error(`swap transaction failed with status ${receipt.status.toString()}`);
  }
  return tx.transactionId.toString();
}

// ---------------------------------------------------------------------------
// Relay execution path (used when the Hedera gRPC nodes are unreachable
// from this VM — verified 3 Dec 2026: TCP connects but every gRPC query
// times out / the egress proxy RSTs the HTTP/2 stream, while the HTTPS
// JSON-RPC relay answers fine. Same account, same router, same calldata;
// only the transport differs: a raw EVM transaction via the relay instead
// of an HAPI transaction via gRPC.)
// ---------------------------------------------------------------------------

/** Calldata for the HTS precompile `associateToken(operator, SAUCE)`. */
export function buildAssociateCalldata(): `0x${string}` {
  return encodeFunctionData({
    abi: HTS_ABI,
    functionName: "associateToken",
    args: [
      getAddress(OPERATOR_EVM_ADDRESS),
      hederaIdToSolidityAddress(SAUCE_TOKEN_ID),
    ],
  });
}

/** Decode the precompile's int64 response code (22 = SUCCESS). */
export function decodeAssociateResponseCode(returnData: `0x${string}`): bigint {
  const code = decodeFunctionResult({
    abi: HTS_ABI,
    functionName: "associateToken",
    data: returnData,
  }) as unknown as bigint;
  return code;
}

/** Raw 32-byte ECDSA key (0x-hex) from the DER key in the key file.
 *  Runtime only — the value is never logged. */
export function rawPrivateKeyHexFromDer(operatorKeyDer: string): `0x${string}` {
  const key = PrivateKey.fromStringDer(operatorKeyDer);
  const raw = key.toStringRaw().replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(raw)) {
    throw new Error("operator key DER did not decode to a 32-byte ECDSA key");
  }
  return `0x${raw.toLowerCase()}`;
}

/** The relay wallet for the operator: verifies the derived address is
 *  the funded account before returning — a wrong key fails here. */
export function createRelayWallet(operatorKeyDer: string) {
  const account = privateKeyToAccount(rawPrivateKeyHexFromDer(operatorKeyDer));
  if (account.address.toLowerCase() !== OPERATOR_EVM_ADDRESS.toLowerCase()) {
    throw new Error(
      `operator key does not match the funded account (derived ${account.address}, ` +
        `expected ${OPERATOR_EVM_ADDRESS}) — refusing to send`,
    );
  }
  const wallet = createWalletClient({
    chain: hederaTestnet,
    transport: http(HEDERA_TESTNET_RELAY_URL),
    account,
  });
  return wallet;
}

/** 1 HBAR in relay (wei) units from tinybars: 1 tinybar = 1e10 wei. */
export function tinybarsToWei(tinybars: bigint): bigint {
  return tinybars * 10_000_000_000n;
}

/** Human-readable HBAR from a relay (wei) amount (1 HBAR = 1e18 wei). */
export function formatHbarFromWei(wei: bigint): string {
  return formatHbar(wei / 10_000_000_000n);
}

export interface RelayReceipt {
  hash: `0x${string}`;
  status: "success" | "reverted";
  gasUsed: bigint;
  blockNumber: bigint;
}

/** Send one raw EVM transaction via the relay (legacy type — the safest
 *  on the Hedera relay) and wait for its receipt. Throws on revert. */
export async function sendRelayTransaction(
  wallet: ReturnType<typeof createRelayWallet>,
  relay: ReturnType<typeof createRelayClient>,
  tx: {
    to: `0x${string}`;
    data: `0x${string}`;
    value?: bigint;
    gasLimit: bigint;
  },
): Promise<RelayReceipt> {
  const gasPrice = await relay.getGasPrice();
  const hash = await wallet.sendTransaction({
    to: tx.to,
    data: tx.data,
    value: tx.value ?? 0n,
    gas: tx.gasLimit,
    gasPrice,
    type: "legacy",
    chain: hederaTestnet,
  });
  const receipt = await relay.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status === "reverted") {
    throw new Error(`relay transaction ${hash} reverted (gas used ${receipt.gasUsed})`);
  }
  return {
    hash,
    status: receipt.status,
    gasUsed: receipt.gasUsed,
    blockNumber: receipt.blockNumber,
  };
}

/** Mirror-node REST: one transaction by its 0x EVM hash (from the relay
 *  receipt). The mirror node's `?hash=` filter only takes the 48-byte
 *  Hedera hash, not a 32-byte EVM hash — so this looks the tx up via
 *  the contract-results endpoint (keyed by EVM hash) and then matches
 *  its consensus timestamp against the operator's recent transactions
 *  to read the SDK-style tx ID + charged fee. */
export async function readMirrorTransactionByHash(
  hash: string,
  attempts = 12,
  delayMs = 5000,
): Promise<{ transactionId: string; result: string; chargedTxFee: number; hash: string }> {
  const bare = hash.replace(/^0x/, "").toLowerCase();
  let lastError = "";
  for (let i = 0; i < attempts; i++) {
    const res = await fetch(
      `${HEDERA_TESTNET_MIRROR_NODE}/api/v1/contracts/results/0x${bare}`,
    );
    if (res.ok) {
      const result = (await res.json()) as {
        result?: string;
        timestamp?: string;
        hash?: string;
      };
      if (result.result === "SUCCESS" && result.timestamp) {
        const list = await fetch(
          `${HEDERA_TESTNET_MIRROR_NODE}/api/v1/transactions?account.id=${OPERATOR_ACCOUNT_ID}&order=desc&limit=10`,
        );
        if (list.ok) {
          const body = (await list.json()) as {
            transactions?: {
              transaction_id: string;
              result: string;
              charged_tx_fee: number;
              consensus_timestamp: string;
            }[];
          };
          const found = (body.transactions ?? []).find(
            (t) => t.consensus_timestamp === result.timestamp,
          );
          if (found) {
            return {
              transactionId: found.transaction_id.replace(
                /^(\d+\.\d+\.\d+)-(\d+)-(\d+)$/,
                "$1@$2.$3",
              ),
              result: found.result,
              chargedTxFee: found.charged_tx_fee,
              hash: result.hash ?? hash,
            };
          }
          lastError = "tx not in the operator's recent transactions yet";
        } else {
          lastError = `transactions list HTTP ${list.status}`;
        }
      } else {
        lastError = `contract result: ${result.result ?? "unknown"}`;
        if (result.result && result.result !== "SUCCESS") {
          throw new Error(`relay transaction ${hash} result is ${result.result} on the mirror node`);
        }
      }
    } else {
      lastError = `contract results HTTP ${res.status}`;
    }
    await new Promise((r) => setTimeout(r, delayMs));
  }
  throw new Error(`mirror node never showed tx hash ${hash} (${lastError})`);
}
