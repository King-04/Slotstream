import { useCallback, useRef, useState } from "react";
import { closeAlert, confirmTx, showError, showPending, showSubmitted } from "../lib/alerts";
import { explorerTxUrl } from "../config/env";
import { useWallet } from "../wallet/WalletContext";
import type { ConnectedWallet, PreparedTx } from "../services/types";

/**
 * prepare → review → sign → submit, with one transaction in flight at a time
 * (double-clicks can't build two transactions spending the same UTxO).
 */
export function useTx() {
  const { wallet, wrongNetwork } = useWallet();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  const run = useCallback(
    async (opts: {
      prepare: (w: ConnectedWallet) => Promise<PreparedTx>;
      confirmLabel: string;
      doneTitle: string;
      doneText?: string;
      danger?: boolean;
      onDone?: (txHash: string, tx: PreparedTx) => void | Promise<void>;
    }): Promise<string | null> => {
      if (inFlight.current) return null;
      if (!wallet) {
        await showError("Connect a wallet first", "Use “Connect wallet” at the top right.");
        return null;
      }
      if (wrongNetwork) {
        await showError("Wrong network", "Your wallet is on a different Cardano network. Switch networks in your wallet, then try again.");
        return null;
      }
      inFlight.current = true;
      setBusy(true);
      try {
        showPending("Building transaction", "Checking the chain and your wallet…");
        const tx = await opts.prepare(wallet);
        closeAlert();
        if (tx.blockers.length) {
          await showError("This can't go through", tx.blockers.join("\n"));
          return null;
        }
        const ok = await confirmTx({ title: tx.title, rows: tx.review, confirm: opts.confirmLabel, note: tx.note, danger: opts.danger });
        if (!ok) return null;
        showPending("Waiting for your wallet", wallet.cip30 ? "Review and sign in your wallet. Then it's submitted to the chain." : "Submitting…");
        const txHash = await tx.submit();
        closeAlert();
        await opts.onDone?.(txHash, tx);
        await showSubmitted({ title: opts.doneTitle, txHash, explorerUrl: explorerTxUrl(txHash), text: opts.doneText });
        return txHash;
      } catch (e) {
        closeAlert();
        await showError(`${opts.confirmLabel} failed`, e);
        return null;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [wallet, wrongNetwork],
  );

  return { run, busy };
}
