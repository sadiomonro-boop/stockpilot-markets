// Day-1 smoke test + Uniswap-testnet feasibility checks (ETHGlobal Agentic Markets).
// READ-ONLY: no keys, no wallet, no transactions. Run: npm run build && node dist/src/smoke-day1.js
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createPublicClient,
  encodeAbiParameters,
  http,
  keccak256,
  parseAbi,
} from "viem";
import { baseSepolia, mainnet } from "viem/chains";
import { getEnsAddress } from "viem/ens";
import type { FeeAmount as FeeAmountType } from "@uniswap/v3-sdk";
// NOTE: @uniswap/* ESM builds use extensionless relative imports and fail
// under plain Node ESM resolution (ERR_MODULE_NOT_FOUND for
// dist/esm/src/addresses). Their CJS builds load fine, so import them via
// createRequire. This is a packaging quirk, not a code bug.
const require = createRequire(import.meta.url);
const { Token } = require("@uniswap/sdk-core") as typeof import("@uniswap/sdk-core");
const { FeeAmount, Pool } = require("@uniswap/v3-sdk") as typeof import("@uniswap/v3-sdk");
const UniversalRouterSDK = require("@uniswap/universal-router-sdk") as Record<string, unknown>;
const { Client: HederaClient } = require("@hashgraph/sdk") as typeof import("@hashgraph/sdk");

function pkgVersion(name: string): string {
  // NB: require('<pkg>/package.json') is blocked by the Uniswap packages'
  // "exports" map, so read the file directly instead.
  try {
    const raw = readFileSync(join(process.cwd(), "node_modules", name, "package.json"), "utf8");
    return (JSON.parse(raw) as { version: string }).version;
  } catch (e) {
    return `UNREADABLE: ${e instanceof Error ? e.message : String(e)}`;
  }
}

const SEPOLIA_RPC = "https://sepolia.base.org";
const V3_FACTORY = "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24" as const;
const WETH = "0x4200000000000000000000000000000000000006" as const;
const USDC_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as const; // Circle test USDC (docs)
const V4_POOL_MANAGER =
  "0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408" as const; // Uniswap docs, Base Sepolia
const V4_STATE_VIEW =
  "0x571291b572ed32ce6751a2cb2486ebee8defb9b4" as const; // Uniswap docs, Base Sepolia
const TRADE_JOURNAL =
  "0x91e643Be543078DFA2CbE4101e06e80C7d62E0F4" as const;
// Coinbase B20 tokenized-stock contracts (Base MAINNET only, from agent/token-list.json)
const B20_MAINNET: Record<string, `0x${string}`> = {
  AAPLc: "0xb200000000000000000000C2e324d24d7eEcd1fb",
  AMZNc: "0xb200000000000000000000d9192b6B456483C2E8",
  GOOGLc: "0xb2000000000000000000002D0BA3164cc74f58B7",
  METAc: "0xb2000000000000000000008bC8786B856E61707C",
  MSFTc: "0xB200000000000000000000Ab99cFa739E253872B",
  MSTRc: "0xb2000000000000000000004884b426556b92883d",
  NVDAc: "0xb20000000000000000000078ee7ce2fE4908108C",
  SNDKc: "0xb200000000000000000000397293Cb8cda9a10c5",
  SPCXc: "0xb2000000000000000000007b9fcbd005511aCBd5",
  TSLAc: "0xb2000000000000000000001e800a7f5189430cD0",
};

const FACTORY_ABI = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool)",
]);
const POOL_ABI = parseAbi([
  "function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() external view returns (uint128)",
]);
const ERC20_ABI = parseAbi([
  "function symbol() external view returns (string)",
  "function decimals() external view returns (uint8)",
]);
const STATE_VIEW_ABI = parseAbi([
  "function getSlot0(bytes32 poolId) external view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) external view returns (uint128 liquidity)",
]);

async function main(): Promise<void> {
  console.log("=== 1. SDK versions ===");
  for (const name of [
    "viem",
    "@uniswap/sdk-core",
    "@uniswap/v3-sdk",
    "@uniswap/universal-router-sdk",
    "@hashgraph/sdk",
  ]) {
    console.log(`${name}: ${pkgVersion(name)}`);
  }

  console.log("\n=== 2. SDK imports ===");
  console.log("sdk-core Token:", typeof Token);
  console.log("v3-sdk FeeAmount:", JSON.stringify(FeeAmount), "| Pool:", typeof Pool);
  console.log(
    "universal-router-sdk exports:",
    Object.keys(UniversalRouterSDK).sort().join(", "),
  );
  console.log("viem ENS getEnsAddress:", typeof getEnsAddress);
  const hedera = HederaClient.forTestnet();
  console.log("Hedera Client.forTestnet(): OK, network =", JSON.stringify(hedera.network));

  // Off-chain SDK sanity: build Token objects + a Pool from live data later.
  const weth = new Token(84532, WETH, 18, "WETH", "Wrapped Ether");
  const usdc = new Token(84532, USDC_SEPOLIA, 6, "USDC", "USD Coin");
  console.log(`sdk-core Tokens OK: ${weth.symbol}/${weth.decimals} + ${usdc.symbol}/${usdc.decimals}`);

  console.log("\n=== 3. Base Sepolia read-only checks ===");
  const client = createPublicClient({ chain: baseSepolia, transport: http(SEPOLIA_RPC) });
  const chainId = await client.getChainId();
  console.log("chainId:", chainId, chainId === 84532 ? "(Base Sepolia OK)" : "(UNEXPECTED)");
  const block = await client.getBlockNumber();
  console.log("latest block:", block.toString());

  const code = async (addr: `0x${string}`): Promise<string> => {
    const b = await client.getBytecode({ address: addr });
    return b ?? "0x";
  };
  console.log("v3 factory code:", (await code(V3_FACTORY)).length > 2 ? "present" : "ABSENT");
  console.log("v4 PoolManager code:", (await code(V4_POOL_MANAGER)).length > 2 ? "present" : "ABSENT");
  console.log("v4 StateView code:", (await code(V4_STATE_VIEW)).length > 2 ? "present" : "ABSENT");
  console.log("TradeJournal code:", (await code(TRADE_JOURNAL)).length > 2 ? "present" : "ABSENT");
  try {
    const [sym, dec] = await Promise.all([
      client.readContract({ address: USDC_SEPOLIA, abi: ERC20_ABI, functionName: "symbol" }),
      client.readContract({ address: USDC_SEPOLIA, abi: ERC20_ABI, functionName: "decimals" }),
    ]);
    console.log(`test USDC ${USDC_SEPOLIA}: symbol=${sym} decimals=${dec}`);
  } catch (e) {
    console.log("test USDC read FAILED:", e instanceof Error ? e.message : String(e));
  }

  console.log("\n--- v3 WETH/USDC pools (factory getPool) ---");
  const pools: { fee: number; address: `0x${string}` }[] = [];
  for (const fee of [100, 500, 3000, 10000]) {
    try {
      const pool = await client.readContract({
        address: V3_FACTORY,
        abi: FACTORY_ABI,
        functionName: "getPool",
        args: [WETH, USDC_SEPOLIA, fee],
      });
      console.log(`fee ${fee}: ${pool}`);
      if (pool !== "0x0000000000000000000000000000000000000000") {
        pools.push({ fee, address: pool });
      }
    } catch (e) {
      console.log(`fee ${fee}: ERROR`, e instanceof Error ? e.message : String(e));
    }
  }
  for (const { fee, address } of pools) {
    try {
      const [slot0, liquidity] = await Promise.all([
        client.readContract({ address, abi: POOL_ABI, functionName: "slot0" }),
        client.readContract({ address, abi: POOL_ABI, functionName: "liquidity" }),
      ]);
      // Prove the v3 SDK works on live data: construct a Pool object. The
      // SDK (JSBI bigints) is the source of the human-readable price —
      // Number(sqrtPriceX96) loses precision at 2^96 scale, so never
      // compute the price from a JS number.
      const sdkPool = new Pool(
        usdc,
        weth,
        fee as FeeAmountType,
        slot0[0].toString(),
        liquidity.toString(),
        slot0[1],
      );
      console.log(
        `pool ${address} fee=${fee} tick=${slot0[1]} sqrtPriceX96=${slot0[0].toString()} ` +
          `liquidity=${liquidity.toString()} price=${sdkPool.token1Price.toSignificant(6)} USDC/WETH`,
      );
      console.log(
        `  v3-sdk Pool OK: token0Price=${sdkPool.token0Price.toSignificant(6)} ` +
          `token1Price=${sdkPool.token1Price.toSignificant(6)}`,
      );
    } catch (e) {
      console.log(`pool ${address}: ERROR`, e instanceof Error ? e.message : String(e));
    }
  }
  if (pools.length === 0) console.log("NO v3 WETH/USDC pool exists on Base Sepolia.");

  console.log("\n--- v4 WETH/USDC pools (StateView) ---");
  // currency0 < currency1 by address: USDC 0x036C... < WETH 0x4200...
  const poolKeyTypes = [
    { type: "address" },
    { type: "address" },
    { type: "uint24" },
    { type: "int24" },
    { type: "address" },
  ] as const;
  for (const [fee, tickSpacing] of [
    [500, 10],
    [3000, 60],
    [10000, 200],
  ] as const) {
    const poolId = keccak256(
      encodeAbiParameters(poolKeyTypes, [
        USDC_SEPOLIA,
        WETH,
        fee,
        tickSpacing,
        "0x0000000000000000000000000000000000000000",
      ]),
    );
    try {
      const [slot0, liquidity] = await Promise.all([
        client.readContract({
          address: V4_STATE_VIEW,
          abi: STATE_VIEW_ABI,
          functionName: "getSlot0",
          args: [poolId],
        }),
        client.readContract({
          address: V4_STATE_VIEW,
          abi: STATE_VIEW_ABI,
          functionName: "getLiquidity",
          args: [poolId],
        }),
      ]);
      const exists = slot0[0] !== 0n;
      console.log(
        `fee=${fee} tickSpacing=${tickSpacing} poolId=${poolId.slice(0, 18)}... ` +
          `exists=${exists} sqrtPriceX96=${slot0[0].toString()} tick=${slot0[1]} ` +
          `liquidity=${liquidity.toString()}`,
      );
    } catch (e) {
      console.log(
        `fee=${fee}: ERROR`,
        e instanceof Error ? e.message.slice(0, 200) : String(e),
      );
    }
  }

  console.log("\n--- B20 tokenized stocks on Base Sepolia (expect: none) ---");
  for (const [symbol, addr] of Object.entries(B20_MAINNET)) {
    const c = await code(addr);
    console.log(`${symbol} ${addr}: ${c.length > 2 ? "CODE PRESENT (unexpected!)" : "no contract"}`);
  }

  console.log("\n=== 4. ENS (viem built-in, mainnet read-only) ===");
  try {
    const eth = createPublicClient({ chain: mainnet, transport: http("https://cloudflare-eth.com") });
    const result = await Promise.race([
      getEnsAddress(eth, { name: "vitalik.eth" }),
      new Promise<null>((_, reject) =>
        setTimeout(() => reject(new Error("timeout after 15s")), 15000),
      ),
    ]);
    console.log("getEnsAddress('vitalik.eth') =", result, "(viem ENS read path works)");
  } catch (e) {
    console.log(
      "ENS live lookup skipped/failed (non-blocking):",
      e instanceof Error ? e.message.slice(0, 200) : String(e),
    );
  }

  console.log("\nSMOKE-DAY1 DONE (read-only, no transactions sent)");
  hedera.close(); // else the Hedera gRPC handles keep node alive forever
}

main().catch((e) => {
  console.error("SMOKE-DAY1 FATAL:", e instanceof Error ? e.message : String(e));
  process.exit(1);
});
