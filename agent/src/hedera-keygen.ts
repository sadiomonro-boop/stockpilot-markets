// Generate the throwaway Hedera TESTNET keypair for the HCS mirror (Day 6).
// Run once: node --input-type=module ... (or via the mirror module).
// The key is saved OUTSIDE the repo at
// ~/workspace/ethglobal-agentic-markets/hedera-testnet-key.json with mode
// 600, and is NEVER printed, NEVER exported, NEVER reused elsewhere.
// Only the derived EVM address / account ID / public key are printed —
// those are what the faucet form needs.
import { writeFileSync, chmodSync, existsSync } from "node:fs";
import { PrivateKey, AccountId } from "@hashgraph/sdk";

const KEY_PATH = `${process.env.HOME}/workspace/ethglobal-agentic-markets/hedera-testnet-key.json`;

if (existsSync(KEY_PATH)) {
  console.log("Key file already exists — refusing to overwrite.");
  console.log("Path:", KEY_PATH);
  process.exit(0);
}

const key = PrivateKey.generateECDSA();
const publicKey = key.publicKey;
const evmAddress = publicKey.toEvmAddress();
const accountId = AccountId.fromEvmAddress(0, 0, evmAddress);

writeFileSync(
  KEY_PATH,
  JSON.stringify(
    {
      network: "testnet",
      purpose: "StockPilot Markets HCS mirror operator (throwaway, project-only)",
      created: new Date().toISOString(),
      accountId: accountId.toString(),
      evmAddress,
      publicKey: publicKey.toString(),
      // DER-encoded private key (starts 302e...). TESTNET ONLY. Never share.
      privateKeyDer: key.toStringDer(),
    },
    null,
    2,
  ),
  { mode: 0o600 },
);
chmodSync(KEY_PATH, 0o600);

console.log("Throwaway Hedera testnet keypair generated (mode 600).");
console.log("Key file:", KEY_PATH);
console.log("EVM address (paste into the faucet):", evmAddress);
console.log("Hedera account ID (auto-created by the faucet):", accountId.toString());
console.log("Public key:", publicKey.toString());
console.log("Private key: NOT printed (stored in the key file only).");
