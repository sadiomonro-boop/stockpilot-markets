// Day-4 ENS check (read-only, no wallet, no transactions).
//
// 1. Retry the live vitalik.eth lookup that failed twice on Day 1 via
//    cloudflare-eth.com, using alternate free public mainnet RPCs.
// 2. Check availability of candidate agent .eth names (read-only).
// 3. Quote the 1-year registration cost from the ENS registrar contracts
//    (read-only eth_calls): the v1 ETHRegistrarController rentPrice and
//    the ENSv2 ETHRegistrar getRegisterPrice (USDC). ENSv2 is the current
//    registration path per ENS docs; the v1 controller is quoted as a
//    fallback and may be disabled for new registrations.
//
// Run: npm run build && node dist/src/ens-check-day4.js
// Prints a JSON report to stdout. Nothing is written on-chain.

import {
  createPublicClient,
  formatEther,
  formatUnits,
  http,
  keccak256,
  parseAbi,
  toHex,
} from "viem";
import type { HttpTransport, PublicClient } from "viem";
import { mainnet } from "viem/chains";
import { getEnsAddress } from "viem/ens";

type MainnetClient = PublicClient<HttpTransport, typeof mainnet>;

const TIMEOUT_MS = 15_000;

/** Alternate free public Ethereum mainnet RPCs (Day 1 used
 *  cloudflare-eth.com and failed twice). Tried in order. */
const MAINNET_RPCS = [
  "https://eth.llamarpc.com",
  "https://ethereum-rpc.publicnode.com",
  "https://eth.drpc.org",
];

const CANDIDATE_NAMES = [
  "stockpilotmarkets.eth",
  "stockpilot-markets.eth",
  "stockpilotagent.eth",
];

/** ENSv1 ETH Registrar Controller (latest), per docs.ens.domains. */
const V1_CONTROLLER = "0x59E16fcCd424Cc24e280Be16E11Bcd56fb0CE547" as const;
/** ENSv1 Base Registrar — available(labelhash) is the v1 availability read. */
const V1_BASE_REGISTRAR = "0x57f1887a8BF19b14fC0dF6Fd9B2acc9Af147eA85" as const;
/** ENSv2 ETHRegistrar (current registration path). */
const V2_REGISTRAR = "0xD6D8369e55c94Ae8AFA714E6cF7AB5bE54D5CC81" as const;
/** USDC on Ethereum mainnet (the ENSv2 registration payment token). */
const USDC_MAINNET = "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48" as const;

const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;

const V1_CONTROLLER_ABI = parseAbi([
  "function rentPrice(string name, uint duration) view returns (uint)",
]);
const V1_BASE_ABI = parseAbi([
  "function available(uint256 id) view returns (bool)",
]);
const V2_REGISTRAR_ABI = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
]);

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    p,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout after ${ms / 1000}s (${label})`)), ms),
    ),
  ]);
}

interface LookupAttempt {
  rpc: string;
  ok: boolean;
  address: string | null;
  latencyMs: number | null;
  error: string | null;
}

async function retryVitalikLookup(): Promise<LookupAttempt[]> {
  const attempts: LookupAttempt[] = [];
  for (const rpc of MAINNET_RPCS) {
    const started = Date.now();
    try {
      const client = createPublicClient({
        chain: mainnet,
        transport: http(rpc, { timeout: TIMEOUT_MS }),
      });
      const address = await withTimeout(
        getEnsAddress(client, { name: "vitalik.eth" }),
        TIMEOUT_MS,
        rpc,
      );
      attempts.push({ rpc, ok: true, address, latencyMs: Date.now() - started, error: null });
      return attempts; // first success wins — the retry question is answered
    } catch (err) {
      attempts.push({
        rpc,
        ok: false,
        address: null,
        latencyMs: Date.now() - started,
        error: err instanceof Error ? err.message.slice(0, 200) : String(err),
      });
    }
  }
  return attempts;
}

interface NameCheck {
  name: string;
  label: string;
  /** null from viem getEnsAddress means no address record — the name is
   *  unregistered (or registered without an address set); the registrar
   *  `available` reads below are the authoritative availability check. */
  resolvedAddress: string | null;
  v1Available: boolean | null;
  v2Available: boolean | null;
  v1RentPriceWei: string | null;
  v2RegisterPriceUsdc: { base: string; premium: string } | null;
  error: string | null;
}

async function checkName(
  client: MainnetClient,
  name: string,
): Promise<NameCheck> {
  const label = name.replace(/\.eth$/, "");
  const check: NameCheck = {
    name,
    label,
    resolvedAddress: null,
    v1Available: null,
    v2Available: null,
    v1RentPriceWei: null,
    v2RegisterPriceUsdc: null,
    error: null,
  };
  try {
    check.resolvedAddress = await withTimeout(
      getEnsAddress(client, { name }),
      TIMEOUT_MS,
      `resolve ${name}`,
    );
    const labelhash = BigInt(keccak256(toHex(label)));
    const [v1Avail, v2Avail] = await Promise.allSettled([
      withTimeout(
        client.readContract({
          address: V1_BASE_REGISTRAR,
          abi: V1_BASE_ABI,
          functionName: "available",
          args: [labelhash],
        }),
        TIMEOUT_MS,
        `v1 available ${name}`,
      ),
      withTimeout(
        client.readContract({
          address: V2_REGISTRAR,
          abi: V2_REGISTRAR_ABI,
          functionName: "isAvailable",
          args: [label],
        }),
        TIMEOUT_MS,
        `v2 isAvailable ${name}`,
      ),
    ]);
    if (v1Avail.status === "fulfilled") check.v1Available = v1Avail.value;
    if (v2Avail.status === "fulfilled") check.v2Available = v2Avail.value;

    // Cost quotes only make sense for an available name; quote anyway when
    // the registrar answers — a premium on a taken name is informative.
    const [v1Price, v2Price] = await Promise.allSettled([
      withTimeout(
        client.readContract({
          address: V1_CONTROLLER,
          abi: V1_CONTROLLER_ABI,
          functionName: "rentPrice",
          args: [label, BigInt(ONE_YEAR_SECONDS)],
        }),
        TIMEOUT_MS,
        `v1 rentPrice ${name}`,
      ),
      withTimeout(
        client.readContract({
          address: V2_REGISTRAR,
          abi: V2_REGISTRAR_ABI,
          functionName: "getRegisterPrice",
          args: [label, BigInt(ONE_YEAR_SECONDS), USDC_MAINNET],
        }),
        TIMEOUT_MS,
        `v2 getRegisterPrice ${name}`,
      ),
    ]);
    if (v1Price.status === "fulfilled") {
      check.v1RentPriceWei = v1Price.value.toString();
    }
    if (v2Price.status === "fulfilled") {
      check.v2RegisterPriceUsdc = {
        base: formatUnits(v2Price.value[0], 6),
        premium: formatUnits(v2Price.value[1], 6),
      };
    }
  } catch (err) {
    check.error = err instanceof Error ? err.message.slice(0, 200) : String(err);
  }
  return check;
}

async function main(): Promise<void> {
  const lookup = await retryVitalikLookup();
  const workingRpc = lookup.find((a) => a.ok)?.rpc ?? null;
  const report: Record<string, unknown> = {
    generatedAt: new Date().toISOString(),
    day1Rpc: "https://cloudflare-eth.com (failed twice, Day 1)",
    vitalikExpected: "0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045",
    vitalikLookup: lookup,
    workingRpc,
    names: [] as NameCheck[],
    v1RentPriceNote:
      "v1 rentPrice is wei (ETH-denominated, USD-pegged oracle). " +
      "ENSv2 getRegisterPrice is USDC (6 decimals).",
  };

  if (workingRpc) {
    const client = createPublicClient({
      chain: mainnet,
      transport: http(workingRpc, { timeout: TIMEOUT_MS }),
    });
    for (const name of CANDIDATE_NAMES) {
      (report.names as NameCheck[]).push(await checkName(client, name));
    }
  } else {
    report.namesError =
      "no working mainnet RPC — name availability and cost quotes not attempted";
  }

  // Human-readable one-liners alongside the JSON.
  console.log(JSON.stringify(report, null, 2));
  console.log("\n--- summary ---");
  for (const a of lookup) {
    console.log(
      `vitalik.eth via ${a.rpc}: ${a.ok ? `OK ${a.address} in ${a.latencyMs}ms` : `FAILED (${a.error})`}`,
    );
  }
  for (const n of report.names as NameCheck[]) {
    const v1Eth =
      n.v1RentPriceWei !== null ? `${formatEther(BigInt(n.v1RentPriceWei))} ETH/yr` : "n/a";
    const v2Usdc =
      n.v2RegisterPriceUsdc !== null
        ? `$${n.v2RegisterPriceUsdc.base} + $${n.v2RegisterPriceUsdc.premium} premium USDC/yr`
        : "n/a";
    console.log(
      `${n.name}: resolved=${n.resolvedAddress ?? "null"} v1Available=${n.v1Available} ` +
        `v2Available=${n.v2Available} v1Price=${v1Eth} v2Price=${v2Usdc}` +
        (n.error ? ` ERROR=${n.error}` : ""),
    );
  }
}

main().catch((err) => {
  console.error("ENS-CHECK FATAL:", err instanceof Error ? err.message : String(err));
  process.exit(1);
});
