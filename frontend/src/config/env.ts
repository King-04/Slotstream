import type { Network } from "../domain/types";
import { checkAddress } from "../lib/address";
import { bundledDeployment } from "../blueprint.generated";

declare const __CARDANO_NETWORK__: string;
declare const __INDEXER_URL__: string;

// Resolved, validated runtime configuration. Everything here is public: it is
// compiled into the bundle. Secrets never belong in this file (see
// vite.config.ts, which refuses to build with one).

function safeHttpUrl(raw: string | undefined): string | null {
  let s = (raw ?? "").trim();
  if (!s) return null;
  // A same-origin path, e.g. "/chain-api" served by `just frontend`'s proxy.
  if (/^\/[A-Za-z0-9/_-]*$/.test(s)) {
    const here = typeof location !== "undefined" ? location.origin : "";
    if (!/^https?:\/\//.test(here)) return null;
    s = here + s;
  }
  try {
    const u = new URL(s);
    if (u.protocol !== "https:" && !(u.protocol === "http:" && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname))) {
      console.warn(`Ignoring ${s}: only https (or http://localhost) is allowed`);
      return null;
    }
    return u.toString().replace(/\/$/, "");
  } catch {
    return null;
  }
}

function bps(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 1000 ? n : fallback; // cap at 10%
}

const network = (typeof __CARDANO_NETWORK__ === "string" ? __CARDANO_NETWORK__ : "preview") as Network;

const feeAddressRaw = bundledDeployment?.feeAddress ?? import.meta.env.VITE_FEE_ADDRESS ?? "";
const feeAddressCheck = feeAddressRaw ? checkAddress(feeAddressRaw, network, { requireKey: false }) : null;

export const config = {
  network,
  networkId: network === "mainnet" ? 1 : 0,
  /** Local devnet indexer (Yaci), from ../.env INDEXER_URL. Wins over the public API. */
  indexerUrl: safeHttpUrl(typeof __INDEXER_URL__ === "string" ? __INDEXER_URL__ : ""),
  /** Keyless Blockfrost-compatible proxy. */
  chainApiUrl: safeHttpUrl(import.meta.env.VITE_CHAIN_API_URL),
  submissionsApiUrl: safeHttpUrl(import.meta.env.VITE_SUBMISSIONS_API_URL),
  dataMode: (["auto", "mock", "chain"].includes(import.meta.env.VITE_DATA_MODE ?? "") ? import.meta.env.VITE_DATA_MODE : "auto") as
    | "auto"
    | "mock"
    | "chain",
  fee: {
    address: feeAddressCheck?.ok ? feeAddressRaw : null,
    addressError: feeAddressCheck && !feeAddressCheck.ok ? feeAddressCheck.error : null,
    bps: {
      stream: bundledDeployment?.feeBps?.stream ?? bps(import.meta.env.VITE_FEE_BPS_STREAM, 50),
      escrow: bundledDeployment?.feeBps?.escrow ?? bps(import.meta.env.VITE_FEE_BPS_ESCROW, 50),
      campaign: bundledDeployment?.feeBps?.campaign ?? bps(import.meta.env.VITE_FEE_BPS_CAMPAIGN, 100),
    },
  },
} as const;

export function explorerTxUrl(txHash: string): string | undefined {
  if (!/^[0-9a-f]{64}$/.test(txHash) || config.indexerUrl) return undefined;
  const host = config.network === "mainnet" ? "cardanoscan.io" : `${config.network}.cardanoscan.io`;
  return `https://${host}/transaction/${txHash}`;
}
