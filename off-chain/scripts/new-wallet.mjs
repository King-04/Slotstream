// Generate a throwaway preprod test wallet for deploying Slotstream.
//
// Writes the 24-word mnemonic straight into off-chain/.env.local (gitignored)
// and prints ONLY the address, so the phrase never appears in your terminal,
// your shell history or a chat transcript.
//
//   node scripts/new-wallet.mjs
//
// Re-running is safe: an existing MNEMONIC is left untouched.

import { MeshWallet } from "@meshsdk/core";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const envLocal = resolve(root, ".env.local");

if (!existsSync(envLocal)) copyFileSync(resolve(root, ".env.example"), envLocal);

let text = readFileSync(envLocal, "utf8");
const existing = /^MNEMONIC=(.*)$/m.exec(text)?.[1]?.trim() ?? "";

if (existing) {
  console.log("MNEMONIC already set in off-chain/.env.local — left untouched.");
} else {
  const line = `MNEMONIC=${MeshWallet.brew().join(" ")}`;
  text = /^MNEMONIC=.*$/m.test(text)
    ? text.replace(/^MNEMONIC=.*$/m, line)
    : `${text.trimEnd()}\n${line}\n`;
  writeFileSync(envLocal, text);
  console.log("New 24-word mnemonic written to off-chain/.env.local (not printed).");
}

const words = /^MNEMONIC=(.*)$/m
  .exec(readFileSync(envLocal, "utf8"))[1]
  .trim()
  .split(/\s+/);

const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words } });
await wallet.init?.();

console.log("\nFund this preprod address, then re-run to see it again:\n");
console.log("  " + (await wallet.getChangeAddress()));
console.log("\nFaucet: https://docs.cardano.org/cardano-testnets/tools/faucet\n");
