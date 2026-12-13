import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BrowserWallet } from "@meshsdk/core";
import { config } from "../config/env";
import { runtime } from "../services";
import type { ConnectedWallet } from "../services/types";
import { demoById, type DemoIdentity } from "../services/mock/demoIdentities";
import { storage } from "../lib/storage";

// Wallet connection over CIP-30 (Mesh BrowserWallet). The app never handles
// keys: it reads the change address and network, and hands unsigned
// transactions to the wallet. Only the wallet's *name* is remembered
// between visits, to offer a reconnect.

const LAST_WALLET_KEY = "slotstream.lastWallet";
const ACCOUNT_POLL_MS = 4_000;

export type InstalledWallet = { id: string; name: string; icon: string };

type WalletState = {
  wallet: ConnectedWallet | null;
  connecting: boolean;
  error: string | null;
  installed: InstalledWallet[];
  connect(id: string): Promise<void>;
  connectDemo(identity: DemoIdentity): void;
  disconnect(): void;
  wrongNetwork: boolean;
};

const Ctx = createContext<WalletState | null>(null);

const safeIcon = (icon: string | undefined) => (icon && /^data:image\/(png|svg\+xml|jpeg|webp|gif);/i.test(icon) ? icon : "");

function listInstalled(): InstalledWallet[] {
  try {
    // Some extensions inject more than one CIP-30 entry under the same name,
    // so the picker would list it twice. Keep the first of each name.
    const seen = new Set<string>();
    return BrowserWallet.getInstalledWallets()
      .map((w) => ({ id: w.id, name: w.name, icon: safeIcon(w.icon) }))
      .filter((w) => {
        const key = w.name.trim().toLowerCase();
        if (key === "" || seen.has(key)) return false;
        seen.add(key);
        return true;
      });
  } catch {
    return [];
  }
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const [wallet, setWallet] = useState<ConnectedWallet | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [installed, setInstalled] = useState<InstalledWallet[]>(listInstalled);
  const pollRef = useRef<number | null>(null);

  // Extensions inject window.cardano after load; look again briefly.
  useEffect(() => {
    const t = [300, 1000, 2500].map((ms) => window.setTimeout(() => setInstalled(listInstalled()), ms));
    return () => t.forEach(clearTimeout);
  }, []);

  const stopPoll = () => {
    if (pollRef.current !== null) window.clearInterval(pollRef.current);
    pollRef.current = null;
  };

  const disconnect = useCallback(() => {
    stopPoll();
    setWallet(null);
    try {
      storage.removeItem(LAST_WALLET_KEY);
    } catch {
      /* storage disabled */
    }
  }, []);

  const connect = useCallback(async (id: string) => {
    setConnecting(true);
    setError(null);
    try {
      const w = await BrowserWallet.enable(id);
      const [address, networkId] = await Promise.all([w.getChangeAddress(), w.getNetworkId()]);
      const meta = listInstalled().find((x) => x.id === id);
      const connected: ConnectedWallet = {
        name: meta?.name ?? id,
        icon: meta?.icon,
        address,
        networkId,
        cip30: w,
        signMessage: async (payload) => {
          const sig = await w.signData(payload, address);
          return { signature: sig.signature, key: sig.key };
        },
      };
      setWallet(connected);
      storage.setItem(LAST_WALLET_KEY, id);
      // CIP-30 has no account-change event: poll, so the app never acts for
      // an account the user has switched away from.
      stopPoll();
      pollRef.current = window.setInterval(async () => {
        try {
          const [a, n] = await Promise.all([w.getChangeAddress(), w.getNetworkId()]);
          setWallet((cur) => (cur && cur.cip30 === w && (cur.address !== a || cur.networkId !== n) ? { ...cur, address: a, networkId: n } : cur));
        } catch {
          stopPoll();
          setWallet((cur) => (cur?.cip30 === w ? null : cur));
        }
      }, ACCOUNT_POLL_MS);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/refuse|reject|declin|cancel/i.test(msg) ? "You declined the connection in your wallet." : `Couldn't connect: ${msg.slice(0, 160)}`);
      throw e;
    } finally {
      setConnecting(false);
    }
  }, []);

  const connectDemo = useCallback((identity: DemoIdentity) => {
    stopPoll();
    setError(null);
    setWallet({
      name: identity.name,
      address: identity.address,
      networkId: config.networkId,
      cip30: null,
      signMessage: async () => ({ signature: "demo", key: "demo" }),
    });
    storage.setItem(LAST_WALLET_KEY, `demo:${identity.id}`);
  }, []);

  // Offer a silent reconnect only if the wallet already trusts this site.
  useEffect(() => {
    let last: string | null = null;
    try {
      last = storage.getItem(LAST_WALLET_KEY);
    } catch {
      return;
    }
    if (!last) return;
    if (last.startsWith("demo:")) {
      const d = runtime.service.mode === "demo" ? demoById(last.slice(5)) : null;
      if (d) connectDemo(d);
      return;
    }
    const api = (window as unknown as { cardano?: Record<string, { isEnabled?: () => Promise<boolean> }> }).cardano?.[last];
    void api?.isEnabled?.().then((ok) => {
      if (ok) void connect(last!).catch(() => undefined);
    });
    return stopPoll;
  }, [connect, connectDemo]);

  const value = useMemo<WalletState>(
    () => ({ wallet, connecting, error, installed, connect, connectDemo, disconnect, wrongNetwork: !!wallet && wallet.networkId !== config.networkId }),
    [wallet, connecting, error, installed, connect, connectDemo, disconnect],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useWallet() {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWallet outside WalletProvider");
  return v;
}
