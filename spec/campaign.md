# Campaign

`on-chain/validators/campaign.ak`, parameters `protocol: Protocol` and
`vesting_hash: ByteArray` (the ContractsLibrary vesting script hash).

## Actors

- **Owner** (brand): funds the budget, may top it up before the deadline and
  reclaims what is left after it.
- **Attestor**: a payment key (often the owner's) that checks submitted posts
  off-chain and signs payout batches.
- **Creators**: submit posts and receive payouts.

## Datum

```
CampaignDatum {
  owner: Address, attestor: ByteArray /* pkh */, asset: Asset,
  rate: Int, cap: Int, deadline: Int, allocated: Int, vest_days: Int,
}
Allocation { recipient: Address, amount: Int }
```

`rate` is informational for clients (pay per 1,000 views or per post);
`cap` is the most one payout may be. `vest_days` is 0 (pay directly) up to 365.

## Mint redeemer

- `Create { seed }`: as escrow, plus `allocated == 0`, a budget > 0,
  `cap <= budget`, a validity range entirely before the deadline, and the fee
  on the budget.
- `Close`: only burns; reachable through `Reclaim`.

## Spend redeemer

One input from this script per transaction.

- `Allocate { lines }`: signed by the attestor; not paused; validity entirely
  before the deadline, with a lower bound `now`; 1–20 lines with unique key
  recipients and `0 < amount <= cap`; total within the pool. Each line is paid:
  - `vest_days == 0`: directly to the recipient's address;
  - otherwise: to the ContractsLibrary vesting script with an inline
    `VestingDatum` where beneficiary is the recipient's key, locker is the
    owner's credential, the vested asset and amount match the line,
    `start >= now`, `end = start + vest_days days` and
    `recovery = end + 30 days`.

  The continuing pool output keeps the token, the datum with only `allocated`
  increased by the total, at least `held - total`, and a clean value.
- `Reclaim`: signed by the owner after the deadline; burns the state token.
  Works while paused.
- `TopUp`: signed by the owner before the deadline; the datum is unchanged;
  the pool grows by `added > 0` and the fee on `added` is paid.

## Invariants

- Only the attestor moves budget to creators, only before the deadline, and
  never more than `cap` per creator per batch.
- Vested payouts are real ContractsLibrary streams the creator can claim and,
  if unclaimed for 30 days after the end, the owner can recover.
- The owner can always recover unallocated budget after the deadline.
