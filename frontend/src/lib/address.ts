import { deserializeAddress } from "@meshsdk/core";
import type { Network } from "../domain/types";

// Address checks applied to every address a user types or an API returns,
// before it reaches a datum. A wrong-network or script address as a
// beneficiary would lock funds nobody can sign for.

export type AddressCheck =
  | { ok: true; pubKeyHash: string; stakeHash: string }
  | { ok: false; error: string };

const BECH32 = /^(addr|addr_test)1[02-9ac-hj-np-z]{50,120}$/;

export function checkAddress(raw: string, network: Network, opts: { requireKey?: boolean } = {}): AddressCheck {
  const address = raw.trim();
  if (address === "") return { ok: false, error: "Enter an address" };
  if (!BECH32.test(address)) return { ok: false, error: "Not a Cardano Shelley address (addr… / addr_test…)" };
  const wantTest = network !== "mainnet";
  if (address.startsWith("addr_test1") !== wantTest) {
    return { ok: false, error: `This is a ${wantTest ? "mainnet" : "testnet"} address; Slotstream is on ${network}` };
  }
  let parts: ReturnType<typeof deserializeAddress>;
  try {
    parts = deserializeAddress(address);
  } catch {
    return { ok: false, error: "Address checksum is invalid" };
  }
  if (opts.requireKey !== false && !parts.pubKeyHash) {
    return { ok: false, error: "Use a wallet address. Script addresses can't sign claims or approvals" };
  }
  return { ok: true, pubKeyHash: parts.pubKeyHash, stakeHash: parts.stakeCredentialHash };
}

export const shortAddress = (a: string, head = 12, tail = 6) =>
  a.length <= head + tail + 1 ? a : `${a.slice(0, head)}…${a.slice(-tail)}`;

/** Same payment key? Wallets may report a base vs enterprise form of one key. */
export function samePaymentKey(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    const pa = deserializeAddress(a).pubKeyHash;
    return pa !== "" && pa === deserializeAddress(b).pubKeyHash;
  } catch {
    return false;
  }
}

/** Payment key hash of a bech32 address, or of the "key <hex>" form used for bare attestor keys. */
export function pkhOf(addrOrKey: string, network: Network): string | null {
  if (/^key [0-9a-f]{56}$/.test(addrOrKey)) return addrOrKey.slice(4);
  const c = checkAddress(addrOrKey, network);
  return c.ok ? c.pubKeyHash : null;
}
