# Slotstream contract ABI, as the frontend encodes it

The validators don't exist yet. This is what `src/services/chain/abi.ts` builds and parses. It follows the field order in the PRD's validator table (pages 6–8). **If the Aiken types end up different, tell the frontend owner or edit `abi.ts` and its tests.** Nothing else in the frontend depends on these encodings.

Notation: `Constr i [..]` is Plutus `Constr`. `Address` is the standard Aiken `Address` (payment key credential plus optional inline stake key). `Option` is `Some = Constr 0 [x]` and `None = Constr 1 []`. `Bool` is `False = Constr 0 []` and `True = Constr 1 []`. Times are POSIX milliseconds.

## Shared

```
Asset = Constr 0 [policy_id: ByteArray, asset_name: ByteArray]   -- ADA = Constr 0 [#"", #""]
```

**State token name.** It is the first 28 bytes of the seed UTxO's tx hash followed by the seed's output index as a 4-byte big-endian integer, 32 bytes in total. The creation transaction always spends the seed. `slotstream_mint` must check that, which is what makes each name unique.

For streams opened by a campaign `Allocate`, the name is `pool_tx_hash[0..28] ++ u32be(pool_index * 256 + k)` with `k = 1..n`.

## slotstream_mint (policy)

| Redeemer | Encoding |
|---|---|
| Create | `Constr 0 []` |
| Close | `Constr 1 []` |

The fee output goes to `feeAddress`. For ADA its value is `max(ceil(amount × bps / 10000), 1 ADA)`. For a native token it is `ceil(amount × bps / 10000)` of the asset. The `bps` value depends on what is being created: `stream`, `escrow` or `campaign`.

**Open issue for the validator author.** The PRD makes the policy check that the token goes to a Slotstream script, and also parameterises the scripts by the policy id. That is circular. Common fixes:
- read the script hashes from a reference input, such as the contracts-library Settings UTxO already in this repo
- let the spending validators check the token instead

## stream (spend)

```
StreamDatum = Constr 0 [payer: Address, beneficiary: Address, asset: Asset, total: Int,
                        start: Int, cliff: Option<Int>, end: Int, claimed: Int, cancellable: Bool]
Claim(amount) = Constr 0 [Int]
Cancel        = Constr 1 []
```

A claim tx has a validity lower bound of about 90 s in the past, an output to the beneficiary labelled `payout`, and either a continuing output (claimed increased) or a `Close` burn on the final claim.

## escrow (spend)

```
EscrowDatum = Constr 0 [client: Address, payee: Address, asset: Asset,
                        milestones: List<Constr 0 [amount: Int, auto_release: Option<Int>, released: Bool]>]
Approve(i)     = Constr 0 [Int]
AutoRelease(i) = Constr 1 [Int]    -- P1; enabled by deployment.features.autoRelease
Cancel         = Constr 2 []        -- both sign; not wired in chain mode yet
```

Milestone titles go in CIP-20 metadata (label 674) of the creation tx: `msg[0] = "slotstream:<label>"` and `msg[1..] = titles`.

## campaign (spend)

```
CampaignDatum = Constr 0 [owner: Address, attestor: ByteArray(pkh), asset: Asset, rate: Int,
                          cap: Int, deadline: Int, allocated: Int, vest_days: Int]
Allocate(lines) = Constr 0 [List<Constr 0 [recipient: Address, amount: Int]>]
Reclaim         = Constr 1 []
TopUp           = Constr 2 []        -- P1
```

`rate` is per 1,000 views or per post. The unit lives off-chain in the submissions API, because only the attestor's verified view count feeds the amount. Allocation outputs are labelled `alloc-k`. Each one is either a direct payment or a new stream (with a freshly minted state token) at the stream script. The pool continues with `allocated += Σ amounts`.

## blueprint/deployment.json

The deploy step writes this file next to `plutus.json`. The frontend reads the **applied** scripts from it, so it never re-applies parameters itself.

```json
{
  "network": "preprod",
  "feeAddress": "addr_test1…",
  "feeBps": { "stream": 50, "escrow": 50, "campaign": 100 },
  "scripts": {
    "mint":     { "code": "<applied cbor>", "hash": "<policy id>" },
    "stream":   { "code": "…", "hash": "…", "address": "addr_test1w…", "reference": "<txhash>#0" },
    "escrow":   { "code": "…", "hash": "…", "address": "addr_test1w…" },
    "campaign": { "code": "…", "hash": "…", "address": "addr_test1w…" }
  },
  "features": { "autoRelease": false, "split": false, "topUp": false }
}
```
