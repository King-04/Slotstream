import { describe, expect, it } from "vitest";
import { MockSlotstreamService, splitAmounts } from "./mockService";
import { DEMO_IDENTITIES } from "./demoIdentities";
import type { ConnectedWallet } from "../types";
import { ADA } from "../../domain/types";

const kv = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};
const wallet = (i: number): ConnectedWallet => ({ name: "t", address: DEMO_IDENTITIES[i]!.address, networkId: 0, cip30: null, signMessage: async () => ({ signature: "", key: "" }) });
const [ama, kofi, esi] = [wallet(0), wallet(1), wallet(2)];

describe("demo service enforces protocol rules", () => {
  it("only the beneficiary can claim, and only what has vested", async () => {
    let t = 1_000_000;
    const svc = new MockSlotstreamService({ kv: kv(), clock: () => t, latencyMs: 0 });
    const create = await svc.createStream(ama, { asset: ADA, amount: 100n, beneficiary: kofi.address, start: t, cliff: null, end: t + 100, cancellable: true });
    expect(create.blockers).toEqual([]);
    await create.submit();
    const st = (await svc.listMine(kofi.address)).streams.find((s) => s.total === 100n)!;
    t += 50;
    expect((await svc.claim(esi, st, 10n)).blockers[0]).toMatch(/Only the beneficiary/);
    expect((await svc.claim(kofi, st, 51n)).blockers[0]).toMatch(/more than has vested/);
    const ok = await svc.claim(kofi, st, 50n);
    expect(ok.blockers).toEqual([]);
    await ok.submit();
    expect((await svc.getStream(st.id))!.claimed).toBe(50n);
  });

  it("a milestone can't be approved twice or by the payee", async () => {
    const svc = new MockSlotstreamService({ kv: kv(), latencyMs: 0 });
    const e = (await svc.listMine(ama.address)).escrows[0]!;
    expect((await svc.approveMilestone(kofi, e, 1)).blockers[0]).toMatch(/Only the client/);
    expect((await svc.approveMilestone(ama, e, 0)).blockers[0]).toMatch(/already been released/);
    const tx = await svc.approveMilestone(ama, e, 1);
    await tx.submit();
    expect((await svc.getEscrow(e.id))!.milestones[1]!.released).toBe(true);
  });

  it("allocations need the attestor, respect the cap and close at the deadline", async () => {
    let t = Date.now();
    const svc = new MockSlotstreamService({ kv: kv(), clock: () => t, latencyMs: 0 });
    const c = (await svc.listCampaigns())[0]!;
    const sub = { id: "s", campaignId: c.id, link: "https://x.com/a", payoutAddress: esi.address, submittedAt: 0, views: 1, status: "verified" as const };
    expect((await svc.allocate(esi, c, [{ submission: sub, amount: 1n }])).blockers[0]).toMatch(/attestor/);
    expect((await svc.allocate(ama, c, [{ submission: sub, amount: c.cap + 1n }])).blockers[0]).toMatch(/cap/);
    t = c.deadline + 1;
    expect((await svc.allocate(ama, c, [{ submission: sub, amount: 1n }])).blockers[0]).toMatch(/deadline/);
    expect((await svc.reclaim(ama, c)).blockers).toEqual([]);
  });

  it("splits payouts exactly", () => {
    const parts = splitAmounts(101n, [{ address: "a", shareBps: 5000 }, { address: "b", shareBps: 5000 }]);
    expect(parts.map(([, x]) => x)).toEqual([51n, 50n]);
  });
});
