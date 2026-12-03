// Execution-proof PREP ONLY (Day 5, ETHGlobal Agentic Markets).
//
// Prepares the first real testnet swap through the Uniswap Universal
// Router on Base Sepolia (WETH -> USDC, small testnet amount, sized
// from the live pool): builds the exact-input swap call data with the
// Universal Router SDK, gets the live pool quote, estimates gas, and
// writes the unsigned-transaction preview to
// agent/data/swap-preview.json.
//
//   npm run swap:prep
//
// READ-ONLY + OFF-CHAIN: this script NEVER signs, sends, or executes
// anything. It makes no wallet connection, touches no key, and never
// calls the `baw` CLI. The only on-chain interactions are reads
// (pool state, router bytecode, wallet balances/allowance, and a gas
// estimate simulated against the agent wallet address —
// eth_estimateGas with a `from` address is a simulation, not a
// transaction). The actual execution is a separate, user-approved
// wallet step documented in EXECUTION-PLAN.md.
//
// Sizing: amountIn is 0.002 WETH (~$8 at the live pool price) — small
// enough to be a safe first testnet swap, far below the strategy-v2
// liquidity cap (~$347 max notional on the Day-2 pool), and large
// enough to be a real swap rather than dust. The pool price is used
// for execution sizing only, NEVER as an oracle.

import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { writeFileSync } from "node:fs";
import { createPublicClient, http, parseAbi, decodeAbiParameters, decodeFunctionData, parseAbiParameters } from "viem";
import { baseSepolia } from "viem/chains";
import { fetchBestPool, USDC_SEPOLIA, WETH_SEPOLIA, estimatePriceImpact } from "./market-data.js";
import { AGENT_WALLET } from "./identity.js";
import { SEPOLIA_RPCS } from "./market-data.js";

// NOTE: @uniswap/* ESM builds fail under plain Node ESM (extensionless
// imports) — load their CJS builds via createRequire (Day-1 quirk).
const require = createRequire(import.meta.url);
const { Token, CurrencyAmount, Percent, TradeType } = require("@uniswap/sdk-core") as typeof import("@uniswap/sdk-core");
const { Pool, Route } = require("@uniswap/v3-sdk") as typeof import("@uniswap/v3-sdk");
const { Trade: RouterTrade } = require("@uniswap/router-sdk") as typeof import("@uniswap/router-sdk");
const { SwapRouter, UniversalRouterVersion, UNIVERSAL_ROUTER_ADDRESS } = require("@uniswap/universal-router-sdk") as typeof import("@uniswap/universal-router-sdk");

/** Permit2 — the Universal Router pulls input tokens through Permit2,
 *  so the WETH approval targets Permit2, NOT the router itself. The
 *  router then spends via a Permit2 permit the wallet signs at
 *  execution time (see EXECUTION-PLAN.md). */
export const PERMIT2_ADDRESS =
  "0x000000000022D473030F116dDEE9F6B43aC78BA3" as const;
export const SWAP_AMOUNT_IN_WETH = "0.002";
export const SWAP_AMOUNT_IN_RAW = 2_000_000_000_000_000n;
/** Slippage tolerance for the preview: 0.5%. */
export const SWAP_SLIPPAGE_BPS = 50;
/** Deadline for the preview: 20 minutes from build time. */
export const SWAP_DEADLINE_SECONDS = 20 * 60;
/** Universal Router version used for the preview (latest on Sepolia). */
export const ROUTER_VERSION = "V2_1_2";

/**
 * The V3_SWAP_EXACT_IN input layout the deployed V2_1_2 router decodes:
 * (recipient, amountIn, amountOutMinimum, path, payerIsUser,
 * minHopPriceX36). The 6th field (per-hop minimum prices, empty =
 * disabled) exists ONLY for router versions >= V2_1_1. The SDK
 * defaults urVersion to V2_0 and OMITS the field unless urVersion is
 * passed explicitly — and a 5-field input makes the V2_1_2 dispatcher
 * read the path-length word as an array offset and revert with no
 * reason data (found 3 Dec, Phase 2c: the first send attempt reverted
 * exactly this way; the pool swap, the callback, and the Permit2 pull
 * all simulate fine in isolation). This guard fails loudly instead of
 * producing a defective preview: it decodes the built execute()
 * calldata and asserts the 6-field shape plus the trade values.
 * Both swap-prep (build time) and exec-swap send (send time) call it.
 */
export function assertV3SwapCalldataShape(
  calldata: string,
  expected: { recipient: string; amountInRaw: bigint; amountOutMinimumRaw: bigint },
): void {
  const { functionName, args } = decodeFunctionData({
    abi: parseAbi([
      "function execute(bytes commands, bytes[] inputs, uint256 deadline) external payable",
    ]),
    data: calldata as `0x${string}`,
  });
  if (functionName !== "execute") throw new Error(`swap calldata is not execute(): ${functionName}`);
  const [commands, inputs] = args;
  if (commands !== "0x00") throw new Error(`unexpected swap command: ${commands} (expect 0x00 V3_SWAP_EXACT_IN)`);
  if (inputs.length !== 1) throw new Error(`unexpected swap inputs length: ${inputs.length} (expect 1)`);
  // Six fields — a 5-field encoding throws here (offset out of range),
  // which is exactly the defect this guard exists to catch.
  const [recipient, amountIn, amountOutMin, path, payerIsUser, minHopPriceX36] =
    decodeAbiParameters(
      parseAbiParameters("address, uint256, uint256, bytes, bool, uint256[]"),
      inputs[0] as `0x${string}`,
    );
  if ((recipient as string).toLowerCase() !== expected.recipient.toLowerCase()) {
    throw new Error(`swap calldata recipient mismatch: ${recipient} (expect ${expected.recipient})`);
  }
  if ((amountIn as bigint) !== expected.amountInRaw) {
    throw new Error(`swap calldata amountIn mismatch: ${amountIn} (expect ${expected.amountInRaw})`);
  }
  if ((amountOutMin as bigint) !== expected.amountOutMinimumRaw) {
    throw new Error(`swap calldata amountOutMinimum mismatch: ${amountOutMin} (expect ${expected.amountOutMinimumRaw})`);
  }
  if ((path as string).length !== 2 + 43 * 2) {
    throw new Error(`swap calldata path length mismatch: ${(path as string).length} chars (expect a single-hop 43-byte path)`);
  }
  if (payerIsUser !== true) throw new Error(`swap calldata payerIsUser is not true: ${payerIsUser}`);
  if (!Array.isArray(minHopPriceX36)) throw new Error("swap calldata minHopPriceX36 is not an array");
}

const ERC20_ABI = parseAbi([
  "function balanceOf(address owner) external view returns (uint256)",
  "function allowance(address owner, address spender) external view returns (uint256)",
]);

export interface SwapPreview {
  generatedAt: string;
  chainId: 84532;
  chain: "Base Sepolia";
  pair: "WETH -> USDC";
  pool: {
    address: string;
    fee: number;
    tick: number;
    priceUsdcPerWeth: number;
    blockNumber: string;
    rpcUsed: string;
  };
  amountIn: { weth: string; raw: string };
  quote: {
    expectedOutUsdc: string;
    expectedOutRaw: string;
    amountOutMinimumUsdc: string;
    amountOutMinimumRaw: string;
    slippageBps: number;
    executionPriceUsdcPerWeth: number;
    /** Impact of the equivalent USDC notional, from the sizing proxy. */
    priceImpactPct: number | null;
    /** How the quote was computed (see the comment at step 3). */
    quoteMethod: string;
  };
  router: {
    version: string;
    address: string;
    codePresent: boolean;
    creationBlock: number | null;
  };
  unsignedTx: {
    to: string;
    data: string;
    value: string;
    from: string;
    deadline: number;
  };
  gas: {
    estimate: string | null;
    estimateError: string | null;
    gasPriceWei: string | null;
    maxFeePerGasWei: string | null;
    estimatedCostEth: string | null;
    /** Gas estimate for the WETH approve tx (simulates cleanly pre-funding). */
    approveEstimate: string | null;
    approveEstimateError: string | null;
  };
  walletReadOnly: {
    address: string;
    ethBalanceWei: string;
    wethBalanceRaw: string;
    usdcBalanceRaw: string;
    /** WETH allowance to Permit2 (the approval the router flow needs). */
    wethAllowanceToPermit2Raw: string;
    permit2: string;
    needsWethApproval: boolean;
    needsTestnetEth: boolean;
  };
  status: "PREVIEW ONLY — NOT SIGNED, NOT SENT";
}

async function main(): Promise<void> {
  const generatedAt = new Date().toISOString();
  console.log(`\n=== Swap prep (PREVIEW ONLY) — ${generatedAt} ===\n`);

  // 1. Live pool (deepest readable WETH/USDC pool).
  const poolRes = await fetchBestPool();
  if (!poolRes.pool) {
    throw new Error(
      "no readable WETH/USDC pool on Base Sepolia; cannot build a swap preview " +
        `(attempts: ${JSON.stringify(poolRes.attempts)})`,
    );
  }
  const poolSnap = poolRes.pool;
  console.log(
    `Pool ${poolSnap.address} fee=${poolSnap.fee} tick=${poolSnap.tick} ` +
      `price=${poolSnap.priceUsdcPerWeth.toFixed(2)} USDC/WETH block=${poolSnap.blockNumber}`,
  );

  const client = createPublicClient({
    chain: baseSepolia,
    transport: http(SEPOLIA_RPCS[0], { timeout: 15_000 }),
  });

  // 2. Router address (SDK constant) + bytecode check (read-only).
  const routerAddress = UNIVERSAL_ROUTER_ADDRESS(
    UniversalRouterVersion[ROUTER_VERSION as keyof typeof UniversalRouterVersion],
    84532,
  ) as `0x${string}`;
  const routerCode = await client.getBytecode({ address: routerAddress });
  const codePresent = routerCode !== undefined && routerCode !== "0x";
  console.log(`Universal Router ${ROUTER_VERSION}: ${routerAddress} (code present: ${codePresent})`);
  if (!codePresent) throw new Error(`no code at Universal Router address ${routerAddress}`);

  // 3. Build the v3 pool + route + exact-input trade from live state.
  //
  // Quote WITHOUT sdkPool.getOutputAmount: that call needs a tick data
  // provider (an empty tick list fails inside it with "LENGTH"), and the
  // pool's real initialized ticks would require a TickLens read. Instead
  // the quote uses the same documented constant-product approximation as
  // estimatePriceImpact in market-data.ts (virtual reserves x = L/sqrtP,
  // y = L*sqrtP), in the WETH -> USDC direction, with the pool fee
  // haircut on the input. The swap is tiny (~$8 against ~$35k of
  // virtual USDC) and stays inside the current tick, where the
  // approximation is exact. The trade is built unchecked (explicit
  // in/out amounts) — the router SDK only encodes the path from the
  // Route, it never re-quotes.
  const weth = new Token(84532, WETH_SEPOLIA, 18, "WETH", "Wrapped Ether");
  const usdc = new Token(84532, USDC_SEPOLIA, 6, "USDC", "USD Coin");
  const sdkPool = new Pool(
    usdc,
    weth,
    poolSnap.fee,
    poolSnap.sqrtPriceX96,
    poolSnap.liquidity,
    poolSnap.tick,
  );
  const route = new Route([sdkPool], weth, usdc);
  const sqrtP = Math.sqrt(Math.pow(1.0001, poolSnap.tick));
  const xUsdcRaw = Number(BigInt(poolSnap.liquidity)) / sqrtP; // virtual USDC, raw
  const yWethRaw = Number(BigInt(poolSnap.liquidity)) * sqrtP; // virtual WETH, raw
  const feeBps = poolSnap.fee / 100; // fee tier 3000 -> 30 bps
  const amountInAfterFeeRaw =
    Number(SWAP_AMOUNT_IN_RAW) * (1 - feeBps / 10_000);
  const outUsdcRaw =
    (xUsdcRaw * amountInAfterFeeRaw) / (yWethRaw + amountInAfterFeeRaw);
  const inputAmount = CurrencyAmount.fromRawAmount(weth, SWAP_AMOUNT_IN_RAW.toString());
  const outputAmount = CurrencyAmount.fromRawAmount(
    usdc,
    Math.floor(outUsdcRaw).toString(),
  );
  const trade = new RouterTrade({
    v3Routes: [{ routev3: route, inputAmount, outputAmount }],
    tradeType: TradeType.EXACT_INPUT,
  });
  const expectedOutRaw = BigInt(outputAmount.quotient.toString());
  const expectedOutUsdc = Number(expectedOutRaw) / 1e6;
  const amountOutMinimumRaw =
    (expectedOutRaw * BigInt(10_000 - SWAP_SLIPPAGE_BPS)) / 10_000n;
  const amountOutMinimumUsdc = Number(amountOutMinimumRaw) / 1e6;
  const notionalUsd = Number(SWAP_AMOUNT_IN_WETH) * poolSnap.priceUsdcPerWeth;
  const impact = estimatePriceImpact(BigInt(poolSnap.liquidity), poolSnap.tick, notionalUsd);
  console.log(
    `Quote: ${SWAP_AMOUNT_IN_WETH} WETH -> ${expectedOutUsdc.toFixed(6)} USDC ` +
      `(min ${amountOutMinimumUsdc.toFixed(6)} USDC at ${SWAP_SLIPPAGE_BPS / 100}% slippage, ` +
      `exec price ${(expectedOutUsdc / Number(SWAP_AMOUNT_IN_WETH)).toFixed(2)} USDC/WETH, ` +
      `impact ${impact ? impact.impactPct.toFixed(4) : "n/a"}%)`,
  );

  // 4. Universal Router call data (unsigned, off-chain encoding).
  const deadline = Math.floor(Date.now() / 1000) + SWAP_DEADLINE_SECONDS;
  const { calldata, value } = SwapRouter.swapCallParameters(trade, {
    recipient: AGENT_WALLET,
    slippageTolerance: new Percent(SWAP_SLIPPAGE_BPS, 10_000),
    // This SDK version names the field deadlineOrPreviousBlockhash.
    deadlineOrPreviousBlockhash: deadline,
    // REQUIRED: the SDK defaults urVersion to V2_0, which encodes the
    // V3_SWAP_EXACT_IN input WITHOUT the 6th minHopPriceX36 field —
    // but the deployed router is V2_1_2 and decodes six fields, so a
    // default-version preview reverts on send with no reason data
    // (Phase 2c, 3 Dec). Pass the deployed version explicitly.
    urVersion: UniversalRouterVersion[ROUTER_VERSION as keyof typeof UniversalRouterVersion],
  });
  console.log(`Calldata built: ${calldata.length} chars, value ${value.toString()}`);
  // Fail loudly on a wrong input layout instead of writing a preview
  // that can never execute (see assertV3SwapCalldataShape above).
  assertV3SwapCalldataShape(calldata, {
    recipient: AGENT_WALLET,
    amountInRaw: SWAP_AMOUNT_IN_RAW,
    amountOutMinimumRaw,
  });
  console.log("Calldata shape OK: V3_SWAP_EXACT_IN, 6 fields (incl. minHopPriceX36), values match the trade");

  // 5. Gas estimate (simulation only — no transaction is sent).
  let gasEstimate: bigint | null = null;
  let gasEstimateError: string | null = null;
  try {
    gasEstimate = await client.estimateGas({
      account: AGENT_WALLET,
      to: routerAddress,
      data: calldata as `0x${string}`,
      value: BigInt(value.toString()),
    });
  } catch (err) {
    gasEstimateError = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    console.log(`Gas estimate failed (simulation only, nothing sent): ${gasEstimateError}`);
  }
  const feeData = await client.estimateFeesPerGas().catch(() => null);
  const gasPrice = await client.getGasPrice().catch(() => null);
  const maxFee = feeData?.maxFeePerGas ?? gasPrice ?? null;
  const estimatedCostEth =
    gasEstimate !== null && maxFee !== null
      ? (Number(gasEstimate * maxFee) / 1e18).toFixed(8)
      : null;
  if (gasEstimate !== null) {
    console.log(`Gas estimate: ${gasEstimate} units; maxFee ${maxFee} wei; ~${estimatedCostEth} ETH`);
  }
  // The swap simulation reverts while the wallet holds no WETH and has
  // given no allowance (expected pre-funding state) — so estimate the
  // WETH approve transaction instead: it needs no balance and gives the
  // execution step a real gas number for its first transaction. The
  // approval targets Permit2 (see PERMIT2_ADDRESS above), which is what
  // the Universal Router pulls through.
  let approveGasEstimate: bigint | null = null;
  let approveGasError: string | null = null;
  try {
    const { encodeFunctionData } = await import("viem");
    const approveData = encodeFunctionData({
      abi: parseAbi(["function approve(address spender, uint256 amount) external returns (bool)"]),
      functionName: "approve",
      args: [PERMIT2_ADDRESS, SWAP_AMOUNT_IN_RAW],
    });
    approveGasEstimate = await client.estimateGas({
      account: AGENT_WALLET,
      to: WETH_SEPOLIA,
      data: approveData,
    });
    console.log(`Approve gas estimate: ${approveGasEstimate} units`);
  } catch (err) {
    approveGasError = (err instanceof Error ? err.message : String(err)).slice(0, 300);
    console.log(`Approve gas estimate failed: ${approveGasError}`);
  }

  // 6. Read-only wallet state (balances + router allowance).
  const [ethBalance, wethBalance, usdcBalance, allowance] = await Promise.all([
    client.getBalance({ address: AGENT_WALLET }),
    client.readContract({ address: WETH_SEPOLIA, abi: ERC20_ABI, functionName: "balanceOf", args: [AGENT_WALLET] }),
    client.readContract({ address: USDC_SEPOLIA, abi: ERC20_ABI, functionName: "balanceOf", args: [AGENT_WALLET] }),
    client.readContract({ address: WETH_SEPOLIA, abi: ERC20_ABI, functionName: "allowance", args: [AGENT_WALLET, PERMIT2_ADDRESS] }),
  ]);
  const needsWethApproval = (allowance as bigint) < SWAP_AMOUNT_IN_RAW;
  const needsTestnetEth = ethBalance === 0n;
  console.log(
    `Wallet ${AGENT_WALLET}: ETH ${ethBalance} wei, WETH ${wethBalance}, ` +
      `USDC ${usdcBalance}, WETH allowance to Permit2 ${allowance} ` +
      `(approval needed: ${needsWethApproval}, testnet ETH needed: ${needsTestnetEth})`,
  );

  const preview: SwapPreview = {
    generatedAt,
    chainId: 84532,
    chain: "Base Sepolia",
    pair: "WETH -> USDC",
    pool: {
      address: poolSnap.address,
      fee: poolSnap.fee,
      tick: poolSnap.tick,
      priceUsdcPerWeth: poolSnap.priceUsdcPerWeth,
      blockNumber: poolSnap.blockNumber,
      rpcUsed: poolSnap.rpcUsed,
    },
    amountIn: { weth: SWAP_AMOUNT_IN_WETH, raw: SWAP_AMOUNT_IN_RAW.toString() },
    quote: {
      expectedOutUsdc: expectedOutUsdc.toFixed(6),
      expectedOutRaw: expectedOutRaw.toString(),
      amountOutMinimumUsdc: amountOutMinimumUsdc.toFixed(6),
      amountOutMinimumRaw: amountOutMinimumRaw.toString(),
      slippageBps: SWAP_SLIPPAGE_BPS,
      executionPriceUsdcPerWeth: expectedOutUsdc / Number(SWAP_AMOUNT_IN_WETH),
      priceImpactPct: impact ? impact.impactPct : null,
      quoteMethod:
        "constant-product approximation on virtual reserves (x = L/sqrtP, y = L*sqrtP), " +
        "WETH -> USDC direction, 0.3% pool fee haircut on input; exact while the swap stays in-tick",
    },
    router: {
      version: ROUTER_VERSION,
      address: routerAddress,
      codePresent,
      creationBlock: null,
    },
    unsignedTx: {
      to: routerAddress,
      data: calldata as string,
      value: value.toString(),
      from: AGENT_WALLET,
      deadline,
    },
    gas: {
      estimate: gasEstimate === null ? null : gasEstimate.toString(),
      estimateError: gasEstimateError,
      gasPriceWei: gasPrice === null ? null : gasPrice.toString(),
      maxFeePerGasWei: maxFee === null ? null : maxFee.toString(),
      estimatedCostEth,
      approveEstimate: approveGasEstimate === null ? null : approveGasEstimate.toString(),
      approveEstimateError: approveGasError,
    },
    walletReadOnly: {
      address: AGENT_WALLET,
      ethBalanceWei: ethBalance.toString(),
      wethBalanceRaw: (wethBalance as bigint).toString(),
      usdcBalanceRaw: (usdcBalance as bigint).toString(),
      wethAllowanceToPermit2Raw: (allowance as bigint).toString(),
      permit2: PERMIT2_ADDRESS,
      needsWethApproval,
      needsTestnetEth,
    },
    status: "PREVIEW ONLY — NOT SIGNED, NOT SENT",
  };

  const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/src
  const outPath = join(HERE, "..", "..", "data", "swap-preview.json");
  writeFileSync(outPath, JSON.stringify(preview, null, 2), "utf8");
  console.log(`\nPreview written: agent/data/swap-preview.json`);
  console.log(`STATUS: ${preview.status}`);
}

const isMain =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error("SWAP-PREP FATAL:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
