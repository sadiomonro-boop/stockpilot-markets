// Snapshot runner (Day 2): build one market snapshot and print it as JSON.
// READ-ONLY: no keys, no wallet, no transactions.
// Run: npm run snapshot
import { createRequire } from "node:module";
import { buildMarketSnapshot, USDC_SEPOLIA, WETH_SEPOLIA } from "./market-data.js";

// NOTE: @uniswap/* ESM builds fail under plain Node ESM (extensionless
// imports) — load their CJS builds via createRequire (same quirk as
// smoke-day1.ts). The SDK price here is only a cross-check of the pure
// bigint price in market-data.ts, not part of the snapshot itself.
const require = createRequire(import.meta.url);
const { Token } = require("@uniswap/sdk-core") as typeof import("@uniswap/sdk-core");
const { Pool } = require("@uniswap/v3-sdk") as typeof import("@uniswap/v3-sdk");

async function main(): Promise<void> {
  const snapshot = await buildMarketSnapshot();
  console.log(JSON.stringify(snapshot, null, 2));

  // Cross-check: the v3 SDK's Pool price from the same live slot0 read.
  // Only for the four standard fee tiers the SDK's FeeAmount covers.
  if (snapshot.pool) {
    const fee = snapshot.pool.fee;
    if (fee !== 100 && fee !== 500 && fee !== 3000 && fee !== 10000) {
      console.log(`\nCROSS-CHECK skipped: non-standard fee tier ${fee}`);
    } else {
      try {
        const usdc = new Token(84532, USDC_SEPOLIA, 6, "USDC", "USD Coin");
        const weth = new Token(84532, WETH_SEPOLIA, 18, "WETH", "Wrapped Ether");
        const sdkPool = new Pool(
          usdc,
          weth,
          fee,
          snapshot.pool.sqrtPriceX96,
          snapshot.pool.liquidity,
          snapshot.pool.tick,
        );
        const sdkPrice = Number(sdkPool.token1Price.toSignificant(6));
        const purePrice = snapshot.pool.priceUsdcPerWeth;
        const diffPct = ((sdkPrice - purePrice) / purePrice) * 100;
        console.log(
          `\nCROSS-CHECK pool price: pure=${purePrice.toFixed(2)} USDC/WETH ` +
            `sdk=${sdkPrice.toFixed(2)} USDC/WETH diff=${diffPct.toFixed(3)}%`,
        );
      } catch (err) {
        console.log(
          "\nCROSS-CHECK skipped (SDK Pool build failed):",
          err instanceof Error ? err.message.slice(0, 160) : String(err),
        );
      }
    }
  }
}

main().catch((err) => {
  console.error("SNAPSHOT FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
