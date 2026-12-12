# Slotstream overview

Slotstream is a payouts protocol for people paid in crypto: freelancers,
contributors and short-form video "clippers". It has three products.

| Product | What it does | On-chain logic |
|---|---|---|
| Stream | Funds unlock to one beneficiary every slot between a start and an end date | ContractsLibrary linear vesting (unchanged, unparameterised) |
| Escrow | A client locks a job's budget; each milestone is paid on approval, or automatically after its date | `escrow` multivalidator |
| Campaign | A brand locks a budget; an attestor approves payouts per verified post, paid directly or as new vesting streams | `campaign` multivalidator, paying into ContractsLibrary vesting |

## Shared parameters

Both Slotstream validators take a `Protocol` parameter
(`on-chain/lib/slotstream/common.ak`):

| Field | Meaning |
|---|---|
| `fee_pkh` | Payment key hash that receives protocol fees |
| `fee_bps` | Fee in basis points of the amount locked; capped at 1,000 (10%) |
| `settings_policy`, `settings_token_name` | The ContractsLibrary Settings instance read as a reference input |

`campaign` also takes `vesting_hash`, the script hash of the ContractsLibrary
linear-vesting validator, so it can check vested payouts go to that script.

Applying different parameters gives different script hashes, so each
deployment's fee and Settings instance are fixed in its addresses. The values
used on preprod are in `blueprint/deployment.json`.

## Multivalidators and state tokens

`escrow` and `campaign` are each one script that is both a minting policy and a
spending validator. A position is a UTxO at the script address holding exactly
one **state token** of that script's own policy. Because the policy id equals
the script hash, the policy can check where its token goes without a circular
parameter.

The token name is the first 28 bytes of the seed transaction hash followed by
the seed output index (`u32be(index * 256)`). The seed must be spent in the
creating transaction, so every name is minted at most once (one-shot).

Only the state token, the position's asset and ADA may sit in a position's
value ("clean value"), so nobody can grief a position with token dust that
would make it too large to spend.

## Pause switch (ContractsLibrary Settings)

Creating an escrow, creating a campaign, approving or auto-releasing a
milestone, topping up a campaign and allocating campaign payouts all read the Settings UTxO as a
reference input and fail while `pause_protocol` is `True`. Exits stay open
while paused: a two-party escrow cancel and a campaign owner's reclaim after
the deadline do not check the flag, so a pause can never trap funds.

## Protocol fee and revenue

| Product | Rate | When | Enforced by |
|---|---|---|---|
| Escrow | 50 bps | on the total locked at creation | `escrow` mint |
| Campaign | 100 bps | on the budget at creation and on each top-up | `campaign` mint and `TopUp` |
| Stream | 50 bps | on the amount locked | the Slotstream app and off-chain builder |

`fee_for(amount, bps) = ceil(amount * bps / 10000)`, paid in the position's
asset to an output at `fee_pkh`. Streams use the unmodified ContractsLibrary
vesting validator, which runs no Slotstream code, so the stream fee is a
convention of the official clients rather than an on-chain rule.
