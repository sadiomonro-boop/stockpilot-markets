// Generate the throwaway Base Sepolia execution wallet for Execution
// Phase 2 of StockPilot Markets (ETHGlobal Agentic Markets).
//
//   npm run exec:keygen
//
// The key is saved OUTSIDE the repo at
// ~/workspace/ethglobal-agentic-markets/execution-wallet-key.json with
// mode 600, and is NEVER printed, NEVER committed, NEVER sent anywhere.
// Only the derived address is printed — that is what a faucet needs.
// Testnet only (Base Sepolia, chain 84532), for this swap only.
// The agent wallet (Binance Agentic Wallet) cannot operate on testnet,
// so this throwaway is the swap's sender; the README records that
// honestly. Never reuse this key anywhere else.
import { writeFileSync, chmodSync, existsSync, statSync } from "node:fs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

if (!process.env.HOME) {
  console.error("HOME is not set — refusing to guess where the key file goes.");
  process.exit(1);
}
const KEY_PATH = `${process.env.HOME}/workspace/ethglobal-agentic-markets/execution-wallet-key.json`;

if (existsSync(KEY_PATH)) {
  console.log("Key file already exists — refusing to overwrite.");
  console.log("Path:", KEY_PATH);
  process.exit(0);
}

const privateKey = generatePrivateKey();
const account = privateKeyToAccount(privateKey);

writeFileSync(
  KEY_PATH,
  JSON.stringify(
    {
      network: "Base Sepolia testnet",
      chainId: 84532,
      purpose:
        "StockPilot Markets first real testnet swap — throwaway execution wallet (project-only, this swap only)",
      created: new Date().toISOString(),
      address: account.address,
      // TESTNET ONLY. Never share, never commit, never send anywhere.
      privateKey,
    },
    null,
    2,
  ),
  { mode: 0o600 },
);
chmodSync(KEY_PATH, 0o600);

// Defence in depth: the key file must be owner-only. If the mode is
// anything else, say so loudly instead of silently leaving it readable.
const mode = statSync(KEY_PATH).mode & 0o777;
if (mode !== 0o600) {
  console.error(`Key file mode is ${mode.toString(8)}, expected 600 — check it before use.`);
  process.exit(1);
}

console.log("Throwaway Base Sepolia execution wallet generated (mode 600).");
console.log("Key file:", KEY_PATH);
console.log("Address (paste into a faucet):", account.address);
console.log("Private key: NOT printed (stored in the key file only).");
