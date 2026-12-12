import { config } from "../config/env";
import { chainReadiness } from "./chain/blueprint";
import { ChainSlotstreamService } from "./chain/chainService";
import { MockSlotstreamService } from "./mock/mockService";
import { DEMO_IDENTITIES } from "./mock/demoIdentities";
import { HttpSubmissionsApi, LocalSubmissionsApi, seedDemoSubmissions } from "./api/submissionsApi";
import type { SlotstreamService, SubmissionsApi } from "./types";
import { storage } from "../lib/storage";

// Picks the data source once at start-up. Chain mode needs both a deployed
// Slotstream instance (blueprint/deployment.json) and a chain endpoint;
// otherwise the app runs in clearly-labelled demo mode (golden rule 2).

export type Runtime = {
  service: SlotstreamService;
  submissions: SubmissionsApi;
  /** Why chain mode is unavailable, when in demo mode. */
  demoReasons: string[];
  resetDemo?: () => void;
};

function build(): Runtime {
  const readiness = chainReadiness();
  const wantChain = config.dataMode === "chain" || (config.dataMode === "auto" && readiness.ready);

  if (wantChain && readiness.ready) {
    let svc: SlotstreamService | null = null;
    const submissions: SubmissionsApi = config.submissionsApiUrl
      ? new HttpSubmissionsApi(config.submissionsApiUrl)
      : new LocalSubmissionsApi(async (id) => (await svc!.getCampaign(id))?.attestor ?? null);
    svc = new ChainSlotstreamService(readiness.deployment, submissions);
    return { service: svc, submissions, demoReasons: [] };
  }

  const reasons = readiness.ready ? ["VITE_DATA_MODE=mock forces demo mode."] : readiness.reasons;
  if (config.dataMode === "chain") reasons.unshift("VITE_DATA_MODE=chain was requested, but chain mode isn't ready:");
  const mock = new MockSlotstreamService();
  const submissions: SubmissionsApi = config.submissionsApiUrl
    ? new HttpSubmissionsApi(config.submissionsApiUrl)
    : new LocalSubmissionsApi(async (id) => (await mock.getCampaign(id))?.attestor ?? null);
  void mock.listCampaigns().then((cs) => {
    const first = cs[cs.length - 1];
    if (first && !submissions.remote) seedDemoSubmissions(first.id, [DEMO_IDENTITIES[2]!.address, DEMO_IDENTITIES[1]!.address]);
  });
  return {
    service: mock,
    submissions,
    demoReasons: reasons,
    resetDemo: () => {
      mock.reset();
      storage.removeItem(`slotstream.submissions.v1.${config.network}`);
    },
  };
}

export const runtime = build();
