// Execution Phase 2b — StockPilot Markets (ETHGlobal Agentic Markets).
//
// Executes the first real testnet swap on Base Sepolia (chain 84532)
// from the throwaway execution wallet, funded with 0.01 testnet ETH
// from the live StockPilot deployer wallet with the user's explicit
// one-time approval (3 Dec ~10:26 WIB, "Ambil dulu dari stock pilot").
//
//   npm run exec:check    # read-only: deployer + throwaway balances
//   npm run exec:fund     # deployer -> throwaway 0.01 testnet ETH
//   npm run exec:wrap     # throwaway wraps 0.002 ETH -> WETH
//   npm run exec:approve  # throwaway approves WETH -> Permit2 (0.002)
//   npm run exec:permit   # throwaway sets a Permit2 allowance for the
//                         # Universal Router (0.002 WETH, off-chain
//                         # permit signature path is NOT used: the
//                         # swap calldata built by swap-prep carries no
//                         # PERMIT2_PERMIT command, so the router pulls
//                         # via the Permit2 allowance instead — the
//                         # fallback the plan explicitly allows)
//   npm run exec:send     # throwaway sends the FRESH swap calldata
//                         # from agent/data/swap-preview.json
//   npm run exec:verify   # receipt + balance verification
//
// TESTNET ONLY. No mainnet, no real money, no token launch. The ONLY
// use of the live deployer key in this phase is the single 0.01 ETH
// funding transfer. The deployer key is read at runtime from the same
// file the daily cycle script reads
// (~/workspace/reactive-omni-buildathon/deploy/deployer.json) and is
// NEVER printed, logged, committed, or sent anywhere. The throwaway
// key is read from
// ~/workspace/ethglobal-agentic-markets/execution-wallet-key.json
// (mode 600, outside the repo). Only addresses and tx hashes are
// printed. Each step writes its result to
// agent/data/executed-swap.json before printing it.

import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  http,
  parseAbi,
  parseEther,
  formatEther,
} from "viem";
import { baseSepolia } from "viem/chains";
import { privateKeyToAccount } from "viem/accounts";
import { SEPOLIA_RPCS, WETH_SEPOLIA, USDC_SEPOLIA } from "./market-data.js";
import { AGENT_WALLET } from "./identity.js";
import {
  PERMIT2_ADDRESS,
  SWAP_AMOUNT_IN_RAW,
  assertV3SwapCalldataShape,
} from "./swap-prep.js";

const ROUTER_ADDRESS =
  "0x8702463e73f74d0b6765aBceb314Ef07aCb92650" as const;
const THROWAWAY_ADDRESS =
  "0x263f5AeFFd47081C84337761a63F22Eeb3C9acaB" as const;
/** Funding amount: 0.01 testnet ETH (user-approved, one-time). */
const FUND_AMOUNT = parseEther("0.01");
/** Minimum deployer balance that must REMAIN after funding + gas. */
const DEPLOYER_REMAIN_MIN = parseEther("0.02");
/** Permit2 allowance expiry for the router: 7 days from now. */
const PERMIT_EXPIRATION_DAYS = 7;

const ERC20_ABI = parseAbi([
  "function balanceOf(address owner) external view returns (uint256)",
  "function allowance(address owner, address spender) external view returns (uint256)",
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function deposit() external payable",
]);
const PERMIT2_ABI = parseAbi([
  "function approve(address token, address spender, uint160 amount, uint48 expiration) external",
  "function allowance(address owner, address token, address spender) external view returns (uint160 amount, uint48 expiration, uint48 nonce)",
]);
const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/src
const DATA_DIR = join(HERE, "..", "..", "data");
const STATE_PATH = join(DATA_DIR, "executed-swap.json");
const PREVIEW_PATH = join(DATA_DIR, "swap-preview.json");

if (!process.env.HOME) {
  console.error("HOME is not set — refusing to guess key paths.");
  process.exit(1);
}
const DEPLOYER_KEY_PATH = `${process.env.HOME}/workspace/reactive-omni-buildathon/deploy/deployer.json`;
const THROWAWAY_KEY_PATH = `${process.env.HOME}/workspace/ethglobal-agentic-markets/execution-wallet-key.json`;

function loadPrivateKey(path: string, field: string): `0x${string}` {
  const raw = JSON.parse(readFileSync(path, "utf8"));
  const key = field === "deployer" ? raw.data[0].private_key : raw.privateKey;
  if (typeof key !== "string" || !key.startsWith("0x")) {
    throw new Error(`no usable private key in ${path} (field ${field})`);
  }
  return key as `0x${string}`;
}

function loadState(): Record<string, unknown> {
  if (!existsSync(STATE_PATH)) return { chainId: 84532, chain: "Base Sepolia" };
  return JSON.parse(readFileSync(STATE_PATH, "utf8"));
}
function saveState(patch: Record<string, unknown>): Record<string, unknown> {
  const state = { ...loadState(), ...patch, updatedAt: new Date().toISOString() };
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), "utf8");
  return state;
}

const publicClient = createPublicClient({
  chain: baseSepolia,
  transport: http(SEPOLIA_RPCS[0], { timeout: 30_000 }),
});
const rpcUsed = SEPOLIA_RPCS[0];

function walletFor(key: `0x${string}`) {
  const account = privateKeyToAccount(key);
  return {
    account,
    client: createWalletClient({
      account,
      chain: baseSepolia,
      transport: http(SEPOLIA_RPCS[0], { timeout: 30_000 }),
    }),
  };
}

async function stepCheck(): Promise<void> {
  const deployer = privateKeyToAccount(loadPrivateKey(DEPLOYER_KEY_PATH, "deployer"));
  const throwaway = privateKeyToAccount(loadPrivateKey(THROWAWAY_KEY_PATH, "throwaway"));
  if (throwaway.address.toLowerCase() !== THROWAWAY_ADDRESS.toLowerCase()) {
    throw new Error(`throwaway key derives to ${throwaway.address}, expected ${THROWAWAY_ADDRESS}`);
  }
  const [deployerEth, throwawayEth] = await Promise.all([
    publicClient.getBalance({ address: deployer.address }),
    publicClient.getBalance({ address: throwaway.address }),
  ]);
  console.log(`Deployer: ${deployer.address}`);
  console.log(`  Base Sepolia ETH: ${formatEther(deployerEth)} (${deployerEth} wei)`);
  console.log(`Throwaway: ${throwaway.address}`);
  console.log(`  Base Sepolia ETH: ${formatEther(throwawayEth)} (${throwawayEth} wei)`);
  const need = FUND_AMOUNT + DEPLOYER_REMAIN_MIN;
  console.log(`Funding needs ${formatEther(FUND_AMOUNT)} + ${formatEther(DEPLOYER_REMAIN_MIN)} remaining = ${formatEther(need)} ETH; deployer covers it: ${deployerEth >= need}`);
  saveState({
    deployerAddress: deployer.address,
    throwawayAddress: throwaway.address,
    deployerEthBeforeWei: deployerEth.toString(),
    throwawayEthBeforeWei: throwawayEth.toString(),
    fundingGatePass: deployerEth >= need,
    rpcUsed,
  });
}

async function stepFund(): Promise<void> {
  const state = loadState();
  const deployerKey = loadPrivateKey(DEPLOYER_KEY_PATH, "deployer");
  const { account, client } = walletFor(deployerKey);
  const before = await publicClient.getBalance({ address: account.address });
  const need = FUND_AMOUNT + DEPLOYER_REMAIN_MIN;
  if (before < need) {
    throw new Error(
      `STOP: deployer balance ${formatEther(before)} ETH is below the required ${formatEther(need)} ETH (0.01 funding + 0.02 remaining). Nothing sent.`,
    );
  }
  if (state.fundingTxHash) {
    console.log(`Funding already recorded: ${state.fundingTxHash} — refusing to send twice.`);
    return;
  }
  console.log(`Sending 0.01 testnet ETH from deployer ${account.address} to throwaway ${THROWAWAY_ADDRESS} ...`);
  const hash = await client.sendTransaction({
    to: THROWAWAY_ADDRESS,
    value: FUND_AMOUNT,
  });
  console.log(`Funding tx sent: ${hash}`);
  console.log(`Basescan: https://sepolia.basescan.org/tx/${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Funding receipt: status=${receipt.status}, block=${receipt.blockNumber}`);
  if (receipt.status !== "success") throw new Error(`funding tx reverted: ${hash}`);
  const [afterDeployer, afterThrowaway] = await Promise.all([
    publicClient.getBalance({ address: account.address }),
    publicClient.getBalance({ address: THROWAWAY_ADDRESS }),
  ]);
  console.log(`Deployer ETH after: ${formatEther(afterDeployer)}`);
  console.log(`Throwaway ETH after: ${formatEther(afterThrowaway)} (expect 0.01)`);
  if (afterThrowaway < FUND_AMOUNT) throw new Error("throwaway balance below 0.01 ETH after funding");
  saveState({
    fundingTxHash: hash,
    fundingBasescan: `https://sepolia.basescan.org/tx/${hash}`,
    fundingBlock: receipt.blockNumber.toString(),
    deployerEthAfterFundingWei: afterDeployer.toString(),
    throwawayEthAfterFundingWei: afterThrowaway.toString(),
  });
}

async function stepWrap(): Promise<void> {
  const state = loadState();
  if (state.wrapTxHash) {
    console.log(`Wrap already recorded: ${state.wrapTxHash} — refusing to wrap twice.`);
    return;
  }
  const { account, client } = walletFor(loadPrivateKey(THROWAWAY_KEY_PATH, "throwaway"));
  console.log(`Wrapping 0.002 ETH -> WETH from throwaway ${account.address} ...`);
  const hash = await client.writeContract({
    address: WETH_SEPOLIA,
    abi: ERC20_ABI,
    functionName: "deposit",
    value: parseEther("0.002"),
  });
  console.log(`Wrap tx sent: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Wrap receipt: status=${receipt.status}, block=${receipt.blockNumber}`);
  if (receipt.status !== "success") throw new Error(`wrap tx reverted: ${hash}`);
  const weth = (await publicClient.readContract({
    address: WETH_SEPOLIA,
    abi: ERC20_ABI,
    functionName: "balanceOf",
    args: [account.address],
  })) as bigint;
  console.log(`Throwaway WETH balance: ${weth} raw (expect >= 2000000000000000)`);
  if (weth < SWAP_AMOUNT_IN_RAW) throw new Error("WETH balance below 0.002 after wrap");
  saveState({
    wrapTxHash: hash,
    wrapBasescan: `https://sepolia.basescan.org/tx/${hash}`,
    wrapBlock: receipt.blockNumber.toString(),
    throwawayWethAfterWrapRaw: weth.toString(),
  });
}

async function stepApprove(): Promise<void> {
  const state = loadState();
  if (state.approveTxHash) {
    console.log(`Approve already recorded: ${state.approveTxHash} — refusing to approve twice.`);
    return;
  }
  const { account, client } = walletFor(loadPrivateKey(THROWAWAY_KEY_PATH, "throwaway"));
  console.log(`Approving WETH -> Permit2 (${PERMIT2_ADDRESS}) 0.002 from ${account.address} ...`);
  const hash = await client.writeContract({
    address: WETH_SEPOLIA,
    abi: ERC20_ABI,
    functionName: "approve",
    args: [PERMIT2_ADDRESS, SWAP_AMOUNT_IN_RAW],
  });
  console.log(`Approve tx sent: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Approve receipt: status=${receipt.status}, block=${receipt.blockNumber}`);
  if (receipt.status !== "success") throw new Error(`approve tx reverted: ${hash}`);
  const allowance = (await publicClient.readContract({
    address: WETH_SEPOLIA,
    abi: ERC20_ABI,
    functionName: "allowance",
    args: [account.address, PERMIT2_ADDRESS],
  })) as bigint;
  console.log(`WETH allowance to Permit2: ${allowance} raw (expect >= 2000000000000000)`);
  if (allowance < SWAP_AMOUNT_IN_RAW) throw new Error("Permit2 allowance below 0.002 after approve");
  saveState({
    approveTxHash: hash,
    approveBasescan: `https://sepolia.basescan.org/tx/${hash}`,
    approveBlock: receipt.blockNumber.toString(),
    wethAllowanceToPermit2Raw: allowance.toString(),
  });
}

async function stepPermit(): Promise<void> {
  const state = loadState();
  if (state.permitPath) {
    console.log(`Permit already recorded (${state.permitPath}) — refusing to set it twice.`);
    return;
  }
  const { account, client } = walletFor(loadPrivateKey(THROWAWAY_KEY_PATH, "throwaway"));
  // Permit2 allowance path (the plan's documented fallback): the swap
  // calldata built by swap-prep carries no PERMIT2_PERMIT command, so
  // an off-chain permit signature would never be consumed. Setting the
  // allowance on Permit2 itself lets the router pull via transferFrom.
  const expiration = Math.floor(Date.now() / 1000) + PERMIT_EXPIRATION_DAYS * 24 * 3600;
  console.log(`Setting Permit2 allowance: router ${ROUTER_ADDRESS} may spend 0.002 WETH until ${expiration} ...`);
  const hash = await client.writeContract({
    address: PERMIT2_ADDRESS,
    abi: PERMIT2_ABI,
    functionName: "approve",
    args: [WETH_SEPOLIA, ROUTER_ADDRESS, SWAP_AMOUNT_IN_RAW, expiration],
  });
  console.log(`Permit2 approve tx sent: ${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Permit2 approve receipt: status=${receipt.status}, block=${receipt.blockNumber}`);
  if (receipt.status !== "success") throw new Error(`Permit2 approve tx reverted: ${hash}`);
  const [amount, exp] = (await publicClient.readContract({
    address: PERMIT2_ADDRESS,
    abi: PERMIT2_ABI,
    functionName: "allowance",
    args: [account.address, WETH_SEPOLIA, ROUTER_ADDRESS],
  })) as [bigint, number, number];
  console.log(`Permit2 allowance for router: ${amount} raw, expiration ${exp} (expect >= 2000000000000000)`);
  if (amount < SWAP_AMOUNT_IN_RAW) throw new Error("Permit2 router allowance below 0.002 after approve");
  saveState({
    permitPath: "permit2-allowance (Permit2.approve for the Universal Router; no EIP-712 permit signature — the swap calldata carries no PERMIT2_PERMIT command)",
    permitTxHash: hash,
    permitBasescan: `https://sepolia.basescan.org/tx/${hash}`,
    permitBlock: receipt.blockNumber.toString(),
    permit2RouterAllowanceRaw: amount.toString(),
    permit2RouterExpiration: exp,
  });
}

async function stepSend(): Promise<void> {
  const state = loadState();
  if (state.swapTxHash) {
    console.log(`Swap already recorded: ${state.swapTxHash} — refusing to send twice.`);
    return;
  }
  if (!existsSync(PREVIEW_PATH)) throw new Error("swap-preview.json missing — run npm run swap:prep first");
  const preview = JSON.parse(readFileSync(PREVIEW_PATH, "utf8"));
  // Freshness + identity checks against the plan before sending.
  const ageSec = Math.floor(Date.now() / 1000) - Math.floor(new Date(preview.generatedAt).getTime() / 1000);
  console.log(`Preview generatedAt ${preview.generatedAt} (${ageSec}s ago)`);
  if (ageSec > 15 * 60) throw new Error("preview is older than 15 minutes — re-run npm run swap:prep for a fresh deadline");
  if (preview.unsignedTx.deadline < Math.floor(Date.now() / 1000)) {
    throw new Error("preview deadline already passed — re-run npm run swap:prep");
  }
  if (preview.pool.address.toLowerCase() !== "0x46880b404cd35c165eddeff7421019f8dd25f4ad") {
    throw new Error(`pool mismatch: ${preview.pool.address}`);
  }
  if (preview.router.address.toLowerCase() !== ROUTER_ADDRESS.toLowerCase()) {
    throw new Error(`router mismatch: ${preview.router.address}`);
  }
  if (preview.amountIn.raw !== SWAP_AMOUNT_IN_RAW.toString()) {
    throw new Error(`amountIn mismatch: ${preview.amountIn.raw}`);
  }
  if (preview.unsignedTx.to.toLowerCase() !== ROUTER_ADDRESS.toLowerCase()) {
    throw new Error(`unsignedTx.to mismatch: ${preview.unsignedTx.to}`);
  }
  if (preview.unsignedTx.value !== "0x00" && preview.unsignedTx.value !== "0") {
    throw new Error(`unsignedTx.value mismatch: ${preview.unsignedTx.value} (expected 0x00)`);
  }
  console.log(
    `Fresh preview OK: pool ${preview.pool.address} tick ${preview.pool.tick} ` +
      `price ${preview.pool.priceUsdcPerWeth} block ${preview.pool.blockNumber}; ` +
      `0.002 WETH -> ${preview.quote.expectedOutUsdc} USDC (min ${preview.quote.amountOutMinimumUsdc}); ` +
      `deadline ${preview.unsignedTx.deadline}`,
  );
  // Never send a calldata whose V3 input does not decode as the
  // deployed V2_1_2 router's 6-field shape — a 5-field encoding
  // (SDK default urVersion V2_0) reverts on-chain with no reason
  // data (Phase 2c, 3 Dec). Throws before any gas is spent.
  assertV3SwapCalldataShape(preview.unsignedTx.data, {
    recipient: AGENT_WALLET,
    amountInRaw: SWAP_AMOUNT_IN_RAW,
    amountOutMinimumRaw: BigInt(preview.quote.amountOutMinimumRaw),
  });
  console.log("Calldata shape OK: V3_SWAP_EXACT_IN, 6 fields (incl. minHopPriceX36), values match the preview");
  const { account, client } = walletFor(loadPrivateKey(THROWAWAY_KEY_PATH, "throwaway"));
  const calldata = preview.unsignedTx.data as `0x${string}`;
  const gas = await publicClient.estimateGas({
    account: account.address,
    to: ROUTER_ADDRESS,
    data: calldata,
    value: 0n,
  });
  console.log(`Swap gas estimate (throwaway as sender, funded + approved): ${gas} units`);
  console.log(`Sending swap from throwaway ${account.address} to router ${ROUTER_ADDRESS} (value 0) ...`);
  const hash = await client.sendTransaction({
    to: ROUTER_ADDRESS,
    data: calldata,
    value: 0n,
    gas,
  });
  console.log(`Swap tx sent: ${hash}`);
  console.log(`Basescan: https://sepolia.basescan.org/tx/${hash}`);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`Swap receipt: status=${receipt.status}, block=${receipt.blockNumber}`);
  if (receipt.status !== "success") throw new Error(`swap tx reverted: ${hash}`);
  saveState({
    swapTxHash: hash,
    swapBasescan: `https://sepolia.basescan.org/tx/${hash}`,
    swapBlock: receipt.blockNumber.toString(),
    swapGasUsed: receipt.gasUsed.toString(),
    previewGeneratedAt: preview.generatedAt,
    previewExpectedOutUsdc: preview.quote.expectedOutUsdc,
    previewMinimumOutUsdc: preview.quote.amountOutMinimumUsdc,
    previewDeadline: preview.unsignedTx.deadline,
    swapGasEstimate: gas.toString(),
  });
}

async function stepVerify(): Promise<void> {
  const state = loadState();
  if (!state.swapTxHash) throw new Error("no swap tx recorded — run exec:send first");
  const hash = state.swapTxHash as `0x${string}`;
  const receipt = await publicClient.getTransactionReceipt({ hash });
  // USDC has 6 decimals; the recorded minimum is a decimal string.
  const minOut = BigInt(Math.round(Number(state.previewMinimumOutUsdc) * 1e6));
  // Parse Transfer logs: WETH out of the throwaway, USDC into the agent wallet.
  let wethSpent = 0n;
  let usdcReceived = 0n;
  for (const log of receipt.logs) {
    if (log.address.toLowerCase() === WETH_SEPOLIA.toLowerCase() && log.topics.length === 3) {
      const fromAddr = `0x${(log.topics[1] ?? "").slice(26)}`.toLowerCase();
      if (fromAddr === THROWAWAY_ADDRESS.toLowerCase()) {
        wethSpent += BigInt(log.data);
      }
    }
    if (log.address.toLowerCase() === USDC_SEPOLIA.toLowerCase() && log.topics.length === 3) {
      const toAddr = `0x${(log.topics[2] ?? "").slice(26)}`.toLowerCase();
      if (toAddr === AGENT_WALLET.toLowerCase()) {
        usdcReceived += BigInt(log.data);
      }
    }
  }
  const [throwawayWeth, throwawayEth, agentUsdc] = await Promise.all([
    publicClient.readContract({ address: WETH_SEPOLIA, abi: ERC20_ABI, functionName: "balanceOf", args: [THROWAWAY_ADDRESS] }),
    publicClient.getBalance({ address: THROWAWAY_ADDRESS }),
    publicClient.readContract({ address: USDC_SEPOLIA, abi: ERC20_ABI, functionName: "balanceOf", args: [AGENT_WALLET] }),
  ]);
  console.log(`Swap ${hash}: status=${receipt.status}, block=${receipt.blockNumber}`);
  console.log(`WETH spent (Transfer logs from throwaway): ${wethSpent} raw (expect 2000000000000000)`);
  console.log(`USDC received by agent wallet (Transfer logs): ${usdcReceived} raw = ${Number(usdcReceived) / 1e6} USDC (min ${state.previewMinimumOutUsdc})`);
  console.log(`Balances after: throwaway WETH ${throwawayWeth} raw, throwaway ETH ${formatEther(throwawayEth as bigint)}, agent USDC ${(agentUsdc as bigint).toString()} raw`);
  const ok =
    receipt.status === "success" &&
    wethSpent === SWAP_AMOUNT_IN_RAW &&
    usdcReceived >= minOut;
  console.log(`VERIFICATION: ${ok ? "PASS" : "FAIL"} (status success, WETH spent 0.002, USDC >= minimum-out)`);
  saveState({
    swapReceiptStatus: receipt.status,
    wethSpentRaw: wethSpent.toString(),
    usdcReceivedRaw: usdcReceived.toString(),
    usdcReceivedUsdc: (Number(usdcReceived) / 1e6).toString(),
    throwawayWethAfterRaw: (throwawayWeth as bigint).toString(),
    throwawayEthAfterWei: (throwawayEth as bigint).toString(),
    agentUsdcAfterRaw: (agentUsdc as bigint).toString(),
    verificationPass: ok,
  });
  if (!ok) throw new Error("swap verification FAILED — see values above");
}

async function main(): Promise<void> {
  const step = process.argv[2];
  console.log(`\n=== exec-swap: ${step} — ${new Date().toISOString()} ===\n`);
  switch (step) {
    case "check": await stepCheck(); break;
    case "fund": await stepFund(); break;
    case "wrap": await stepWrap(); break;
    case "approve": await stepApprove(); break;
    case "permit": await stepPermit(); break;
    case "send": await stepSend(); break;
    case "verify": await stepVerify(); break;
    default:
      console.error("usage: node dist/src/exec-swap.js <check|fund|wrap|approve|permit|send|verify>");
      process.exit(1);
  }
  console.log(`\n=== exec-swap: ${step} DONE ===`);
}

const isMain =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error("EXEC-SWAP FATAL:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
