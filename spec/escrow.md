# Escrow

`on-chain/validators/escrow.ak`, parameter `protocol: Protocol`.

## Actors

- **Client**: locks the job budget and approves milestones.
- **Payee**: does the work and receives each milestone.

Both must be key (wallet) addresses with different payment keys.

## Datum

```
EscrowDatum {
  client: Address,
  payee: Address,
  asset: Asset,                       // ADA = { policy: "", name: "" }
  milestones: List<Milestone>,        // 1..20
}
Milestone { amount: Int, auto_release: Option<Int>, released: Bool }
```

## Mint redeemer

- `Create { seed }`: `fee_bps` within 0..1,000; not paused; `seed` is spent;
  mints exactly one state token; one output at the script carries it with an
  inline, well-formed datum (1–20 milestones, every amount > 0, none
  released, distinct key addresses), holds at least the sum of milestones,
  has a clean value, and the fee on that sum is paid.
- `Close`: only burns. Reachable only through a spend below.

## Spend redeemer

Every spend requires exactly one input from this script in the transaction
(no double satisfaction).

- `Approve { index }`: signed by the client; not paused; settles milestone
  `index`.
- `AutoRelease { index }`: anyone; not paused; the milestone has an
  `auto_release` date and the validity range lies entirely after it; settles
  milestone `index`.
- `Cancel`: signed by both client and payee; burns the state token. The two
  parties decide where the funds go. Works while paused.

**Settle** pays the payee at least the milestone amount and marks it released.
If nothing is left unreleased, the state token is burned. Otherwise one output
at the same address carries the token, a datum equal to the old one except for
that milestone's `released` flag, at least the remaining amount, and a clean
value.

## Invariants

- The payee is paid a milestone at most once.
- The client cannot take funds back alone.
- Funds leave the escrow only to the payee or with both signatures.
- Every escrow paid its fee at creation.
