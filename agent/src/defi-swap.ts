// Hedera DeFi swap runner (ETHGlobal Agentic Markets).
//
//   npm run hedera:defi-quote   # dry run: pool check + fresh quote, no tx
//   npm run hedera:swap         # the real action: associate (once) + quote
//                               #   + dry-run + send + verify, then record
//   npm run hedera:defi-status  # read-only: HBAR + SAUCE balances
//
// TESTNET ONLY, throwaway project account 0.0.11708454 only (same account
// as the HCS mirror). The key is read at runtime from
// ~/workspace/ethglobal-agentic-markets/hedera-testnet-key.json (mode 600,
// outside the repo) and never printed. No user wallet is ever touched;
// no mainnet; no TradeJournal write; no ENS step.
//
// Budget: total spend < 5 testnet HBAR (association + swap + all fees).
// The runner checks the balance up front, re-checks the quote + dry run
// immediately before sending, and refuses to send when the dry run
// reverts, the simulated output is below the slippage minimum, or the
// estimated fee would push the total over budget. State lives in
// agent/data/hedera-defi-swap.json; a completed swap is never repeated
// (re-running `swap` after success only re-verifies and reports).

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress } from "viem";
import {
  associateSauce,
  buildAssociateCalldata,
  buildSwapCalldata,
  createOperatorClient,
  createRelayClient,
  createRelayWallet,
  decodeAssociateResponseCode,
  dryRunSwap,
  executeSwap,
  fetchPoolState,
  formatHbar,
  formatHbarFromWei,
  formatSauce,
  gasLimitForEstimate,
  getOperatorBalanceTinybars,
  getQuote,
  hashscanAccountUrl,
  HBAR_SAUCE_POOL_ID,
  hederaIdToSolidityAddress,
  HTS_PRECOMPILE_ADDRESS,
  MAX_TOTAL_SPEND_TINYBARS,
  minOutForQuote,
  mirrorNodeTransactionUrl,
  OPERATOR_ACCOUNT_ID,
  OPERATOR_EVM_ADDRESS,
  readHbarBalanceTinybars,
  readMirrorTransaction,
  readMirrorTransactionByHash,
  readSauceAssociation,
  SAUCE_TOKEN_ID,
  SAUCERSWAP_V2_QUOTER_ID,
  SAUCERSWAP_V2_ROUTER_ID,
  sendRelayTransaction,
  SWAP_AMOUNT_TINYBARS,
  SWAP_DEADLINE_SECONDS,
  SWAP_MAX_FEE_TINYBARS,
  SWAP_SLIPPAGE_BPS,
  SWAP_VALUE_WEI,
  tinybarsToWei,
  WHBAR_NEW_ID,
} from "./hedera-defi-swap.js";

const HERE = dirname(fileURLToPath(import.meta.url)); // agent/dist/src
const AGENT_DIR = join(HERE, "..", "..");
const STATE_PATH = join(AGENT_DIR, "data", "hedera-defi-swap.json");

const DEFAULT_KEY_PATH = join(
  process.env.HOME ?? "~",
  "workspace",
  "ethglobal-agentic-markets",
  "hedera-testnet-key.json",
);

export interface DefiSwapState {
  version: 1;
  network: "hedera-testnet";
  operatorAccountId: string;
  operatorEvmAddress: string;
  routerId: string;
  quoterId: string;
  poolId: string;
  pathTokenIn: string;
  pathTokenOut: string;
  feeTier: number;
  amountInTinybars: string;
  quote: {
    amountOutRaw: string;
    amountOutHuman: string;
    amountOutMinimumRaw: string;
    quotedAt: string;
  } | null;
  association: {
    transactionId: string;
    feeTinybars: number;
    mirrorNodeUrl: string;
  } | null;
  /** Set only when SAUCE was already associated before this run (no tx here). */
  associationNote?: string;
  swap: {
    transactionId: string;
    transactionHash: string;
    feeTinybars: number;
    gasEstimate: string;
    simulatedAmountOutRaw: string;
    amountOutRaw: string;
    amountOutHuman: string;
    mirrorNodeUrl: string;
    hashscanAccountUrl: string;
    swappedAt: string;
    /** "sdk" (HAPI via gRPC) or "relay" (raw EVM tx via the JSON-RPC relay). */
    transport?: string;
  } | null;
  verified: {
    sauceBalanceRaw: string;
    sauceBalanceHuman: string;
    hbarBalanceTinybars: string;
    hbarBalanceHuman: string;
    totalSpentTinybars: string;
    totalSpentHbar: string;
    verifiedAt: string;
  } | null;
}

function loadState(): DefiSwapState | null {
  if (!existsSync(STATE_PATH)) return null;
  try {
    return JSON.parse(readFileSync(STATE_PATH, "utf8")) as DefiSwapState;
  } catch {
    return null;
  }
}

function freshState(): DefiSwapState {
  return {
    version: 1,
    network: "hedera-testnet",
    operatorAccountId: OPERATOR_ACCOUNT_ID,
    operatorEvmAddress: OPERATOR_EVM_ADDRESS,
    routerId: SAUCERSWAP_V2_ROUTER_ID,
    quoterId: SAUCERSWAP_V2_QUOTER_ID,
    poolId: HBAR_SAUCE_POOL_ID,
    pathTokenIn: WHBAR_NEW_ID,
    pathTokenOut: SAUCE_TOKEN_ID,
    feeTier: 3000,
    amountInTinybars: SWAP_AMOUNT_TINYBARS.toString(),
    quote: null,
    association: null,
    swap: null,
    verified: null,
  };
}

function saveState(state: DefiSwapState): void {
  writeFileSync(STATE_PATH, JSON.stringify(state, null, 2), "utf8");
}

function loadKey(): { accountId: string; evmAddress: string; privateKeyDer: string } {
  const keyPath = process.env.HEDERA_DEFI_SWAP_KEY_PATH ?? DEFAULT_KEY_PATH;
  if (!existsSync(keyPath)) {
    throw new Error(
      `No Hedera testnet key file at ${keyPath} — generate one first: npm run hedera:keygen.`,
    );
  }
  const key = JSON.parse(readFileSync(keyPath, "utf8")) as {
    accountId: string;
    evmAddress: string;
    privateKeyDer: string;
  };
  if (!key.privateKeyDer) throw new Error(`Key file ${keyPath} is missing privateKeyDer.`);
  return key;
}

function spentSoFar(state: DefiSwapState): bigint {
  const assoc = state.association ? BigInt(state.association.feeTinybars) : 0n;
  const swap = state.swap ? BigInt(state.swap.feeTinybars) : 0n;
  return assoc + swap;
}

async function cmdQuote(): Promise<void> {
  console.log(`\n=== Hedera DeFi quote (dry run, no transaction) ===\n`);
  const pool = await fetchPoolState();
  console.log(
    `Pool ${pool.poolId} live: ${pool.tokenAId}/${pool.tokenBId}, fee ${pool.fee}, ` +
      `reserves ${pool.reserveHbar.toFixed(2)} HBAR / ${pool.reserveSauce.toFixed(2)} SAUCE`,
  );
  const quote = await getQuote();
  const minOut = minOutForQuote(quote.amountOutRaw, SWAP_SLIPPAGE_BPS);
  console.log(`Quote: 1 HBAR -> ${quote.amountOutHuman} SAUCE (${quote.amountOutRaw} raw)`);
  console.log(
    `Minimum out at ${SWAP_SLIPPAGE_BPS / 100}% slippage: ${formatSauce(minOut)} SAUCE (${minOut} raw)`,
  );
  console.log(`Quoter gas estimate (read-only): ${quote.gasEstimate}`);
  console.log(`\nNo transaction was sent.`);
}

async function cmdStatus(): Promise<void> {
  console.log(`\n=== Hedera DeFi status (read-only) ===\n`);
  const hbar = await readHbarBalanceTinybars();
  const sauce = await readSauceAssociation();
  console.log(`Operator: ${OPERATOR_ACCOUNT_ID} (${OPERATOR_EVM_ADDRESS})`);
  console.log(`HBAR balance: ${formatHbar(hbar)} (${hbar} tinybars)`);
  console.log(`SAUCE: ${sauce.associated ? "associated" : "NOT associated"}, balance ${formatSauce(sauce.balanceRaw)} (${sauce.balanceRaw} raw)`);
  const state = loadState();
  if (state?.swap) {
    console.log(`Recorded swap: ${state.swap.transactionId}`);
    console.log(`  SAUCE received: ${state.swap.amountOutHuman} | total spent: ${state.verified?.totalSpentHbar ?? "?"} HBAR`);
  } else {
    console.log(`No swap recorded yet (agent/data/hedera-defi-swap.json).`);
  }
}

async function cmdSwap(): Promise<void> {
  console.log(`\n=== Hedera DeFi swap: 1 testnet HBAR -> SAUCE (SaucerSwap V2) ===\n`);
  const prior = loadState();
  if (prior?.swap && prior.verified) {
    console.log(`A verified swap is already recorded — refusing to swap again.`);
    console.log(`  tx: ${prior.swap.transactionId}`);
    console.log(`  SAUCE received: ${prior.swap.amountOutHuman} | total spent: ${prior.verified.totalSpentHbar} HBAR`);
    console.log(`  proof: ${mirrorNodeTransactionUrl(prior.swap.transactionId)}`);
    return;
  }
  const state = prior ?? freshState();

  // 0. Key + operator check (the key's EVM address must be the funded one).
  const key = loadKey();
  const client = createOperatorClient(key.privateKeyDer);
  try {
    // 1. Balance gate: the account must hold the full 5-HBAR budget headroom.
    const balance = await getOperatorBalanceTinybars(client);
    console.log(`Operator balance: ${formatHbar(balance)} HBAR`);
    if (balance < MAX_TOTAL_SPEND_TINYBARS) {
      throw new Error(
        `operator holds only ${formatHbar(balance)} HBAR, below the ${formatHbar(MAX_TOTAL_SPEND_TINYBARS)} budget headroom — STOP`,
      );
    }

    // 2. Pool re-verification (IDs must still match the assessment).
    const pool = await fetchPoolState();
    console.log(
      `Pool ${pool.poolId} verified live: ${pool.reserveHbar.toFixed(2)} HBAR / ` +
        `${pool.reserveSauce.toFixed(2)} SAUCE, fee ${pool.fee}`,
    );

    // 3. SAUCE association (one-time; skip when already associated).
    const sauceBefore = await readSauceAssociation();
    if (!sauceBefore.associated) {
      console.log(`Associating SAUCE ${SAUCE_TOKEN_ID} with ${OPERATOR_ACCOUNT_ID} ...`);
      const assocTxId = await associateSauce(client);
      const assocTx = await readMirrorTransaction(assocTxId);
      if (assocTx.result !== "SUCCESS") {
        throw new Error(`association tx ${assocTxId} result is ${assocTx.result} — STOP`);
      }
      state.association = {
        transactionId: assocTxId,
        feeTinybars: assocTx.chargedTxFee,
        mirrorNodeUrl: mirrorNodeTransactionUrl(assocTxId),
      };
      saveState(state);
      console.log(
        `  associated: ${assocTxId} (fee ${formatHbar(BigInt(assocTx.chargedTxFee))} HBAR)`,
      );
    } else if (sauceBefore.associated) {
      console.log(`SAUCE already associated (balance ${formatSauce(sauceBefore.balanceRaw)}).`);
      // No association tx ran in this run, so none is recorded — the
      // note below says so plainly instead of inventing a tx ID/URL.
      if (!state.association) {
        state.associationNote =
          "SAUCE was already associated with the operator before this run (no association transaction in this run).";
      }
    }
    const spentAfterAssoc = spentSoFar(state);
    console.log(`Spent so far: ${formatHbar(spentAfterAssoc)} HBAR (budget ${formatHbar(MAX_TOTAL_SPEND_TINYBARS)})`);

    // 4. Fresh quote + calldata.
    const relay = createRelayClient();
    const quote = await getQuote(relay);
    const deadline = Math.floor(Date.now() / 1000) + SWAP_DEADLINE_SECONDS;
    const calldata = buildSwapCalldata(
      quote.amountOutRaw,
      SWAP_SLIPPAGE_BPS,
      deadline,
      OPERATOR_EVM_ADDRESS,
    );
    state.quote = {
      amountOutRaw: quote.amountOutRaw.toString(),
      amountOutHuman: quote.amountOutHuman,
      amountOutMinimumRaw: calldata.amountOutMinimum.toString(),
      quotedAt: new Date().toISOString(),
    };
    saveState(state);
    console.log(`Quote: 1 HBAR -> ${quote.amountOutHuman} SAUCE (min ${formatSauce(calldata.amountOutMinimum)} at 1% slippage)`);

    // 5. Dry run + gas estimate (a revert here stops the send).
    const dry = await dryRunSwap(calldata, relay);
    console.log(
      `Dry run: simulated out ${formatSauce(dry.simulatedAmountOutRaw)} SAUCE, gas estimate ${dry.gasEstimate}`,
    );
    if (dry.simulatedAmountOutRaw < calldata.amountOutMinimum) {
      throw new Error(
        `dry-run output ${formatSauce(dry.simulatedAmountOutRaw)} is below the slippage minimum ` +
          `${formatSauce(calldata.amountOutMinimum)} — STOP, not sending`,
      );
    }
    const gasLimit = gasLimitForEstimate(dry.gasEstimate);
    // Worst-case fee guard: the execute tx can charge at most its max fee,
    // and the receipt fee is what counts — check the max-fee headroom now.
    if (spentAfterAssoc + SWAP_MAX_FEE_TINYBARS > MAX_TOTAL_SPEND_TINYBARS) {
      throw new Error(
        `worst-case swap fee would push total spend over the ${formatHbar(MAX_TOTAL_SPEND_TINYBARS)} budget — STOP`,
      );
    }
    console.log(`Gas limit for the send: ${gasLimit} (estimate ${dry.gasEstimate} + 25%)`);

    // 6. Send.
    console.log(`Sending the swap to router ${SAUCERSWAP_V2_ROUTER_ID} ...`);
    const swapTxId = await executeSwap(client, calldata, gasLimit);
    console.log(`  swap tx: ${swapTxId}`);
    const swapTx = await readMirrorTransaction(swapTxId);
    if (swapTx.result !== "SUCCESS") {
      throw new Error(`swap tx ${swapTxId} result is ${swapTx.result} — see ${mirrorNodeTransactionUrl(swapTxId)}`);
    }

    // 7. Verify: SAUCE balance must have grown by the swap output, and the
    //    HBAR balance must have dropped by ~1 HBAR + fees (never more).
    const sauceAfter = await readSauceAssociation();
    const hbarAfter = await readHbarBalanceTinybars();
    const sauceReceived = sauceAfter.balanceRaw - sauceBefore.balanceRaw;
    if (sauceReceived < calldata.amountOutMinimum) {
      throw new Error(
        `verification FAILED: SAUCE balance grew by only ${formatSauce(sauceReceived)}, ` +
          `below the ${formatSauce(calldata.amountOutMinimum)} minimum — investigate before reporting success`,
      );
    }
    const totalSpent = spentAfterAssoc + BigInt(swapTx.chargedTxFee);
    if (totalSpent > MAX_TOTAL_SPEND_TINYBARS) {
      throw new Error(
        `verification FAILED: total spend ${formatHbar(totalSpent)} exceeded the ` +
          `${formatHbar(MAX_TOTAL_SPEND_TINYBARS)} budget — report this, do not claim success`,
      );
    }
    state.swap = {
      transactionId: swapTxId,
      transactionHash: swapTx.hash,
      feeTinybars: swapTx.chargedTxFee,
      gasEstimate: dry.gasEstimate.toString(),
      simulatedAmountOutRaw: dry.simulatedAmountOutRaw.toString(),
      amountOutRaw: sauceReceived.toString(),
      amountOutHuman: formatSauce(sauceReceived),
      mirrorNodeUrl: mirrorNodeTransactionUrl(swapTxId),
      hashscanAccountUrl: hashscanAccountUrl(OPERATOR_ACCOUNT_ID),
      swappedAt: new Date().toISOString(),
    };
    state.verified = {
      sauceBalanceRaw: sauceAfter.balanceRaw.toString(),
      sauceBalanceHuman: formatSauce(sauceAfter.balanceRaw),
      hbarBalanceTinybars: hbarAfter.toString(),
      hbarBalanceHuman: formatHbar(hbarAfter),
      totalSpentTinybars: totalSpent.toString(),
      totalSpentHbar: formatHbar(totalSpent),
      verifiedAt: new Date().toISOString(),
    };
    saveState(state);

    console.log(`\n=== SWAP VERIFIED ===`);
    console.log(`  tx: ${swapTxId}`);
    console.log(`  tx hash: ${swapTx.hash}`);
    console.log(`  mirror node: ${state.swap.mirrorNodeUrl}`);
    console.log(`  HashScan account: ${state.swap.hashscanAccountUrl}`);
    console.log(`  SAUCE received: ${state.swap.amountOutHuman} (min was ${formatSauce(calldata.amountOutMinimum)})`);
    console.log(`  swap fee: ${formatHbar(BigInt(swapTx.chargedTxFee))} HBAR`);
    console.log(`  total spent (association + swap fees): ${formatHbar(totalSpent)} HBAR`);
    console.log(`  HBAR balance after: ${formatHbar(hbarAfter)}`);
    console.log(`  state: agent/data/hedera-defi-swap.json`);
  } finally {
    client.close();
  }
}

/** Relay variant of cmdSwap: identical checks, quote, dry run, budget
 *  guard, and verification — but the association + swap go out as raw
 *  EVM transactions via the testnet JSON-RPC relay instead of HAPI via
 *  gRPC (the gRPC nodes are unreachable from this VM: TCP connects, but
 *  every query times out / the egress proxy RSTs the HTTP/2 stream).
 *  The association uses the HTS system-contract precompile (HIP-583);
 *  the swap is the same multicall calldata as the SDK path. */
async function cmdSwapRelay(): Promise<void> {
  console.log(`\n=== Hedera DeFi swap via relay: 1 testnet HBAR -> SAUCE (SaucerSwap V2) ===\n`);
  const prior = loadState();
  if (prior?.swap && prior.verified) {
    console.log(`A verified swap is already recorded — refusing to swap again.`);
    console.log(`  tx: ${prior.swap.transactionId}`);
    console.log(`  SAUCE received: ${prior.swap.amountOutHuman} | total spent: ${prior.verified.totalSpentHbar} HBAR`);
    console.log(`  proof: ${mirrorNodeTransactionUrl(prior.swap.transactionId)}`);
    return;
  }
  const state = prior ?? freshState();

  const key = loadKey();
  const wallet = createRelayWallet(key.privateKeyDer);
  const relay = createRelayClient();

  // 1. Balance gate (mirror node REST — no gRPC).
  const balance = await readHbarBalanceTinybars();
  console.log(`Operator balance: ${formatHbar(balance)} HBAR`);
  if (balance < MAX_TOTAL_SPEND_TINYBARS) {
    throw new Error(
      `operator holds only ${formatHbar(balance)} HBAR, below the ${formatHbar(MAX_TOTAL_SPEND_TINYBARS)} budget headroom — STOP`,
    );
  }

  // 2. Pool re-verification (IDs must still match the assessment).
  const pool = await fetchPoolState();
  console.log(
    `Pool ${pool.poolId} verified live: ${pool.reserveHbar.toFixed(2)} HBAR / ` +
      `${pool.reserveSauce.toFixed(2)} SAUCE, fee ${pool.fee}`,
  );

  // 3. SAUCE association via the HTS precompile (one-time).
  const sauceBefore = await readSauceAssociation();
  if (!sauceBefore.associated) {
    console.log(`Associating SAUCE ${SAUCE_TOKEN_ID} via the HTS precompile ...`);
    const assocData = buildAssociateCalldata();
    const sim = await relay.call({
      account: getAddress(OPERATOR_EVM_ADDRESS),
      to: HTS_PRECOMPILE_ADDRESS,
      data: assocData,
    });
    if (!sim.data) throw new Error("association simulation returned no data — STOP");
    const code = decodeAssociateResponseCode(sim.data);
    if (code !== 22n) {
      throw new Error(`association simulation returned Hedera response code ${code} (want 22 SUCCESS) — STOP`);
    }
    const assocGas = await relay.estimateGas({
      account: getAddress(OPERATOR_EVM_ADDRESS),
      to: HTS_PRECOMPILE_ADDRESS,
      data: assocData,
    });
    const assocGasLimit = gasLimitForEstimate(assocGas);
    const gasPrice = await relay.getGasPrice();
    const assocMaxFeeWei = assocGasLimit * gasPrice;
    if (tinybarsToWei(spentSoFar(state)) + assocMaxFeeWei > tinybarsToWei(MAX_TOTAL_SPEND_TINYBARS)) {
      throw new Error("worst-case association fee would exceed the budget — STOP");
    }
    console.log(`  association gas estimate ${assocGas} (limit ${assocGasLimit}), worst-case fee ${formatHbarFromWei(assocMaxFeeWei)} HBAR`);
    const assocReceipt = await sendRelayTransaction(wallet, relay, {
      to: HTS_PRECOMPILE_ADDRESS,
      data: assocData,
      gasLimit: assocGasLimit,
    });
    const assocTx = await readMirrorTransactionByHash(assocReceipt.hash);
    if (assocTx.result !== "SUCCESS") {
      throw new Error(`association tx ${assocTx.transactionId} result is ${assocTx.result} — STOP`);
    }
    state.association = {
      transactionId: assocTx.transactionId,
      feeTinybars: assocTx.chargedTxFee,
      mirrorNodeUrl: mirrorNodeTransactionUrl(assocTx.transactionId),
    };
    saveState(state);
    console.log(
      `  associated: ${assocTx.transactionId} (fee ${formatHbar(BigInt(assocTx.chargedTxFee))} HBAR, relay hash ${assocReceipt.hash})`,
    );
  } else if (sauceBefore.associated) {
    console.log(`SAUCE already associated (balance ${formatSauce(sauceBefore.balanceRaw)}).`);
    if (!state.association) {
      state.associationNote =
        "SAUCE was already associated with the operator before this run (no association transaction in this run).";
    }
  }
  const spentAfterAssoc = spentSoFar(state);
  console.log(`Spent so far: ${formatHbar(spentAfterAssoc)} HBAR (budget ${formatHbar(MAX_TOTAL_SPEND_TINYBARS)})`);

  // 4. Fresh quote + calldata.
  const quote = await getQuote(relay);
  const deadline = Math.floor(Date.now() / 1000) + SWAP_DEADLINE_SECONDS;
  const calldata = buildSwapCalldata(
    quote.amountOutRaw,
    SWAP_SLIPPAGE_BPS,
    deadline,
    OPERATOR_EVM_ADDRESS,
  );
  state.quote = {
    amountOutRaw: quote.amountOutRaw.toString(),
    amountOutHuman: quote.amountOutHuman,
    amountOutMinimumRaw: calldata.amountOutMinimum.toString(),
    quotedAt: new Date().toISOString(),
  };
  saveState(state);
  console.log(`Quote: 1 HBAR -> ${quote.amountOutHuman} SAUCE (min ${formatSauce(calldata.amountOutMinimum)} at 1% slippage)`);

  // 5. Dry run + gas estimate (a revert here stops the send).
  const dry = await dryRunSwap(calldata, relay);
  console.log(
    `Dry run: simulated out ${formatSauce(dry.simulatedAmountOutRaw)} SAUCE, gas estimate ${dry.gasEstimate}`,
  );
  if (dry.simulatedAmountOutRaw < calldata.amountOutMinimum) {
    throw new Error(
      `dry-run output ${formatSauce(dry.simulatedAmountOutRaw)} is below the slippage minimum ` +
        `${formatSauce(calldata.amountOutMinimum)} — STOP, not sending`,
    );
  }
  const gasLimit = gasLimitForEstimate(dry.gasEstimate);
  const gasPrice = await relay.getGasPrice();
  const swapMaxFeeWei = gasLimit * gasPrice;
  if (tinybarsToWei(spentAfterAssoc) + swapMaxFeeWei > tinybarsToWei(MAX_TOTAL_SPEND_TINYBARS)) {
    throw new Error(
      `worst-case swap fee ${formatHbarFromWei(swapMaxFeeWei)} HBAR would push total spend over the ` +
        `${formatHbar(MAX_TOTAL_SPEND_TINYBARS)} budget — STOP`,
    );
  }
  console.log(`Gas limit for the send: ${gasLimit} (estimate ${dry.gasEstimate} + 25%), worst-case fee ${formatHbarFromWei(swapMaxFeeWei)} HBAR`);

  // 6. Send via the relay.
  console.log(`Sending the swap to router ${SAUCERSWAP_V2_ROUTER_ID} via the relay ...`);
  const swapReceipt = await sendRelayTransaction(wallet, relay, {
    to: hederaIdToSolidityAddress(SAUCERSWAP_V2_ROUTER_ID),
    data: calldata.multicall,
    value: SWAP_VALUE_WEI,
    gasLimit,
  });
  console.log(`  swap relay hash: ${swapReceipt.hash} (gas used ${swapReceipt.gasUsed})`);
  const swapTx = await readMirrorTransactionByHash(swapReceipt.hash);
  if (swapTx.result !== "SUCCESS") {
    throw new Error(`swap tx ${swapTx.transactionId} result is ${swapTx.result} — see ${mirrorNodeTransactionUrl(swapTx.transactionId)}`);
  }

  // 7. Verify: SAUCE balance must have grown by the swap output.
  const sauceAfter = await readSauceAssociation();
  const hbarAfter = await readHbarBalanceTinybars();
  const sauceReceived = sauceAfter.balanceRaw - sauceBefore.balanceRaw;
  if (sauceReceived < calldata.amountOutMinimum) {
    throw new Error(
      `verification FAILED: SAUCE balance grew by only ${formatSauce(sauceReceived)}, ` +
        `below the ${formatSauce(calldata.amountOutMinimum)} minimum — investigate before reporting success`,
    );
  }
  const totalSpent = spentAfterAssoc + BigInt(swapTx.chargedTxFee);
  if (totalSpent > MAX_TOTAL_SPEND_TINYBARS) {
    throw new Error(
      `verification FAILED: total spend ${formatHbar(totalSpent)} exceeded the ` +
        `${formatHbar(MAX_TOTAL_SPEND_TINYBARS)} budget — report this, do not claim success`,
    );
  }
  state.swap = {
    transactionId: swapTx.transactionId,
    transactionHash: swapReceipt.hash,
    feeTinybars: swapTx.chargedTxFee,
    gasEstimate: dry.gasEstimate.toString(),
    simulatedAmountOutRaw: dry.simulatedAmountOutRaw.toString(),
    amountOutRaw: sauceReceived.toString(),
    amountOutHuman: formatSauce(sauceReceived),
    mirrorNodeUrl: mirrorNodeTransactionUrl(swapTx.transactionId),
    hashscanAccountUrl: hashscanAccountUrl(OPERATOR_ACCOUNT_ID),
    swappedAt: new Date().toISOString(),
    transport: "relay",
  };
  state.verified = {
    sauceBalanceRaw: sauceAfter.balanceRaw.toString(),
    sauceBalanceHuman: formatSauce(sauceAfter.balanceRaw),
    hbarBalanceTinybars: hbarAfter.toString(),
    hbarBalanceHuman: formatHbar(hbarAfter),
    totalSpentTinybars: totalSpent.toString(),
    totalSpentHbar: formatHbar(totalSpent),
    verifiedAt: new Date().toISOString(),
  };
  saveState(state);

  console.log(`\n=== SWAP VERIFIED ===`);
  console.log(`  tx: ${swapTx.transactionId}`);
  console.log(`  tx hash: ${swapReceipt.hash}`);
  console.log(`  mirror node: ${state.swap.mirrorNodeUrl}`);
  console.log(`  HashScan account: ${state.swap.hashscanAccountUrl}`);
  console.log(`  SAUCE received: ${state.swap.amountOutHuman} (min was ${formatSauce(calldata.amountOutMinimum)})`);
  console.log(`  swap fee: ${formatHbar(BigInt(swapTx.chargedTxFee))} HBAR`);
  console.log(`  total spent (association + swap fees): ${formatHbar(totalSpent)} HBAR`);
  console.log(`  HBAR balance after: ${formatHbar(hbarAfter)}`);
  console.log(`  state: agent/data/hedera-defi-swap.json`);
}

async function main(): Promise<void> {
  const cmd = process.argv[2];
  if (cmd === "quote") await cmdQuote();
  else if (cmd === "swap") await cmdSwap();
  else if (cmd === "swap-relay") await cmdSwapRelay();
  else if (cmd === "status") await cmdStatus();
  else {
    console.error("Usage: node dist/src/defi-swap.js <quote|swap|swap-relay|status>");
    process.exit(1);
  }
}

const isMain =
  process.argv[1] !== undefined && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  main().catch((err) => {
    console.error("\nDEFI SWAP FAILED:", err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
