import { pubKeyAddress, serializeAddressObj } from "@meshsdk/core";

// Demo identities for demo mode, so the three PRD flows can be clicked
// through without a funded wallet. Their keys are fixed filler hashes; they
// are valid testnet addresses that nobody can sign for, and they are never
// used in chain mode.

const make = (pkhByte: string, stakeByte: string) =>
  serializeAddressObj(pubKeyAddress(pkhByte.repeat(28), stakeByte.repeat(28)), 0);

export type DemoIdentity = { id: string; name: string; role: string; address: string };

export const DEMO_IDENTITIES: DemoIdentity[] = [
  { id: "ama", name: "Ama Mensah", role: "Pays: runs a clipping campaign, hires a freelancer", address: make("a1", "a2") },
  { id: "kofi", name: "Kofi Boateng", role: "Gets paid: freelancer and contractor", address: make("b1", "b2") },
  { id: "esi", name: "Esi Owusu", role: "Gets paid: clipper in Ama's campaign", address: make("c1", "c2") },
  { id: "lumen", name: "Lumen DEX", role: "Pays: vested token rewards for LPs", address: make("d1", "d2") },
];

export const demoById = (id: string) => DEMO_IDENTITIES.find((d) => d.id === id) ?? null;
export const demoByAddress = (address: string) => DEMO_IDENTITIES.find((d) => d.address === address) ?? null;
