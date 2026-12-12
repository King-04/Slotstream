# Streams (ContractsLibrary linear vesting)

## Actors

- **Payer (locker)**: funds the stream.
- **Beneficiary**: receives the funds as they vest.

## Validator

The unparameterised ContractsLibrary linear-vesting validator (script hash
`22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1`), shipped
precompiled in `@contracts-library/meshjs`. Slotstream does not modify it.

Datum (`VestingDatum`), immutable for the life of the stream:

| Field | Slotstream use |
|---|---|
| `beneficiary: Credential` | the beneficiary's payment key |
| `locker: Credential` | the payer's payment key |
| `vesting: [VestedAsset{policy, name, total}]` | one asset and its total |
| `start_time`, `end_time` | linear unlock between these POSIX ms times |
| `recovery_time` | after this, the locker may take back what is left |

Redeemers: `Claim` (beneficiary takes everything vested as of the
transaction's validity lower bound; the rest stays locked under the same
datum) and `Cancel` (locker recovers the remainder after `recovery_time`).

## Transactions

- **Create**: payer sends `total` of the asset to the vesting address with an
  inline `VestingDatum`, plus the 50 bps fee output. The app sets
  `recovery_time` to 30 days after `end_time` by default.
- **Claim**: beneficiary signs; validity starts no later than now.
- **Recover**: payer signs; validity starts after `recovery_time`.

## Differences from a bespoke stream contract

- No cliff: a later `start_time` gives the same effect.
- No early cancel: once vested the funds are the beneficiary's. The payer can
  only recover what was never claimed, after the recovery date.

## Invariants

- The beneficiary can never take more than has vested.
- The payer can never take vested-but-unclaimed funds before `recovery_time`.
