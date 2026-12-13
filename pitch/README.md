# Pitch deck

The business-phase deck for the Cardano DevX Hackathon 2026 (judging 14 Dec 2026).
Ten slides covering the problem, the measured gap, the architecture, who pays,
the revenue model, unit economics, what is live, go-to-market, and the ask.

## Files

| File | What it is |
|---|---|
| `deck.json` | Slide order, sections, typefaces |
| `deck.css` | Shared styles and the palette |
| `slides/*.html` | One `<section>` per slide, named by slide id |

These are **deck source**, not a standalone website: each slide is a fragment
on a fixed 1920×1080 canvas, so opening one `.html` in a browser shows unstyled
markup. The rendered deck lives as a Claude Slides artifact, which exports to
PDF and PowerPoint. The paths inside `deck.json` (`project/deck.css`) are the
artifact's own layout, where these files sit under `project/`.

**Speaker notes are in the `<aside>` at the end of each slide** — one per slide,
with the argument to make out loud and the likely questions.

## Slide order

1. `cover` — Slotstream: programmable payouts on Cardano
2. `problem` — Cardano pays people by hand
3. `gap` — Cardano scores 51.3 on DeFi infrastructure
4. `solution` — One vesting core, three products
5. `who-pays` — Four buyers, one rail
6. `revenue` — The fee is in the minting policy
7. `economics` — What a working month looks like
8. `traction` — All five flows ran on preprod
9. `gtm` — Two wedges we can reach by hand
10. `roadmap` — From preprod to mainnet, and the ask

## The numbers in it

Figures that come from this repository, and are checkable:

- **Fees**: 0.5% on streams and escrow, 1% on campaigns, enforced by the minting
  policy. `create_fails_without_fee` and `top_up_fails_without_fee` in
  `on-chain/validators/` are the tests that prove a fee-skipping transaction
  does not validate.
- **86 tests passing**: 44 Aiken checks (`just -f on-chain/Justfile test`), 15
  off-chain, 27 frontend.
- **Five preprod transactions**: hashes in `blueprint/demo-transactions.json`,
  script hashes and addresses in the root [`README.md`](../README.md).

The **unit economics on slide 7 are illustrative assumptions**, not booked
revenue — the slide says so, and the speaker notes say so again. Only the fee
rates and the near-zero marginal cost come from the code. The figure worth
defending is break-even: roughly 125,000 ADA locked in a month.

The **AlphaGrowth DeFi infrastructure scores** on slide 3 (Cardano 51.3,
Ethereum 96.3, Sui 72.3, out of 100) are quoted from the alwaystrue hackathon
brief, not measured by us.
