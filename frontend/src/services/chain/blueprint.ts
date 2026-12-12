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
  /** Script hash: also the state-token policy id (escrow and campaign are multivalidators). */
  hash: string;
  /** Bech32 script address. */
  address: string;
};

/** Written by `just deploy` (off-chain/src/cli.ts); same shape as off-chain's `Deployment`. */
export type Deployment = {
  network: string;
  feeAddress: string;
  feeBps: { stream: number; escrow: number; campaign: number };
  /** The ContractsLibrary Settings instance (pause switch) both validators read. */
  settings: { policyId: string; tokenName: string; address: string };
  scripts: { escrow: DeployedScript; campaign: DeployedScript; vesting: DeployedScript };
  features?: { autoRelease?: boolean; split?: boolean; topUp?: boolean; escrowCancel?: boolean };
};

export type ChainReadiness =
  | { ready: true; deployment: Deployment; plutusVersion: "V3" }
  | { ready: false; reasons: string[] };

const SCRIPT_NAMES = ["escrow", "campaign", "vesting"] as const;

function checkScript(name: string, s: unknown, prefix: string): string[] {
  const errs: string[] = [];
  const d = s as Partial<DeployedScript> | undefined;
  if (!d || typeof d !== "object") return [`deployment.json has no "${name}" script`];
  if (typeof d.code !== "string" || !isHex(d.code) || d.code.length < 20) errs.push(`${name}.code is not CBOR hex`);
  if (typeof d.hash !== "string" || !isHex(d.hash, 28)) errs.push(`${name}.hash must be 28 bytes of hex`);
  if (typeof d.address !== "string" || !d.address.startsWith(prefix)) errs.push(`${name}.address must be a ${prefix}… script address`);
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
      bundledBlueprint && bundledBlueprint.validators.some((v) => /escrow\.|campaign\./.test(v.title))
        ? "The validators are built but not deployed yet: run `just deploy` (writes blueprint/deployment.json)."
        : "No blueprint/deployment.json yet: build on-chain, then run `just deploy`.",
    );
    return { ready: false, reasons };
  }
  if (d.network !== config.network) reasons.push(`deployment.json is for ${d.network}, but ../.env selects ${config.network}.`);
  const prefix = config.network === "mainnet" ? "addr1" : "addr_test1";
  for (const n of SCRIPT_NAMES) reasons.push(...checkScript(n, d.scripts?.[n], prefix));
  if (!d.settings || !/^[0-9a-f]{56}$/.test(d.settings.policyId ?? "")) reasons.push("deployment.json has no Settings reference.");
  if (!config.fee.address) reasons.push(config.fee.addressError ?? "No fee address in deployment.json.");
  return reasons.length ? { ready: false, reasons } : { ready: true, deployment: d, plutusVersion: "V3" };
}
