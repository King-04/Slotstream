# Slotstream frontend

This is the React dApp for Slotstream. It covers the dashboard, streams, milestone escrow, campaigns and the public campaign page with batch approval. It uses MUI as the main component library. Ant Design supplies DatePicker, Steps and Table, SweetAlert2 handles transaction review and results, and MeshJS 2.0.1 (the version `off-chain/` pins) handles CIP-30 wallets and transaction building.

```bash
cp .env.example .env.local      # optional: chain proxy, submissions API, fee settings
just -f frontend/Justfile dev    # from the repo root → http://localhost:5173
just -f frontend/Justfile test   # unit tests (vesting, fees, ABI round-trips, demo rules)
just -f frontend/Justfile build  # typecheck + production build into dist/
```

## Demo mode and chain mode

The app picks its data source at start-up (`src/services/index.ts`):

- **Chain mode** needs two things. The first is a deployed instance in `blueprint/deployment.json` (see `CONTRACT_ABI.md`), which the repo ships for preprod. The second is a chain endpoint: `INDEXER_URL` in the root `.env` (local Yaci devnet), or `VITE_CHAIN_API_URL`, or the keyless `/chain-api` proxy that `just frontend` serves on the app's own origin. Put a provider key in `.env.local` and `just frontend` runs the dApp against the deployed preprod validators — this is the default today.
- **Demo mode** runs when either is missing: no deployment record, or no chain endpoint configured. It enforces the same rules the validators do, keeps state in localStorage, and offers four demo identities so all three PRD flows can be clicked through. A yellow bar says so and explains why.

The repo's golden rules are kept:
- The frontend only reads `blueprint/` and the root `.env`, never the source of `on-chain/` or `off-chain/`.
- It degrades gracefully when `plutus.json` is missing.
- It exposes `build`, `test` and `clean`, plus an optional per-component `dev`.

The PRD asks for a top-level `just dev`. `AGENTS.md` forbids one, so `dev` stays per-component.

## Layout

```
src/
  domain/        types from the PRD, vesting/fee/allocation maths (bigint, mirrors the validators)
  services/
    types.ts     SlotstreamService + SubmissionsApi interfaces, PreparedTx (review → sign)
    chain/       Mesh TxBuilder implementation, ABI (datum/redeemer encodings), deployment loader
    mock/        demo-mode implementation with the same checks
    api/         submissions API client (HTTP) + local store; API_CONTRACT.md is its spec
  wallet/        CIP-30 connection (BrowserWallet), account-switch polling
  components/    SlotMeter (signature element), fields, layout
  pages/         Dashboard, New stream/escrow/campaign, Stream, Escrow, Campaign, Campaigns
```

## Security model

- **No secrets in the bundle.**
  - Every `VITE_` value is public, and `vite.config.ts` refuses to build if one looks like a Blockfrost project id, a Demeter key URL, a mnemonic or a private key.
  - Demeter puts its key in the hostname, so production needs a small proxy that injects it server-side.
  - The app never sees keys or mnemonics. The Node-only `off-chain/node` helpers are never imported.
- **Review before signing.**
  - Each transaction is built, then checked by `verify()` in `chainService.ts`: labelled outputs must go to the expected address and carry at least the expected amount, including the protocol fee to the fee address. Only then is it shown in a SweetAlert2 review.
  - A mismatch blocks signing.
  - Only one transaction can be in flight at a time.
- **Network and identity checks.**
  - Wallet network id must match `CARDANO_NETWORK`. If it doesn't, signing is disabled.
  - The account is re-read every 4 seconds, because CIP-30 has no account-change event.
  - Every address is checked for network prefix, checksum and a key-hash payment credential before it reaches a datum.
- **Untrusted chain data.** Only UTxOs that hold exactly one Slotstream state token, an inline datum that decodes strictly, and no foreign assets are shown. This matches the PRD's fake-stream and token-dust defences.
- **Untrusted API data.**
  - Submissions are re-validated: https-only links (no `javascript:`, `data:`, credentials or IP hosts) and network-checked payout addresses.
  - Payouts are recomputed client-side from views × rate, capped.
  - Owner writes are CIP-8 signed with a nonce and a timestamp.
- **Browser hardening.**
  - A strict CSP: no inline scripts in production, `connect-src` limited to the configured endpoints, `object-src 'none'`, `base-uri 'none'`.
  - `frame-ancestors 'none'` and `X-Frame-Options: DENY` (dev and preview server, plus `public/_headers` for static hosts), and a frame-busting guard in `main.tsx`.
  - `Referrer-Policy: no-referrer`.
  - User-submitted links use `rel="noopener noreferrer nofollow ugc"` and always show the real hostname.
  - SweetAlert2 never gets user text as HTML: `titleText` and `text` only, or DOM built with `textContent`.
- **Amounts.** All amounts are `bigint`, parsed from exact decimal strings and never through floats. The supply cap is enforced.
- **Dependencies.**
  - `npm audit --omit=dev` is clean. `undici` (pulled in by Mesh's Node-only utxorpc provider, not shipped to the browser) is overridden to a patched 6.x.
  - The node `crypto` polyfill isn't bundled.
  - What remains is low-severity, dev-only advisories in the polyfill plugin's tree.

## Known gaps (need the on-chain side)

- **Per-allocation cap.** The cap applies to each allocation, not cumulatively (PRD design decision; receipt tokens are P1). The UI warns the owner.
- **Escrow cancel in chain mode.** It needs both signatures, and co-signing over a shared partially signed transaction isn't wired yet. It works in demo mode.
- **P1 features.** Auto-release, agency split and top-up switch on through `deployment.json` → `features`.
- **Bundle size.** The bundle is large (about 1.5 MB gzipped), mostly from Mesh's serialisation libraries. Lazy-loading the chain service is the next optimisation.
