import { mkdirSync, writeFileSync } from "node:fs";

import { deserializeAddress, MeshWallet, type BuiltTx, type UTxO } from "@meshsdk/core";

import { hasBundledBlueprint } from "./contract.js";
import {
  createSettingsFromEnv,
  createSlotstreamFromEnv,
  createWalletFromEnv,
  DEPLOYMENT_FILE,
  type GiftCardEnv,
  loadDeployment,
  loadEnv,
  loadSlotstreamDeployment,
  resolveNetwork,
  saveDeployment,
  SLOTSTREAM_DEPLOYMENT_FILE,
  topupOnDevnet,
  waitForTx,
  waitUntil,
} from "./node.js";
import { launchSettings, settingsRefFor } from "./settings.js";
import { ADA, DAY_MS, decodeCampaign, decodeEscrow, deriveScripts, type Deployment } from "./slotstream.js";

// Slotstream command line. Real transactions on the network in ../.env
// (CARDANO_NETWORK), through Demeter (DEMETER_API_KEY) or a local devnet
// (INDEXER_URL), signed by MNEMONIC from .env.local.
//
//   npx tsx src/cli.ts status
//   npx tsx src/cli.ts settings-init [delayMs]   ContractsLibrary Settings (pause switch)
//   npx tsx src/cli.ts pause | unpause
//   npx tsx src/cli.ts deploy [feeBps…]           apply parameters, write ../blueprint/deployment.json
//   npx tsx src/cli.ts demo                       run escrow, campaign and stream flows end to end

const FEES = { stream: 50, escrow: 50, campaign: 100 };

function requireEnv(): GiftCardEnv {
  if (!hasBundledBlueprint()) {
    throw new Error("No blueprint bundled. Build on-chain first: just -f ../on-chain/Justfile build");
  }
  const env = loadEnv();
  if (!env.ok) throw new Error(`Missing configuration: ${env.missing.join(", ")}. See .env.example.`);
  return env.env;
}

async function submit(built: BuiltTx, provider: Parameters<typeof waitForTx>[0], address: string): Promise<string> {
  await built.sign();
  await built.submit();
  await waitForTx(provider, built.txHash, address);
  return built.txHash;
}

async function printStatus(): Promise<void> {
  console.log(hasBundledBlueprint() ? "Blueprint: bundled." : "Blueprint: missing (build on-chain first).");
  const d = loadSlotstreamDeployment();
  if (!d) {
    console.log(`No deployment yet (${SLOTSTREAM_DEPLOYMENT_FILE}). Run: just deploy`);
  } else {
    console.log(`Deployed on ${d.network}:`);
    console.log(`  escrow   ${d.scripts.escrow.address}  (policy ${d.scripts.escrow.hash})`);
    console.log(`  campaign ${d.scripts.campaign.address}  (policy ${d.scripts.campaign.hash})`);
    console.log(`  vesting  ${d.scripts.vesting.address}  (ContractsLibrary)`);
    console.log(`  settings ${d.settings.address}`);
  }
  const env = loadEnv();
  if (!env.ok) console.log(`To submit transactions, set: ${env.missing.join(", ")}`);
}

async function settingsInit(applyDelay: number): Promise<void> {
  const env = requireEnv();
  const { wallet, provider } = await createWalletFromEnv(env);
  const address = await wallet.getChangeAddress();
  if (await topupOnDevnet(provider, address, "10000")) console.log("Funded the wallet from the devnet faucet.");
  const { built, deployment } = await launchSettings({ provider, wallet, network: await resolveNetwork(env, provider), applyDelay });
  const tx = await submit(built, provider, address);
  saveDeployment(deployment);
  console.log(`Settings launched (pause_protocol = false). tx ${tx}; saved to ${DEPLOYMENT_FILE}.`);
}

async function setPaused(paused: boolean): Promise<void> {
  const env = requireEnv();
  const sd = loadDeployment();
  if (!sd) throw new Error("No Settings instance; run settings-init first.");
  const { settings, provider, wallet } = await createSettingsFromEnv(env, sd);
  const address = await wallet.getChangeAddress();
  const state = await settings.read();
  if (state.paused === paused && state.pending === null) {
    console.log(`Already pause_protocol = ${paused}.`);
    return;
  }
  let applyAfter: number;
  if (state.pending?.paused === paused) applyAfter = state.pending.applyAfter;
  else {
    const proposal = await settings.proposePaused(paused);
    console.log(`Proposed pause_protocol = ${paused}: ${await submit(proposal.built, provider, address)}`);
    applyAfter = proposal.applyAfter;
  }
  await waitUntil(provider, applyAfter);
  console.log(`Applied: ${await submit(await settings.apply(), provider, address)}`);
}

/** Apply parameters and record the instance; launches Settings first if needed. */
async function deploy(): Promise<void> {
  const env = requireEnv();
  if (!loadDeployment()) await settingsInit(0);
  const sd = loadDeployment()!;
  const { wallet } = await createWalletFromEnv(env);
  const feeAddress = await wallet.getChangeAddress();
  const settings = settingsRefFor(sd, env.networkId);
  const scripts = deriveScripts(
    {
      feePkh: deserializeAddress(feeAddress).pubKeyHash,
      feeBps: FEES.escrow,
      settingsPolicy: settings.policyId,
      settingsTokenName: settings.tokenName,
    },
    env.networkId,
  );
  // One fee rate per validator instance: the campaign script gets its own.
  const campaignScripts = deriveScripts(
    { feePkh: deserializeAddress(feeAddress).pubKeyHash, feeBps: FEES.campaign, settingsPolicy: settings.policyId, settingsTokenName: settings.tokenName },
    env.networkId,
  );
  const deployment: Deployment = {
    network: env.network,
    feeAddress,
    feeBps: FEES,
    settings,
    scripts: { escrow: scripts.escrow, campaign: campaignScripts.campaign, vesting: scripts.vesting },
    features: { autoRelease: true, split: false, topUp: true, escrowCancel: false },
  };
  mkdirSync("../blueprint", { recursive: true });
  writeFileSync(SLOTSTREAM_DEPLOYMENT_FILE, `${JSON.stringify(deployment, null, 2)}\n`);
  console.log(`Wrote ${SLOTSTREAM_DEPLOYMENT_FILE}:`);
  console.log(`  escrow   ${deployment.scripts.escrow.address}  policy ${deployment.scripts.escrow.hash}`);
  console.log(`  campaign ${deployment.scripts.campaign.address}  policy ${deployment.scripts.campaign.hash}`);
  console.log(`  vesting  ${deployment.scripts.vesting.address}  (ContractsLibrary linear vesting)`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function findAt(provider: { fetchAddressUTxOs(a: string, u?: string): Promise<UTxO[]> }, address: string, unit: string, tries = 30) {
  for (let i = 0; i < tries; i++) {
    const u = (await provider.fetchAddressUTxOs(address, unit)).find((x) => x.output.plutusData);
    if (u) return u;
    await sleep(3000);
  }
  throw new Error(`UTxO with ${unit.slice(0, 20)}… not found at ${address.slice(0, 24)}…`);
}

/** Run every flow once and record the transaction hashes (evidence for the README). */
async function demo(): Promise<void> {
  const env = requireEnv();
  const deployment = loadSlotstreamDeployment();
  const sd = loadDeployment();
  if (!deployment || !sd) throw new Error("Deploy first: just deploy");
  const { contract, provider, wallet } = await createSlotstreamFromEnv({ env, settingsDeployment: sd, deployment });
  const me = await wallet.getChangeAddress();
  // A second account from the same mnemonic plays the payee / creator.
  const other = new MeshWallet({ networkId: env.networkId, fetcher: provider, submitter: provider, key: { type: "mnemonic", words: env.mnemonic }, accountIndex: 1 });
  await other.init();
  const them = await other.getChangeAddress();
  const log: Record<string, string> = {};
  const net = env.networkId;

  console.log(`Demo on ${env.network} as ${me.slice(0, 24)}…, counterparty ${them.slice(0, 24)}…`);

  // Escrow: fund two milestones, approve the first.
  const esc = await contract.createEscrow({
    client: me, payee: them, asset: ADA, label: "Demo escrow",
    milestones: [
      { title: "Design", amount: 5_000_000n, autoRelease: null },
      { title: "Delivery", amount: 5_000_000n, autoRelease: Date.now() + 2 * DAY_MS },
    ],
  });
  log.escrowCreate = await submit(esc.built, provider, me);
  console.log(`escrow created   ${log.escrowCreate}`);
  const escUtxo = await findAt(provider, deployment.scripts.escrow.address, esc.id);
  if (!decodeEscrow(escUtxo.output.plutusData!, net)) throw new Error("escrow datum did not decode");
  log.escrowApprove = await submit(await contract.releaseMilestone(escUtxo, 0, "approve"), provider, me);
  console.log(`milestone paid   ${log.escrowApprove}`);

  // Campaign: fund a pool, allocate a vested payout to the counterparty.
  const camp = await contract.createCampaign({
    owner: me, attestor: me, asset: ADA, budget: 20_000_000n, rate: 2_000_000n, cap: 5_000_000n,
    deadline: Date.now() + 3 * DAY_MS, vestDays: 1, title: "Demo clipper campaign",
  });
  log.campaignCreate = await submit(camp.built, provider, me);
  console.log(`campaign funded  ${log.campaignCreate}`);
  const campUtxo = await findAt(provider, deployment.scripts.campaign.address, camp.id);
  if (!decodeCampaign(campUtxo.output.plutusData!, net)) throw new Error("campaign datum did not decode");
  log.campaignAllocate = await submit(await contract.allocate(campUtxo, [{ recipient: them, amount: 4_800_000n }]), provider, me);
  console.log(`payout vested    ${log.campaignAllocate}  (ContractsLibrary vesting position)`);

  // Stream: a ContractsLibrary linear-vesting stream to the counterparty.
  const start = Date.now() - 60_000;
  log.streamLock = await submit(
    await contract.lockStream({ locker: me, beneficiary: them, asset: ADA, amount: 10_000_000n, start, end: start + 3_600_000, recovery: start + 3_600_000 + DAY_MS }),
    provider, me,
  );
  console.log(`stream locked    ${log.streamLock}`);

  mkdirSync("../blueprint", { recursive: true });
  writeFileSync("../blueprint/demo-transactions.json", `${JSON.stringify({ network: env.network, at: new Date().toISOString(), ...log }, null, 2)}\n`);
  console.log("Saved ../blueprint/demo-transactions.json");
}

async function main(): Promise<void> {
  const [command, ...args] = process.argv.slice(2);
  switch (command) {
    case undefined:
    case "status":
      return printStatus();
    case "settings-init": {
      const delay = Number(args[0] ?? "0");
      if (!Number.isSafeInteger(delay) || delay < 0) throw new Error("usage: settings-init [applyDelayMs]");
      return settingsInit(delay);
    }
    case "pause":
      return setPaused(true);
    case "unpause":
      return setPaused(false);
    case "deploy":
      return deploy();
    case "demo":
      return demo();
    default:
      throw new Error(`Unknown command "${command}". Use: status | settings-init | pause | unpause | deploy | demo`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
