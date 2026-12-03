// Market-data layer (Day 2, ETHGlobal Agentic Markets).
//
// Produces ONE deterministic, JSON-serializable market snapshot combining:
//   - Uniswap v3 WETH/USDC pool reads on Base Sepolia (execution / sizing
//     only — NEVER an oracle: testnet pool prices diverge up to 2.5x across
//     fee tiers, see FEASIBILITY.md), and
//   - Chainlink total-return NAV quotes for the 10 B20 tokenized stocks
//     (the actual price source, reused from the live agent's feed code in
//     data.ts — fetchChainlinkNavs + buildQuotes).
//
// READ-ONLY: no keys, no wallet, no transactions. A failed RPC read never
// crashes the snapshot: the pool comes back null and the failure is recorded
// in `warnings`, so Day 3's strategy can decide what to do with a partial
// snapshot instead of getting an exception.
//
// Snapshot interface (what Day 3's strategy extension consumes):
//   MarketSnapshot { version, generatedAt, agentIdentity, chainIds,
//                    pool, priceImpact, stocks, baseBlockNumber, warnings }
//   - agentIdentity: the planned ENS identity (Day 4) — the agent this
//     snapshot belongs to; ensStatus is "planned" until registered.
//   - pool: one PoolSnapshot (deepest readable WETH/USDC pool) or null.
//   - priceImpact: [{ notionalUsd, spotPriceUsdcPerWeth,
//     executionPriceUsdcPerWeth, amountOutWeth, impactPct }] for a
//     USDC -> WETH buy at fixed notionals ($100, $1,000).
//   - stocks: exactly 10 StockNavQuote entries, one per UNIVERSE symbol.

import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createPublicClient, http, parseAbi } from "viem";
import type { HttpTransport, PublicClient } from "viem";
import { base, baseSepolia } from "viem/chains";
import {
  AGGREGATOR_ABI,
  BASE_RPCS,
  SEPOLIA_CHAIN_ID,
  UNIVERSE,
} from "./config.js";
import { buildQuotes, fetchChainlinkNavs, fetchTokenList } from "./data.js";
import { agentIdentity } from "./identity.js";
import type { AgentIdentity } from "./identity.js";
import type { PriceSource } from "./types.js";

// ---------------------------------------------------------------------------
// Constants: Uniswap v3 on Base Sepolia (verified on-chain, Day 1)
// ---------------------------------------------------------------------------

/** Uniswap v3 factory on Base Sepolia (official Uniswap docs). */
export const V3_FACTORY =
  "0x4752ba5DBc23f44D87826276BF6Fd6b1C372aD24" as const;
/** Wrapped Ether on Base Sepolia (canonical Optimism-style WETH). */
export const WETH_SEPOLIA =
  "0x4200000000000000000000000000000000000006" as const;
/** Circle test USDC on Base Sepolia (Uniswap docs). */
export const USDC_SEPOLIA =
  "0x036CbD53842c5426634e7929541eC2318f3dCF7e" as const;

/** Base Sepolia RPCs, tried in order. Public RPCs are slow/flaky from this
 *  VM, so the snapshot never depends on a single one. */
export const SEPOLIA_RPCS = [
  "https://sepolia.base.org",
  "https://base-sepolia-rpc.publicnode.com",
];

/** Fee tiers, deepest-first by the liquidity Day 1 measured on-chain
 *  (0.3%: 5.41e14, 0.01%: 5.33e13, 0.05%: 2.45e12, 1%: 5.77e10). */
export const POOL_FEE_TIERS = [3000, 100, 500, 10000] as const;

/** Pool addresses recorded Day 1 (FEASIBILITY.md). Used only when the
 *  factory `getPool` lookup fails — a direct read of a known pool beats
 *  giving up on the snapshot. */
export const KNOWN_POOLS: Record<number, `0x${string}`> = {
  100: "0x57183717A087d2fe3Ad890873877244c3B96156c",
  500: "0x94bfc0574FF48E92cE43d495376C477B1d0EEeC0",
  3000: "0x46880b404CD35c165EDdefF7421019F8dD25F4Ad",
  10000: "0x4664755562152EDDa3a3073850FB62835451926a",
};

/** Notionals (USD) the price-impact estimate is computed for. */
export const IMPACT_NOTIONALS_USD = [100, 1000] as const;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as const;
const TOKEN_LIST_PATH = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "token-list.json",
);

const FACTORY_ABI = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) external view returns (address pool)",
]);
const POOL_ABI = parseAbi([
  "function slot0() external view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)",
  "function liquidity() external view returns (uint128)",
]);

// ---------------------------------------------------------------------------
// Snapshot types
// ---------------------------------------------------------------------------

export interface PoolSnapshot {
  address: `0x${string}`;
  /** Fee tier in hundredths of a bip, e.g. 3000 = 0.3%. */
  fee: number;
  tick: number;
  /** bigint as a decimal string (JSON-safe). */
  sqrtPriceX96: string;
  /** bigint as a decimal string (JSON-safe). */
  liquidity: string;
  /** Decimal-adjusted USDC per WETH, from sqrtPriceX96. Execution/sizing
   *  only — NOT an oracle. */
  priceUsdcPerWeth: number;
  /** Base Sepolia block the read came from. */
  blockNumber: string;
  rpcUsed: string;
  /** True when the factory lookup failed and a recorded Day-1 address was
   *  read directly. */
  fallbackUsed: boolean;
}

export interface PriceImpactEstimate {
  notionalUsd: number;
  spotPriceUsdcPerWeth: number;
  executionPriceUsdcPerWeth: number;
  amountOutWeth: number;
  /** (execution - spot) / spot * 100, for a USDC -> WETH buy. */
  impactPct: number;
}

export interface StockNavQuote {
  symbol: string;
  priceUsd: number | null;
  source: PriceSource;
  /** ISO timestamp of the NAV round / API quote, null when unknown. */
  updatedAt: string | null;
  /** Chainlink aggregator on Base mainnet. */
  feed: `0x${string}`;
}

export interface MarketSnapshot {
  version: 1;
  /** ISO timestamp of the snapshot build. */
  generatedAt: string;
  /** Day 4: the agent this snapshot belongs to (planned ENS name +
   *  wallet). The ENS name is "planned" until registered — see
   *  ENS-IDENTITY.md. */
  agentIdentity: AgentIdentity;
  chainIds: { base: 8453; baseSepolia: 84532 };
  /** Deepest readable WETH/USDC pool, or null when every Sepolia read
   *  failed (see warnings). */
  pool: PoolSnapshot | null;
  /** Price-impact estimates at IMPACT_NOTIONALS_USD; empty when pool is
   *  null. */
  priceImpact: PriceImpactEstimate[];
  /** Always 10 entries, one per UNIVERSE symbol. */
  stocks: StockNavQuote[];
  /** Base mainnet block the NAV reads came from, null when unknown. */
  baseBlockNumber: string | null;
  /** Non-fatal problems: failed RPCs, fallbacks, stale/unavailable quotes. */
  warnings: string[];
}

// ---------------------------------------------------------------------------
// Pure functions (no network — fully unit-testable)
// ---------------------------------------------------------------------------

/** Price of token1 in token0 (human units) from a v3 tick.
 *  tick encodes the raw price 1.0001^tick = token1/token0 in raw units, so
 *  the decimal-adjusted price is 10^(dec1-dec0) / 1.0001^tick.
 *  Verified against all four Day-1 recorded prices (error <= 0.01%). */
export function tickToPrice(
  tick: number,
  token0Decimals: number,
  token1Decimals: number,
): number {
  return (
    Math.pow(10, token1Decimals - token0Decimals) / Math.pow(1.0001, tick)
  );
}

/** Price of token1 in token0 (human units) from sqrtPriceX96, in exact
 *  bigint arithmetic: price = 10^(dec1-dec0) * 2^192 / sqrtPriceX96^2.
 *  Result is rounded to 6 decimal places (more than enough for a
 *  testnet execution price). Throws on a non-positive sqrtPriceX96. */
export function priceFromSqrtPriceX96(
  sqrtPriceX96: bigint,
  token0Decimals: number,
  token1Decimals: number,
): number {
  if (sqrtPriceX96 <= 0n) {
    throw new RangeError("sqrtPriceX96 must be positive");
  }
  const scale = 1_000_000n;
  const numerator =
    10n ** BigInt(token1Decimals - token0Decimals) * 2n ** 192n * scale;
  const scaled = numerator / (sqrtPriceX96 * sqrtPriceX96);
  return Number(scaled) / 1_000_000;
}

/** Reconstruct sqrtPriceX96 from a tick (float64 approximation, ~1e-9
 *  relative error). Used to replay recorded Day-1 pool states in tests;
 *  live code always reads sqrtPriceX96 from the pool, never this. */
export function sqrtPriceX96FromTick(tick: number): bigint {
  return BigInt(Math.round(2 ** 96 * Math.sqrt(Math.pow(1.0001, tick))));
}

/** Turn a raw `slot0` + `liquidity` read into a PoolSnapshot. Pure: the
 *  caller supplies the block number and RPC that produced the read. */
export function parsePoolRead(
  address: `0x${string}`,
  fee: number,
  slot0: readonly [bigint, number, number, number, number, number, boolean],
  liquidity: bigint,
  blockNumber: bigint,
  rpcUsed: string,
  fallbackUsed = false,
): PoolSnapshot {
  const [sqrtPriceX96, tick] = slot0;
  return {
    address,
    fee,
    tick,
    sqrtPriceX96: sqrtPriceX96.toString(),
    liquidity: liquidity.toString(),
    // token0 = USDC (6 decimals), token1 = WETH (18 decimals).
    priceUsdcPerWeth: priceFromSqrtPriceX96(sqrtPriceX96, 6, 18),
    blockNumber: blockNumber.toString(),
    rpcUsed,
    fallbackUsed,
  };
}

/** Price impact of buying WETH with USDC in a v3 pool, from the pool's
 *  in-range liquidity and current tick.
 *
 *  Approximation (documented, not hidden): the pool's virtual reserves
 *  x = L / sqrtP (token0) and y = L * sqrtP (token1) are treated as a
 *  constant-product pool, so a buy of dx token0 gets
 *  dy = y * dx / (x + dx) token1. This is exact while the swap stays
 *  inside the current tick; for the $100/$1,000 notionals used here
 *  against a pool with ~$35k of virtual USDC it does. Returns null when
 *  the pool has no usable liquidity. A zero notional has zero impact. */
export function estimatePriceImpact(
  liquidity: bigint,
  tick: number,
  notionalUsd: number,
  token0Decimals = 6,
  token1Decimals = 18,
): PriceImpactEstimate | null {
  if (liquidity <= 0n) return null;
  const spotPrice = tickToPrice(tick, token0Decimals, token1Decimals);
  if (notionalUsd <= 0) {
    return {
      notionalUsd,
      spotPriceUsdcPerWeth: spotPrice,
      executionPriceUsdcPerWeth: spotPrice,
      amountOutWeth: 0,
      impactPct: 0,
    };
  }
  const sqrtP = Math.sqrt(Math.pow(1.0001, tick));
  const x = Number(liquidity) / sqrtP; // virtual USDC, raw units
  const y = Number(liquidity) * sqrtP; // virtual WETH, raw units
  const dx = notionalUsd * 10 ** token0Decimals;
  const dy = (y * dx) / (x + dx); // WETH out, raw units
  const amountOutWeth = dy / 10 ** token1Decimals;
  const executionPrice = notionalUsd / amountOutWeth;
  return {
    notionalUsd,
    spotPriceUsdcPerWeth: spotPrice,
    executionPriceUsdcPerWeth: executionPrice,
    amountOutWeth,
    impactPct: ((executionPrice - spotPrice) / spotPrice) * 100,
  };
}

/** Assemble the snapshot object from already-fetched pieces. Pure, so
 *  Day 3 can build snapshots from recorded data without any network. */
export function assembleSnapshot(input: {
  pool: PoolSnapshot | null;
  stocks: StockNavQuote[];
  baseBlockNumber: bigint | null;
  warnings: string[];
  generatedAt?: string;
}): MarketSnapshot {
  const priceImpact: PriceImpactEstimate[] = [];
  if (input.pool) {
    for (const notional of IMPACT_NOTIONALS_USD) {
      const est = estimatePriceImpact(
        BigInt(input.pool.liquidity),
        input.pool.tick,
        notional,
      );
      if (est) priceImpact.push(est);
    }
  }
  return {
    version: 1,
    generatedAt: input.generatedAt ?? new Date().toISOString(),
    agentIdentity: agentIdentity(),
    chainIds: { base: 8453, baseSepolia: SEPOLIA_CHAIN_ID },
    pool: input.pool,
    priceImpact,
    stocks: input.stocks,
    baseBlockNumber:
      input.baseBlockNumber === null
        ? null
        : input.baseBlockNumber.toString(),
    warnings: input.warnings,
  };
}

// ---------------------------------------------------------------------------
// Live reads (read-only)
// ---------------------------------------------------------------------------

export interface PoolFetchResult {
  pool: PoolSnapshot | null;
  rpcUsed: string | null;
  /** Every tier tried, in order, with its outcome — the audit trail. */
  attempts: { fee: number; address: string | null; ok: boolean; error?: string }[];
  warnings: string[];
}

/** Read slot0 + liquidity + block for one pool. Throws on any RPC error —
 *  the caller (fetchBestPool) turns that into a recorded attempt. */
type SepoliaClient = PublicClient<HttpTransport, typeof baseSepolia>;
async function readPool(
  client: SepoliaClient,
  address: `0x${string}`,
  fee: number,
  rpc: string,
  fallbackUsed: boolean,
): Promise<PoolSnapshot> {
  const [slot0, liquidity, blockNumber] = await Promise.all([
    client.readContract({ address, abi: POOL_ABI, functionName: "slot0" }),
    client.readContract({ address, abi: POOL_ABI, functionName: "liquidity" }),
    client.getBlockNumber(),
  ]);
  return parsePoolRead(
    address,
    fee,
    slot0 as readonly [bigint, number, number, number, number, number, boolean],
    liquidity as bigint,
    blockNumber,
    rpc,
    fallbackUsed,
  );
}

function errText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 160);
}

/** Find the deepest readable WETH/USDC pool on Base Sepolia. Tries the fee
 *  tiers deepest-first on each RPC in order; for a tier, the factory
 *  `getPool` lookup is tried first and the recorded Day-1 address second.
 *  Never throws: on total failure it returns pool=null with the attempts
 *  and warnings explaining why. */
export async function fetchBestPool(
  rpcs: string[] = SEPOLIA_RPCS,
  timeoutMs = 15_000,
): Promise<PoolFetchResult> {
  const attempts: PoolFetchResult["attempts"] = [];
  const warnings: string[] = [];
  for (const rpc of rpcs) {
    const client = createPublicClient({
      chain: baseSepolia,
      transport: http(rpc, { timeout: timeoutMs }),
    });
    for (const fee of POOL_FEE_TIERS) {
      // 1) Factory lookup.
      let address: `0x${string}` | null = null;
      try {
        const found = (await client.readContract({
          address: V3_FACTORY,
          abi: FACTORY_ABI,
          functionName: "getPool",
          args: [WETH_SEPOLIA, USDC_SEPOLIA, fee],
        })) as `0x${string}`;
        if (found !== ZERO_ADDRESS) address = found;
      } catch (err) {
        warnings.push(`factory getPool fee=${fee} via ${rpc} failed: ${errText(err)}`);
      }
      // 2) Direct read of the factory address, else the recorded Day-1 one.
      const candidates: { addr: `0x${string}`; fallback: boolean }[] = [];
      if (address) candidates.push({ addr: address, fallback: false });
      const known = KNOWN_POOLS[fee];
      if (known && known !== address) candidates.push({ addr: known, fallback: true });
      for (const { addr, fallback } of candidates) {
        try {
          const pool = await readPool(client, addr, fee, rpc, fallback);
          attempts.push({ fee, address: addr, ok: true });
          if (fallback) {
            warnings.push(
              `pool fee=${fee} read via recorded Day-1 address ${addr} (factory lookup failed)`,
            );
          }
          return { pool, rpcUsed: rpc, attempts, warnings };
        } catch (err) {
          attempts.push({ fee, address: addr, ok: false, error: errText(err) });
        }
      }
      if (candidates.length === 0) {
        attempts.push({ fee, address: null, ok: false, error: "no pool address found" });
      }
    }
    warnings.push(`no readable WETH/USDC pool via ${rpc}, trying next RPC`);
  }
  warnings.push("all Base Sepolia pool reads failed; snapshot pool is null");
  return { pool: null, rpcUsed: null, attempts, warnings };
}

export interface StockNavsResult {
  stocks: StockNavQuote[];
  baseBlockNumber: bigint | null;
  warnings: string[];
}

/** Fetch the 10 stock NAV quotes. Reuses the live agent's feed code
 *  (fetchChainlinkNavs + buildQuotes from data.ts): Chainlink first, then
 *  the Coinbase REST API nav_price, else unavailable. A best-effort extra
 *  latestRoundData read per Chainlink-fed symbol adds the round timestamp
 *  (updatedAt) the snapshot records. Never throws. */
export async function fetchStockNavs(): Promise<StockNavsResult> {
  const warnings: string[] = [];
  let stocks: StockNavQuote[];
  let baseBlockNumber: bigint | null = null;
  try {
    const [chainlink, tokenList] = await Promise.all([
      fetchChainlinkNavs(),
      fetchTokenList(TOKEN_LIST_PATH),
    ]);
    const quotes = buildQuotes(tokenList.tokens, chainlink.prices);
    if (tokenList.source === "local-fallback") {
      warnings.push(
        "Coinbase API unreachable; stock API fallback prices come from the bundled token-list.json snapshot and may be stale",
      );
    }
    stocks = quotes.map((q) => {
      const entry = UNIVERSE.find((u) => u.symbol === q.symbol)!;
      return {
        symbol: q.symbol,
        priceUsd: q.price,
        source: q.source,
        updatedAt: q.updatedAt,
        feed: entry.feed,
      };
    });

    // Best-effort timestamps for Chainlink-fed symbols + the Base block.
    if (chainlink.rpcUsed) {
      const client = createPublicClient({
        chain: base,
        transport: http(chainlink.rpcUsed, { timeout: 10_000 }),
      });
      const fed = UNIVERSE.filter((u) => chainlink.prices[u.symbol] !== undefined);
      const settled = await Promise.allSettled([
        client.getBlockNumber(),
        ...fed.map((u) =>
          client.readContract({
            address: u.feed,
            abi: AGGREGATOR_ABI,
            functionName: "latestRoundData",
          }),
        ),
      ]);
      if (settled[0].status === "fulfilled") {
        baseBlockNumber = settled[0].value as bigint;
      }
      fed.forEach((u, i) => {
        const r = settled[i + 1];
        if (r.status === "fulfilled") {
          const updatedAt = (r.value as [bigint, bigint, bigint, bigint, bigint])[3];
          const s = stocks.find((x) => x.symbol === u.symbol);
          if (s && updatedAt > 0n) {
            s.updatedAt = new Date(Number(updatedAt) * 1000).toISOString();
          }
        }
      });
    }
    const unavailable = stocks.filter((s) => s.source === "unavailable").length;
    if (unavailable > 0) {
      warnings.push(`${unavailable}/10 stock quotes unavailable (Chainlink + API both failed)`);
    }
  } catch (err) {
    warnings.push(`stock NAV fetch failed: ${errText(err)}`);
    stocks = UNIVERSE.map((u) => ({
      symbol: u.symbol,
      priceUsd: null,
      source: "unavailable" as PriceSource,
      updatedAt: null,
      feed: u.feed,
    }));
  }
  return { stocks, baseBlockNumber, warnings };
}

// ---------------------------------------------------------------------------
// One snapshot: the whole market-data layer in a single call
// ---------------------------------------------------------------------------

/** Build one market snapshot. Never throws on a pool or feed failure —
 *  failures land in `warnings` and the affected section comes back null /
 *  unavailable, so the caller always gets a well-formed snapshot. */
export async function buildMarketSnapshot(): Promise<MarketSnapshot> {
  const [poolRes, navs] = await Promise.all([fetchBestPool(), fetchStockNavs()]);
  return assembleSnapshot({
    pool: poolRes.pool,
    stocks: navs.stocks,
    baseBlockNumber: navs.baseBlockNumber,
    warnings: [...poolRes.warnings, ...navs.warnings],
  });
}
