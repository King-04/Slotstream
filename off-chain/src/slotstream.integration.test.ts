import { existsSync } from "node:fs";

import { config as loadDotenv } from "dotenv";
import { deserializeAddress, MeshWallet, YaciProvider, type BuiltTx, type UTxO } from "@meshsdk/core";
import { vestingScriptAddress, type VestingDatum } from "@contracts-library/meshjs";
import { describe, expect, it } from "vitest";

import { hasBundledBlueprint } from "./contract.js";
import { resolveNetwork, waitForTx, waitUntil } from "./node.js";
import { launchSettings, ProtocolSettings } from "./settings.js";
import { ADA, DAY_MS, decodeCampaign, decodeEscrow, deriveScripts, SlotstreamContract, type Deployment } from "./slotstream.js";

// End-to-end test of every Slotstream flow on a local Yaci devnet:
//   1. launch the ContractsLibrary Settings instance (pause switch)
//   2. escrow: create (fee enforced), approve a milestone, then — paused —
//      approving is rejected, and unpaused it works again
//   3. campaign: fund a pool, allocate a payout as a ContractsLibrary vesting
//      position
//   4. stream: lock a ContractsLibrary vesting stream and claim from it
// Runs only when a devnet is up (INDEXER_URL) and the blueprint is built;
// otherwise it skips so `just test` stays green, like the template's test.

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const canRun = indexerUrl !== "" && hasBundledBlueprint();
const requireDevnet = (process.env.CARDANO_INIT_REQUIRE_DEVNET ?? "").trim() !== "";

if (requireDevnet && indexerUrl !== "" && !hasBundledBlueprint()) {
  describe("Slotstream on a Yaci devnet", () => {
    it("must run under CARDANO_INIT_REQUIRE_DEVNET (devnet is live)", () => {
      throw new Error("Devnet is live but no bundled blueprint: build on-chain first.");
    });
  });
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function poll<T>(fn: () => Promise<T>, ok: (v: T) => boolean, tries = 60): Promise<T> {
  let last!: T;
  for (let i = 0; i < tries; i++) {
    last = await fn();
    if (ok(last)) return last;
    await wait(1000);
  }
  throw new Error("timed out waiting for the devnet");
}
async function send(provider: YaciProvider, built: BuiltTx): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash);
  return built.txHash;
}

(canRun ? describe : describe.skip)("Slotstream on a Yaci devnet", () => {
  it("runs escrow, campaign and stream flows, gated by Settings", async () => {
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const brewed = MeshWallet.brew();
    const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
    const mk = async (accountIndex: number) => {
      const w = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider, key: { type: "mnemonic", words }, accountIndex });
      await w.init();
      return w;
    };
    const wallet = await mk(0);
    const other = await mk(1);
    const me = await wallet.getChangeAddress();
    const them = await other.getChangeAddress();
    for (const [a, n] of [[me, "10"], [me, "10000"], [me, "10000"], [them, "10"], [them, "100"]] as const) {
      await provider.addressTopup(a, n);
    }
    await poll(() => provider.fetchAddressUTxOs(me), (u) => u.length >= 3);
    await poll(() => provider.fetchAddressUTxOs(them), (u) => u.length >= 2);

    const network = await resolveNetwork(
      { network: "preview", networkId: 0, provider: { kind: "yaci", url: indexerUrl, adminUrl }, mnemonic: words },
      provider,
    );

    // 1. Settings
    const launch = await launchSettings({ provider, wallet, network, applyDelay: 0 });
    await send(provider, launch.built);
    const settings = new ProtocolSettings({ provider, wallet, network, deployment: launch.deployment });
    const params = {
      feePkh: deserializeAddress(me).pubKeyHash,
      feeBps: 50,
      settingsPolicy: settings.ref.policyId,
      settingsTokenName: settings.ref.tokenName,
    };
    const s = deriveScripts(params, 0);
    const deployment: Deployment = {
      network: "preview",
      feeAddress: me,
      feeBps: { stream: 50, escrow: 50, campaign: 50 },
      settings: settings.ref,
      scripts: { escrow: s.escrow, campaign: s.campaign, vesting: s.vesting },
      features: { autoRelease: true, split: false, topUp: true, escrowCancel: false },
    };
    const contract = new SlotstreamContract({ provider, network, wallet, deployment });
    const find = (address: string, unit: string) =>
      poll(() => provider.fetchAddressUTxOs(address, unit), (u) => u.some((x) => x.output.plutusData)).then(
        (u) => u.find((x) => x.output.plutusData)!,
      );
    const setPaused = async (paused: boolean) => {
      const p = await settings.proposePaused(paused);
      await send(provider, p.built);
      await waitUntil(provider, p.applyAfter);
      await send(provider, await settings.apply());
    };

    // 2. Escrow
    const esc = await contract.createEscrow({
      client: me,
      payee: them,
      asset: ADA,
      milestones: [
        { title: "One", amount: 5_000_000n, autoRelease: null },
        { title: "Two", amount: 5_000_000n, autoRelease: null },
        { title: "Three", amount: 5_000_000n, autoRelease: null },
      ],
    });
    await send(provider, esc.built);
    let escUtxo: UTxO = await find(s.escrow.address, esc.id);
    expect(decodeEscrow(escUtxo.output.plutusData!, 0)?.milestones.every((m) => !m.released)).toBe(true);

    await send(provider, await contract.releaseMilestone(escUtxo, 0, "approve"));
    escUtxo = await poll(
      () => find(s.escrow.address, esc.id),
      (u) => decodeEscrow(u.output.plutusData!, 0)?.milestones[0]?.released === true,
    );

    await setPaused(true);
    await expect(contract.releaseMilestone(escUtxo, 1, "approve")).rejects.toThrow();
    await setPaused(false);
    await send(provider, await contract.releaseMilestone(escUtxo, 1, "approve"));

    // 3. Campaign → ContractsLibrary vesting payout
    const camp = await contract.createCampaign({
      owner: me,
      attestor: me,
      asset: ADA,
      budget: 50_000_000n,
      rate: 2_000_000n,
      cap: 10_000_000n,
      deadline: Date.now() + 3 * DAY_MS,
      vestDays: 1,
      title: "Integration campaign",
    });
    await send(provider, camp.built);
    const pool = await find(s.campaign.address, camp.id);
    await send(provider, await contract.allocate(pool, [{ recipient: them, amount: 6_000_000n }]));
    const after = await poll(
      () => find(s.campaign.address, camp.id),
      (u) => decodeCampaign(u.output.plutusData!, 0)?.allocated === 6_000_000n,
    );
    expect(decodeCampaign(after.output.plutusData!, 0)?.allocated).toBe(6_000_000n);
    const vested = await poll(
      () => provider.fetchAddressUTxOs(vestingScriptAddress(0)),
      (u) => u.length > 0,
    );
    expect(vested.length).toBeGreaterThan(0);

    // 4. Stream: lock, then the beneficiary claims what has vested.
    const start = Date.now() - 120_000;
    const datum: VestingDatum = {
      beneficiary: { kind: "key", hash: deserializeAddress(them).pubKeyHash },
      locker: { kind: "key", hash: deserializeAddress(me).pubKeyHash },
      vesting: [{ policyId: "", assetName: "", total: 10_000_000n }],
      startTime: start,
      endTime: start + 600_000,
      recoveryTime: start + 600_000 + DAY_MS,
    };
    const lockTx = await send(
      provider,
      await contract.lockStream({ locker: me, beneficiary: them, asset: ADA, amount: 10_000_000n, start, end: datum.endTime, recovery: datum.recoveryTime }),
    );
    const streamUtxo = (await provider.fetchUTxOs(lockTx)).find((u) => u.output.address === vestingScriptAddress(0))!;
    const asThem = new SlotstreamContract({ provider, network, wallet: other, deployment });
    const claim = await send(provider, await asThem.claimStream(streamUtxo, datum));
    expect(claim).toMatch(/^[0-9a-f]{64}$/);
  }, 900_000);
});
