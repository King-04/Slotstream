import Swal from "sweetalert2";
import { palette } from "../theme";

// SweetAlert2 wrappers. SweetAlert2 renders `title` and `html` as HTML, so
// user-controlled strings (addresses, links, campaign titles, API errors)
// must never be passed there. Every helper here uses `titleText` / `text`,
// or builds DOM nodes with textContent — never innerHTML.

const base = {
  buttonsStyling: false,
  customClass: {
    popup: "ss-swal",
    confirmButton: "ss-swal-btn ss-swal-btn--primary",
    cancelButton: "ss-swal-btn ss-swal-btn--ghost",
    denyButton: "ss-swal-btn ss-swal-btn--danger",
  },
  reverseButtons: true,
  focusCancel: false,
  heightAuto: false,
  // A popup opened right after showPending() would otherwise inherit its spinner.
  didOpen: () => Swal.hideLoading(),
} as const;

export type ReviewRow = { label: string; value: string; mono?: boolean; emphasis?: "fee" | "total" | "warn" };

function reviewTable(rows: ReviewRow[], note?: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "ss-review";
  const dl = document.createElement("dl");
  for (const r of rows) {
    const row = document.createElement("div");
    row.className = `ss-review__row${r.emphasis ? ` ss-review__row--${r.emphasis}` : ""}`;
    const dt = document.createElement("dt");
    dt.textContent = r.label;
    const dd = document.createElement("dd");
    dd.textContent = r.value;
    if (r.mono) dd.className = "ss-mono";
    row.append(dt, dd);
    dl.append(row);
  }
  wrap.append(dl);
  if (note) {
    const p = document.createElement("p");
    p.className = "ss-review__note";
    p.textContent = note;
    wrap.append(p);
  }
  return wrap;
}

/** Ask before building/signing. Resolves true only on an explicit confirm. */
export async function confirmTx(opts: { title: string; rows: ReviewRow[]; confirm: string; note?: string; danger?: boolean }): Promise<boolean> {
  const res = await Swal.fire({
    ...base,
    titleText: opts.title,
    html: reviewTable(opts.rows, opts.note),
    showCancelButton: true,
    confirmButtonText: opts.confirm,
    cancelButtonText: "Go back",
    customClass: {
      ...base.customClass,
      confirmButton: `ss-swal-btn ${opts.danger ? "ss-swal-btn--danger" : "ss-swal-btn--primary"}`,
    },
    allowOutsideClick: false,
  });
  return res.isConfirmed;
}

/** Non-dismissable progress while the wallet signs and the tx is submitted. */
export function showPending(title: string, text: string) {
  void Swal.fire({
    ...base,
    titleText: title,
    text,
    allowOutsideClick: false,
    allowEscapeKey: false,
    showConfirmButton: false,
    didOpen: () => Swal.showLoading(),
  });
}

export async function showSubmitted(opts: { title: string; txHash: string; explorerUrl?: string; text?: string }) {
  const body = document.createElement("div");
  body.className = "ss-review";
  if (opts.text) {
    const p = document.createElement("p");
    p.textContent = opts.text;
    body.append(p);
  }
  const hash = document.createElement("p");
  hash.className = "ss-mono ss-review__hash";
  hash.textContent = opts.txHash;
  body.append(hash);
  if (opts.explorerUrl) {
    const a = document.createElement("a");
    a.href = opts.explorerUrl; // built from a validated tx hash, never user input
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = "View on explorer";
    body.append(a);
  }
  await Swal.fire({ ...base, icon: "success", iconColor: palette.flow, titleText: opts.title, html: body, confirmButtonText: "Done" });
}

export async function showError(title: string, err: unknown) {
  await Swal.fire({ ...base, icon: "error", iconColor: palette.danger, titleText: title, text: describeError(err), confirmButtonText: "Close" });
}

export async function showInfo(title: string, text: string) {
  await Swal.fire({ ...base, icon: "info", iconColor: palette.action, titleText: title, text, confirmButtonText: "OK" });
}

export function closeAlert() {
  Swal.close();
}

/** Plain-language message for wallet, build and network errors. */
export function describeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  const msg = raw.slice(0, 400); // never dump megabytes of CBOR into a dialog
  if (/user (declined|rejected)|declined to sign|refused|cancel/i.test(msg)) return "You declined the request in your wallet. Nothing was sent.";
  if (/insufficient|not enough|INSUFFICIENT_FUNDS|UTxO Balance Insufficient/i.test(msg)) return "Your wallet doesn't hold enough to cover this amount plus fees and the minimum ADA each output must carry.";
  if (/collateral/i.test(msg)) return "Your wallet has no collateral set. Enable collateral in your wallet's settings (usually 5 ADA), then try again.";
  if (/network|NETWORK_MISMATCH/i.test(msg) && /mismatch|wrong/i.test(msg)) return "Your wallet is on a different network. Switch it to the network shown at the top of the page.";
  if (/Failed to fetch|NetworkError|ECONN|timeout/i.test(msg)) return "Couldn't reach the chain service. Check your connection and try again.";
  return msg || "Something went wrong. Nothing was submitted.";
}
