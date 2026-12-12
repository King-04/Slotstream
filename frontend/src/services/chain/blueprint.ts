import { bundledBlueprint, bundledDeployment } from "../../blueprint.generated";
import { config } from "../../config/env";
import { isHex } from "../../lib/hex";

// What the frontend needs from the on-chain build. Two optional files under
// ../blueprint/ are bundled at build time (scripts/bundle-blueprint.mjs):
//
//   plutus.json      — the CIP-57 blueprint `aiken build` writes (golden rule 1)
//   deployment.json  — the deployed instance: parameters applied, addresses,
//                      policy id, fee settings. Written by the deploy step, so
//                      script hashes and policy ids are never copied by hand
//                      (PRD, "Off-chain service").
//
// The validators are parameterised (the spenders by the policy id, the policy
// by the fee address and rate), so the frontend uses the *applied* scripts
// from deployment.json rather than re-applying parameters itself. Without a
// valid deployment.json, the app degrades to demo mode (golden rule 2).

export type BundledBlueprint = {
  preamble: { plutusVersion: string };
  validators: { title: string; hash: string | null; compiledCode: string }[];
};

export type DeployedScript = {
  /** Applied (parameterised) script, CBOR hex. */
  code: string;
  /** Script hash: the policy id for `mint`. */
  hash: string;
  /** Bech32 script address (spending validators). */
  address?: string;
  /** Optional reference-script UTxO ("txhash#index") to keep transactions small. */
  reference?: string;
};

export type Deployment = {
  network: string;
  feeAddress: string;
  feeBps: { stream: number; escrow: number; campaign: number };
  scripts: { mint: DeployedScript; stream: DeployedScript; escrow: DeployedScript; campaign: DeployedScript };
  /** P1 redeemers the deployed validators implement. */
  features?: { autoRelease?: boolean; split?: boolean; topUp?: boolean; escrowCancel?: boolean };
};

export type ChainReadiness =
  | { ready: true; deployment: Deployment; plutusVersion: "V3" }
  | { ready: false; reasons: string[] };

const SCRIPT_NAMES = ["mint", "stream", "escrow", "campaign"] as const;

function checkScript(name: string, s: unknown, needsAddress: boolean, prefix: string): string[] {
  const errs: string[] = [];
  const d = s as Partial<DeployedScript> | undefined;
  if (!d || typeof d !== "object") return [`deployment.json has no "${name}" script`];
  if (typeof d.code !== "string" || !isHex(d.code) || d.code.length < 20) errs.push(`${name}.code is not CBOR hex`);
  if (typeof d.hash !== "string" || !isHex(d.hash, 28)) errs.push(`${name}.hash must be 28 bytes of hex`);
  if (needsAddress && (typeof d.address !== "string" || !d.address.startsWith(prefix))) errs.push(`${name}.address must be a ${prefix}… script address`);
  if (d.reference !== undefined && !/^[0-9a-f]{64}#\d{1,4}$/.test(d.reference)) errs.push(`${name}.reference must look like <txhash>#<index>`);
  return errs;
}

export function chainReadiness(): ChainReadiness {
  const reasons: string[] = [];
  if (!config.indexerUrl && !config.chainApiUrl) {
    reasons.push("No chain endpoint: start a local devnet (INDEXER_URL in ../.env) or set VITE_CHAIN_API_URL to a keyless proxy.");
  }
  const d = bundledDeployment as Deployment | null;
  if (!d) {
    reasons.push(
      bundledBlueprint && bundledBlueprint.validators.some((v) => /stream\.|escrow\.|campaign\./.test(v.title))
        ? "The blueprint has Slotstream validators but no blueprint/deployment.json yet (run the deploy step)."
        : "The Slotstream validators aren't built yet (blueprint/plutus.json only has the cardano-init example).",
    );
    return { ready: false, reasons };
  }
  if (d.network !== config.network) reasons.push(`deployment.json is for ${d.network}, but ../.env selects ${config.network}.`);
  const prefix = config.network === "mainnet" ? "addr1" : "addr_test1";
  for (const n of SCRIPT_NAMES) reasons.push(...checkScript(n, d.scripts?.[n], n !== "mint", prefix));
  if (!config.fee.address) reasons.push(config.fee.addressError ?? "No fee address in deployment.json.");
  return reasons.length ? { ready: false, reasons } : { ready: true, deployment: d, plutusVersion: "V3" };
}
