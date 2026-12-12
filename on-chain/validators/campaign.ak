//// Results-based campaign pool (spec/campaign.md).
////
//// A brand funds a pool and pays creators for verified results. The
//// attestor (usually the owner) approves allocations in batches before the
//// deadline; each allocation is either a direct payment or a new
//// ContractsLibrary linear-vesting position for the creator. After the
//// deadline the owner reclaims what is left. The script is both the
//// state-token policy and the spending validator.

use aiken/collection/list
use aiken/interval.{Finite, is_entirely_after, is_entirely_before}
use aiken/primitive/bytearray
use cardano/address.{Address, Script}
use cardano/address
use cardano/assets.{PolicyId, from_asset, from_lovelace}
use cardano/assets
use cardano/address.{VerificationKey}
use cardano/transaction.{
  InlineDatum, NoDatum, Output, OutputReference, Transaction, find_input,
}
use slotstream/fixtures as f
use contracts_library/vesting/types.{VestedAsset, VestingDatum}
use slotstream/common.{
  Asset, Protocol, amount_of, clean_value, continuing_output, fee_paid, key_of,
  max_fee_bps, mints_exactly, only_burns, paused, signed_by,
  single_script_input, state_token, state_token_name,
}

pub const day_ms = 86_400_000

/// Grace period after a vested payout ends before the owner (the vesting
/// "locker") may recover anything the creator never claimed.
pub const recovery_grace_ms = 2_592_000_000

pub const max_vest_days = 365

pub const max_batch = 20

pub type CampaignDatum {
  owner: Address,
  /// Payment key hash whose signature approves allocations.
  attestor: ByteArray,
  asset: Asset,
  /// Off-chain unit (per 1,000 views or per post); recorded for transparency.
  rate: Int,
  /// Most any single allocation may pay.
  cap: Int,
  deadline: Int,
  allocated: Int,
  /// 0 = pay directly; otherwise each payout vests linearly over this many days.
  vest_days: Int,
}

pub type Allocation {
  recipient: Address,
  amount: Int,
}

pub type CampaignMint {
  Create { seed: OutputReference }
  Close
}

pub type CampaignAction {
  Allocate { lines: List<Allocation> }
  Reclaim
  TopUp
}

pub fn well_formed(d: CampaignDatum) -> Bool {
  and {
    key_of(d.owner) != None,
    bytearray.length(d.attestor) == 28,
    d.rate > 0,
    d.cap > 0,
    d.allocated == 0,
    d.vest_days >= 0,
    d.vest_days <= max_vest_days,
  }
}

/// The vesting position a vested allocation must create: the creator is the
/// beneficiary, the campaign owner the locker, starting no earlier than the
/// transaction's lower bound.
pub fn is_vesting_payout(
  o: Output,
  vesting_hash: ByteArray,
  d: CampaignDatum,
  line: Allocation,
  now: Int,
) -> Bool {
  if o.address.payment_credential != Script(vesting_hash) {
    False
  } else {
    expect InlineDatum(raw) = o.datum
    expect v: VestingDatum = raw
    and {
      v.beneficiary == line.recipient.payment_credential,
      v.locker == d.owner.payment_credential,
      v.vesting == [
        VestedAsset { policy: d.asset.policy, name: d.asset.name, total: line.amount },
      ],
      v.start_time >= now,
      v.end_time == v.start_time + d.vest_days * day_ms,
      v.recovery_time == v.end_time + recovery_grace_ms,
      amount_of(o.value, d.asset) >= line.amount,
      o.reference_script == None,
    }
  }
}

fn line_paid(
  outputs: List<Output>,
  vesting_hash: ByteArray,
  d: CampaignDatum,
  line: Allocation,
  now: Int,
) -> Bool {
  if d.vest_days == 0 {
    list.any(
      outputs,
      fn(o) {
        o.address == line.recipient && amount_of(o.value, d.asset) >= line.amount
      },
    )
  } else {
    list.any(
      outputs,
      fn(o) { is_vesting_payout(o, vesting_hash, d, line, now) },
    )
  }
}

validator campaign(protocol: Protocol, vesting_hash: ByteArray) {
  mint(redeemer: CampaignMint, policy: PolicyId, tx: Transaction) {
    when redeemer is {
      Create { seed } -> {
        expect protocol.fee_bps >= 0 && protocol.fee_bps <= max_fee_bps
        expect !paused(tx, protocol)
        expect Some(_) = find_input(tx.inputs, seed)
        let name = state_token_name(seed, 0)
        expect mints_exactly(tx, policy, name, 1)
        expect Some(out) = continuing_output(tx.outputs, policy, name)
        expect InlineDatum(raw) = out.datum
        expect d: CampaignDatum = raw
        let budget = amount_of(out.value, d.asset)
        and {
          well_formed(d),
          budget > 0,
          d.cap <= budget,
          is_entirely_before(tx.validity_range, d.deadline),
          clean_value(out.value, d.asset, policy),
          fee_paid(tx.outputs, protocol, d.asset, budget),
        }
      }
      Close -> only_burns(tx, policy)
    }
  }

  spend(
    datum: Option<CampaignDatum>,
    action: CampaignAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(own) = find_input(tx.inputs, own_ref)
    expect Script(policy) = own.output.address.payment_credential
    expect Some(token) = state_token(own.output.value, policy)
    expect single_script_input(tx.inputs, policy)
    let held = amount_of(own.output.value, d.asset)
    when action is {
      Reclaim -> and {
          signed_by(tx, d.owner),
          is_entirely_after(tx.validity_range, d.deadline),
          mints_exactly(tx, policy, token, -1),
        }
      TopUp -> {
        expect signed_by(tx, d.owner)
        expect !paused(tx, protocol)
        expect is_entirely_before(tx.validity_range, d.deadline)
        expect Some(out) = continuing_output(tx.outputs, policy, token)
        expect InlineDatum(raw) = out.datum
        expect next: CampaignDatum = raw
        let added = amount_of(out.value, d.asset) - held
        and {
          added > 0,
          out.address == own.output.address,
          next == d,
          clean_value(out.value, d.asset, policy),
          fee_paid(tx.outputs, protocol, d.asset, added),
        }
      }
      Allocate { lines } -> {
        expect list.has(tx.extra_signatories, d.attestor)
        expect !paused(tx, protocol)
        expect is_entirely_before(tx.validity_range, d.deadline)
        expect Finite(now) = tx.validity_range.lower_bound.bound_type
        let n = list.length(lines)
        expect n > 0 && n <= max_batch
        // One line per recipient, so no output can satisfy two lines.
        let recipients = list.map(lines, fn(l) { l.recipient })
        expect list.length(list.unique(recipients)) == n
        expect
          list.all(
            lines,
            fn(l) {
              key_of(l.recipient) != None && l.amount > 0 && l.amount <= d.cap
            },
          )
        let total = list.foldl(lines, 0, fn(l, acc) { acc + l.amount })
        expect total <= held
        expect
          list.all(
            lines,
            fn(l) { line_paid(tx.outputs, vesting_hash, d, l, now) },
          )
        expect Some(out) = continuing_output(tx.outputs, policy, token)
        expect InlineDatum(raw) = out.datum
        expect next: CampaignDatum = raw
        and {
          out.address == own.output.address,
          next == CampaignDatum { ..d, allocated: d.allocated + total },
          amount_of(out.value, d.asset) >= held - total,
          clean_value(out.value, d.asset, policy),
        }
      }
    }
  }

  else(_) {
    fail
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const c_name = state_token_name(f.seed(), 0)

const deadline = 1_000_000

fn c_datum(vest_days: Int, allocated: Int) -> CampaignDatum {
  CampaignDatum {
    owner: f.key(f.client_pkh),
    attestor: f.client_pkh,
    asset: f.ada,
    rate: 2_000_000,
    cap: 250_000_000,
    deadline,
    allocated,
    vest_days,
  }
}

fn pool(d: CampaignDatum, lovelace: Int) -> Output {
  f.out(f.script_addr(), f.with_token(from_lovelace(lovelace), c_name), f.inline(d))
}

fn run_create(t: Transaction) -> Bool {
  campaign.mint(f.protocol(100), f.vesting_hash, Create { seed: f.seed() }, f.script_hash, t)
}

fn create_tx(d: CampaignDatum, fee: Int) -> Transaction {
  f.tx(
    [f.wallet_input(f.seed(), f.client_pkh)],
    [pool(d, 5_000_000_000), f.fee_out(fee)],
    from_asset(f.script_hash, c_name, 1),
    [],
    False,
  )
    |> f.between(100, 200)
}

test campaign_create_ok() {
  // 5,000 ADA pool, 1% fee = 50 ADA
  run_create(create_tx(c_datum(7, 0), 50_000_000))
}

test campaign_create_fails_without_fee() fail {
  run_create(create_tx(c_datum(7, 0), 49_999_999))
}

test campaign_create_fails_after_deadline() fail {
  run_create(create_tx(c_datum(7, 0), 50_000_000) |> f.between(100, deadline + 1))
}

test campaign_create_fails_with_preallocated() fail {
  run_create(create_tx(c_datum(7, 1), 50_000_000))
}

// Allocate ------------------------------------------------------------------

fn vest_out(beneficiary: ByteArray, amount: Int, start: Int, days: Int) -> Output {
  let v =
    VestingDatum {
      beneficiary: VerificationKey(beneficiary),
      locker: VerificationKey(f.client_pkh),
      vesting: [VestedAsset { policy: "", name: "", total: amount }],
      start_time: start,
      end_time: start + days * day_ms,
      recovery_time: start + days * day_ms + recovery_grace_ms,
    }
  f.out(address.from_script(f.vesting_hash), from_lovelace(amount + 2_000_000), f.inline(v))
}

fn alloc_tx(d: CampaignDatum, outputs: List<Output>, signer: ByteArray) -> Transaction {
  f.tx([f.input(f.ref(0), pool(d, 5_000_000_000))], outputs, assets.zero, [signer], False)
    |> f.between(1_000, 2_000)
}

fn run_spend(d: CampaignDatum, a: CampaignAction, t: Transaction) -> Bool {
  campaign.spend(f.protocol(100), f.vesting_hash, Some(d), a, f.ref(0), t)
}

fn line(pkh: ByteArray, amount: Int) -> Allocation {
  Allocation { recipient: f.key(pkh), amount }
}

test allocate_direct_ok() {
  let d = c_datum(0, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000), line(f.creator2_pkh, 250_000_000)]),
    alloc_tx(
      d,
      [
        pool(c_datum(0, 346_400_000), 4_653_600_000),
        f.out(f.key(f.creator_pkh), from_lovelace(96_400_000), NoDatum),
        f.out(f.key(f.creator2_pkh), from_lovelace(250_000_000), NoDatum),
      ],
      f.client_pkh,
    ),
  )
}

test allocate_vested_ok() {
  let d = c_datum(7, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000)]),
    alloc_tx(
      d,
      [pool(c_datum(7, 96_400_000), 4_903_600_000), vest_out(f.creator_pkh, 96_400_000, 1_000, 7)],
      f.client_pkh,
    ),
  )
}

test allocate_fails_vesting_to_wrong_beneficiary() fail {
  let d = c_datum(7, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000)]),
    alloc_tx(
      d,
      [pool(c_datum(7, 96_400_000), 4_903_600_000), vest_out(f.client_pkh, 96_400_000, 1_000, 7)],
      f.client_pkh,
    ),
  )
}

test allocate_fails_backdated_vesting() fail {
  let d = c_datum(7, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000)]),
    alloc_tx(
      d,
      [pool(c_datum(7, 96_400_000), 4_903_600_000), vest_out(f.creator_pkh, 96_400_000, 0, 7)],
      f.client_pkh,
    ),
  )
}

test allocate_fails_shorter_vesting() fail {
  let d = c_datum(7, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000)]),
    alloc_tx(
      d,
      [pool(c_datum(7, 96_400_000), 4_903_600_000), vest_out(f.creator_pkh, 96_400_000, 1_000, 1)],
      f.client_pkh,
    ),
  )
}

test allocate_fails_over_cap() fail {
  let d = c_datum(0, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 250_000_001)]),
    alloc_tx(
      d,
      [
        pool(c_datum(0, 250_000_001), 4_749_999_999),
        f.out(f.key(f.creator_pkh), from_lovelace(250_000_001), NoDatum),
      ],
      f.client_pkh,
    ),
  )
}

test allocate_fails_duplicate_recipient() fail {
  // Two lines to one creator could be satisfied by a single output.
  let d = c_datum(0, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 100_000_000), line(f.creator_pkh, 100_000_000)]),
    alloc_tx(
      d,
      [
        pool(c_datum(0, 200_000_000), 4_800_000_000),
        f.out(f.key(f.creator_pkh), from_lovelace(100_000_000), NoDatum),
      ],
      f.client_pkh,
    ),
  )
}

test allocate_fails_without_attestor() fail {
  let d = c_datum(0, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000)]),
    alloc_tx(
      d,
      [
        pool(c_datum(0, 96_400_000), 4_903_600_000),
        f.out(f.key(f.creator_pkh), from_lovelace(96_400_000), NoDatum),
      ],
      f.creator_pkh,
    ),
  )
}

test allocate_fails_when_pool_drained() fail {
  let d = c_datum(0, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000)]),
    alloc_tx(
      d,
      [
        pool(c_datum(0, 96_400_000), 4_000_000_000),
        f.out(f.key(f.creator_pkh), from_lovelace(96_400_000), NoDatum),
      ],
      f.client_pkh,
    ),
  )
}

test allocate_fails_when_counter_not_updated() fail {
  let d = c_datum(0, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000)]),
    alloc_tx(
      d,
      [
        pool(c_datum(0, 0), 4_903_600_000),
        f.out(f.key(f.creator_pkh), from_lovelace(96_400_000), NoDatum),
      ],
      f.client_pkh,
    ),
  )
}

test allocate_fails_after_deadline() fail {
  let d = c_datum(0, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000)]),
    alloc_tx(
      d,
      [
        pool(c_datum(0, 96_400_000), 4_903_600_000),
        f.out(f.key(f.creator_pkh), from_lovelace(96_400_000), NoDatum),
      ],
      f.client_pkh,
    )
      |> f.between(deadline - 10, deadline + 10),
  )
}

// Reclaim / top up ------------------------------------------------------------

test reclaim_after_deadline_ok() {
  let d = c_datum(0, 0)
  run_spend(
    d,
    Reclaim,
    f.tx(
      [f.input(f.ref(0), pool(d, 5_000_000_000))],
      [],
      from_asset(f.script_hash, c_name, -1),
      [f.client_pkh],
      True,
    )
      |> f.between(deadline + 1, deadline + 100),
  )
}

test reclaim_before_deadline_fails() fail {
  let d = c_datum(0, 0)
  run_spend(
    d,
    Reclaim,
    f.tx(
      [f.input(f.ref(0), pool(d, 5_000_000_000))],
      [],
      from_asset(f.script_hash, c_name, -1),
      [f.client_pkh],
      False,
    )
      |> f.between(deadline - 100, deadline + 100),
  )
}

test top_up_ok() {
  let d = c_datum(0, 0)
  run_spend(
    d,
    TopUp,
    f.tx(
      [f.input(f.ref(0), pool(d, 5_000_000_000))],
      [pool(d, 6_000_000_000), f.fee_out(10_000_000)],
      assets.zero,
      [f.client_pkh],
      False,
    )
      |> f.between(1_000, 2_000),
  )
}

test top_up_fails_without_fee() fail {
  let d = c_datum(0, 0)
  run_spend(
    d,
    TopUp,
    f.tx(
      [f.input(f.ref(0), pool(d, 5_000_000_000))],
      [pool(d, 6_000_000_000), f.fee_out(9_999_999)],
      assets.zero,
      [f.client_pkh],
      False,
    )
      |> f.between(1_000, 2_000),
  )
}

test allocate_fails_when_paused() fail {
  let d = c_datum(0, 0)
  run_spend(
    d,
    Allocate([line(f.creator_pkh, 96_400_000)]),
    f.tx(
      [f.input(f.ref(0), pool(d, 5_000_000_000))],
      [
        pool(c_datum(0, 96_400_000), 4_903_600_000),
        f.out(f.key(f.creator_pkh), from_lovelace(96_400_000), NoDatum),
      ],
      assets.zero,
      [f.client_pkh],
      True,
    )
      |> f.between(1_000, 2_000),
  )
}
