# Protocol specification

This folder holds the **specification** of Slotstream: what the protocol does
and why it is safe, written as plain Markdown for people to read. Nothing in it
is executed or built.

Use it to design a change before writing validators, and to review changes
against: if the code and the spec disagree, one of them is wrong.

## Conventions

- One document per feature. Each describes **actors**, **assets**,
  **validators** (parameters, datum, redeemer, rules), **transactions** and the
  **invariants** the protocol keeps.
- A change to a validator updates its spec in the same change.

## Documents

- [`overview.md`](overview.md): the three products, shared parameters, the
  pause switch and the protocol fee.
- [`streams.md`](streams.md): token streams on ContractsLibrary linear vesting.
- [`escrow.md`](escrow.md): milestone escrow (`on-chain/validators/escrow.ak`).
- [`campaign.md`](campaign.md): clipping-campaign budget pools
  (`on-chain/validators/campaign.ak`).
