# Slotstream contract ABI, as the frontend encodes it

`src/services/chain/abi.ts` builds and parses these encodings; its tests check
them against the Aiken types in `on-chain/`. The off-chain package
(`off-chain/src/slotstream.ts`) uses the same layout. The rules behind each
redeemer are in [`../spec/`](../spec/README.md).

Notation: `Constr i [..]` is Plutus `Constr`. `Address` is the standard Aiken
`Address`. `Option`: `Some = Constr 0 [x]`, `None = Constr 1 []`. `Bool`:
`False = Constr 0 []`, `True = Constr 1 []`. Times are POSIX milliseconds.

## Shared

```
Asset    = Constr 0 [policy: ByteArray, name: ByteArray]   -- ADA = Constr 0 [#"", #""]
Protocol = Constr 0 [fee_pkh, fee_bps: Int, settings_policy, settings_token_name]
OutputReference = Constr 0 [tx_hash: ByteArray, output_index: Int]
```

State token name: `seed_tx_hash[0..28] ++ u32be(seed_index * 256)`.

Mint redeemers (both validators): `Create { seed } = Constr 0 [OutputReference]`,
`Close = Constr 1 []`.

Every transaction that is gated by the pause switch carries the
ContractsLibrary Settings UTxO (`deployment.settings`) as a reference input.

## escrow (parameters: Protocol)

```
Milestone   = Constr 0 [amount: Int, auto_release: Option<Int>, released: Bool]
EscrowDatum = Constr 0 [client: Address, payee: Address, asset: Asset, milestones: List<Milestone>]
Approve(i)     = Constr 0 [Int]
AutoRelease(i) = Constr 1 [Int]
Cancel         = Constr 2 []
```

## campaign (parameters: Protocol, vesting_hash)

```
CampaignDatum = Constr 0 [owner: Address, attestor: ByteArray, asset: Asset, rate: Int,
                          cap: Int, deadline: Int, allocated: Int, vest_days: Int]
Allocation    = Constr 0 [recipient: Address, amount: Int]
Allocate(lines) = Constr 0 [List<Allocation>]
Reclaim         = Constr 1 []
TopUp           = Constr 2 []
```

## Streams: ContractsLibrary linear vesting

Built with `lockParts`, `claimParts`, `cancelParts` and `vestingDatumToData`
from `@contracts-library/meshjs` (pinned 0.2.0). `abi.ts` only decodes the
datum (`decVestingDatum`) to display streams:

```
VestingDatum = Constr 0 [beneficiary: Credential, locker: Credential,
                         vesting: List<VestedAsset>, start_time, end_time, recovery_time]
VestedAsset  = Constr 0 [policy, name, total]
```

Slotstream shows only datums with one key-credential beneficiary and locker,
one vested asset and `start < end < recovery`.
