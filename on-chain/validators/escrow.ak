//// Milestone escrow (spec/escrow.md).
////
//// A client locks a project's whole budget up front; each milestone the
//// client approves pays out to the payee at once. A milestone with an
//// auto-release date can be released by anyone after that date, so a client
//// who goes silent cannot hold the payee's money hostage. Cancelling needs
//// both parties. The script is both the state-token policy and the spending
//// validator (see lib/slotstream/common.ak).

use aiken/collection/list
use aiken/interval.{is_entirely_after}
use cardano/address.{Address, Script}
use cardano/assets.{PolicyId, from_asset, from_lovelace, merge, negate}
use cardano/transaction.{
  InlineDatum, NoDatum, Output, OutputReference, Transaction, find_input,
}
use slotstream/fixtures as f
use slotstream/common
use slotstream/common.{
  Asset, Protocol, amount_of, clean_value, continuing_output, fee_paid, key_of,
  max_fee_bps, mints_exactly, only_burns, paused, signed_by,
  single_script_input, state_token, state_token_name,
}

pub type Milestone {
  amount: Int,
  auto_release: Option<Int>,
  released: Bool,
}

pub type EscrowDatum {
  client: Address,
  payee: Address,
  asset: Asset,
  milestones: List<Milestone>,
}

pub type EscrowMint {
  Create { seed: OutputReference }
  Close
}

pub type EscrowAction {
  Approve { index: Int }
  AutoRelease { index: Int }
  Cancel
}

pub const max_milestones = 20

pub fn unreleased(milestones: List<Milestone>) -> Int {
  list.foldl(
    milestones,
    0,
    fn(m, acc) {
      if m.released {
        acc
      } else {
        acc + m.amount
      }
    },
  )
}

pub fn well_formed(d: EscrowDatum) -> Bool {
  let n = list.length(d.milestones)
  n > 0 && n <= max_milestones && list.all(
    d.milestones,
    fn(m) { m.amount > 0 && !m.released },
  ) && key_of(d.client) != None && key_of(d.payee) != None && d.client.payment_credential != d.payee.payment_credential
}

/// Mark milestone `index` released; fails if missing or already released.
pub fn release(milestones: List<Milestone>, index: Int) -> List<Milestone> {
  expect Some(m) = list.at(milestones, index)
  expect !m.released
  list.indexed_map(
    milestones,
    fn(i, x) {
      if i == index {
        Milestone { ..x, released: True }
      } else {
        x
      }
    },
  )
}

fn pays(outputs: List<Output>, to: Address, asset: Asset, amount: Int) -> Bool {
  list.any(outputs, fn(o) { o.address == to && amount_of(o.value, asset) >= amount })
}

validator escrow(protocol: Protocol) {
  mint(redeemer: EscrowMint, policy: PolicyId, tx: Transaction) {
    when redeemer is {
      Create { seed } -> {
        expect protocol.fee_bps >= 0 && protocol.fee_bps <= max_fee_bps
        expect !paused(tx, protocol)
        // One-shot: the seed is spent, so the name can never be minted again.
        expect Some(_) = find_input(tx.inputs, seed)
        let name = state_token_name(seed, 0)
        expect mints_exactly(tx, policy, name, 1)
        expect Some(out) = continuing_output(tx.outputs, policy, name)
        expect InlineDatum(raw) = out.datum
        expect d: EscrowDatum = raw
        let total = unreleased(d.milestones)
        and {
          well_formed(d),
          amount_of(out.value, d.asset) >= total,
          clean_value(out.value, d.asset, policy),
          fee_paid(tx.outputs, protocol, d.asset, total),
        }
      }
      // Burning is only reachable through a spend of the position, which
      // checks the final release or the two-party cancel.
      Close -> only_burns(tx, policy)
    }
  }

  spend(
    datum: Option<EscrowDatum>,
    action: EscrowAction,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(d) = datum
    expect Some(own) = find_input(tx.inputs, own_ref)
    expect Script(policy) = own.output.address.payment_credential
    expect Some(token) = state_token(own.output.value, policy)
    expect single_script_input(tx.inputs, policy)
    when action is {
      Cancel -> and {
          signed_by(tx, d.client),
          signed_by(tx, d.payee),
          mints_exactly(tx, policy, token, -1),
        }
      Approve { index } -> {
        expect signed_by(tx, d.client)
        expect !paused(tx, protocol)
        settle(d, index, own.output, policy, token, tx)
      }
      AutoRelease { index } -> {
        expect !paused(tx, protocol)
        expect Some(m) = list.at(d.milestones, index)
        expect Some(at) = m.auto_release
        expect is_entirely_after(tx.validity_range, at)
        settle(d, index, own.output, policy, token, tx)
      }
    }
  }

  else(_) {
    fail
  }
}

/// Pay milestone `index` to the payee, then either continue the escrow with
/// the rest or, if nothing is left, burn the state token.
fn settle(
  d: EscrowDatum,
  index: Int,
  own: Output,
  policy: PolicyId,
  token: ByteArray,
  tx: Transaction,
) -> Bool {
  expect Some(m) = list.at(d.milestones, index)
  let milestones = release(d.milestones, index)
  let remaining = unreleased(milestones)
  expect pays(tx.outputs, d.payee, d.asset, m.amount)
  if remaining == 0 {
    mints_exactly(tx, policy, token, -1)
  } else {
    expect Some(out) = continuing_output(tx.outputs, policy, token)
    expect InlineDatum(raw) = out.datum
    expect next: EscrowDatum = raw
    and {
      out.address == own.address,
      next == EscrowDatum { ..d, milestones },
      amount_of(out.value, d.asset) >= remaining,
      clean_value(out.value, d.asset, policy),
    }
  }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------


const t_name = state_token_name(f.seed(), 0)

fn t_datum(released0: Bool) -> EscrowDatum {
  EscrowDatum {
    client: f.key(f.client_pkh),
    payee: f.key(f.payee_pkh),
    asset: f.ada,
    milestones: [
      Milestone { amount: 1_000_000_000, auto_release: None, released: released0 },
      Milestone { amount: 2_000_000_000, auto_release: Some(5_000), released: False },
    ],
  }
}

fn t_position(d: EscrowDatum, lovelace: Int) -> Output {
  f.out(f.script_addr(), f.with_token(from_lovelace(lovelace), t_name), f.inline(d))
}

fn create_tx(position: Output, fee: Int, paused: Bool) -> Transaction {
  f.tx(
    [f.wallet_input(f.seed(), f.client_pkh)],
    [position, f.fee_out(fee)],
    from_asset(f.script_hash, t_name, 1),
    [],
    paused,
  )
}

fn run_create(t: Transaction) -> Bool {
  escrow.mint(f.protocol(50), Create { seed: f.seed() }, f.script_hash, t)
}

test create_ok() {
  // 3,000 ADA escrowed, 0.5% fee = 15 ADA
  run_create(create_tx(t_position(t_datum(False), 3_000_000_000), 15_000_000, False))
}

test create_fails_without_fee() fail {
  run_create(create_tx(t_position(t_datum(False), 3_000_000_000), 14_999_999, False))
}

test create_fails_when_paused() fail {
  run_create(create_tx(t_position(t_datum(False), 3_000_000_000), 15_000_000, True))
}

test create_fails_underfunded() fail {
  run_create(create_tx(t_position(t_datum(False), 2_999_999_999), 15_000_000, False))
}

test create_fails_with_prereleased_milestone() fail {
  run_create(create_tx(t_position(t_datum(True), 3_000_000_000), 15_000_000, False))
}

test create_fails_without_seed() fail {
  let t = create_tx(t_position(t_datum(False), 3_000_000_000), 15_000_000, False)
  run_create(Transaction { ..t, inputs: [f.wallet_input(f.ref(7), f.client_pkh)] })
}

test create_fails_with_token_dust() fail {
  let dusty =
    f.out(
      f.script_addr(),
      f.with_token(from_lovelace(3_000_000_000), t_name)
        |> assets.add(#"0123456789abcdef0123456789abcdef0123456789abcdef01234567", "x", 1),
      f.inline(t_datum(False)),
    )
  run_create(create_tx(dusty, 15_000_000, False))
}

// Spending -----------------------------------------------------------------

fn spend_tx(outputs: List<Output>, mint: assets.Assets, signers: List<ByteArray>) -> Transaction {
  f.tx(
    [f.input(f.ref(0), t_position(t_datum(False), 3_000_000_000))],
    outputs,
    mint,
    signers,
    False,
  )
}

fn payout(lovelace: Int) -> Output {
  f.out(f.key(f.payee_pkh), from_lovelace(lovelace), NoDatum)
}

fn next_position(milestones_released: List<Bool>, lovelace: Int) -> Output {
  let d = t_datum(False)
  let ms =
    list.indexed_map(
      d.milestones,
      fn(i, m) {
        expect Some(r) = list.at(milestones_released, i)
        Milestone { ..m, released: r }
      },
    )
  t_position(EscrowDatum { ..d, milestones: ms }, lovelace)
}

fn run_spend(action: EscrowAction, t: Transaction) -> Bool {
  escrow.spend(f.protocol(50), Some(t_datum(False)), action, f.ref(0), t)
}

test approve_ok() {
  run_spend(
    Approve(0),
    spend_tx(
      [payout(1_000_000_000), next_position([True, False], 2_000_000_000)],
      assets.zero,
      [f.client_pkh],
    ),
  )
}

test approve_fails_without_client_signature() fail {
  run_spend(
    Approve(0),
    spend_tx(
      [payout(1_000_000_000), next_position([True, False], 2_000_000_000)],
      assets.zero,
      [f.payee_pkh],
    ),
  )
}

test approve_fails_when_payout_short() fail {
  run_spend(
    Approve(0),
    spend_tx(
      [payout(999_999_999), next_position([True, False], 2_000_000_000)],
      assets.zero,
      [f.client_pkh],
    ),
  )
}

test approve_fails_when_continuation_drained() fail {
  run_spend(
    Approve(0),
    spend_tx(
      [payout(1_000_000_000), next_position([True, False], 1_999_999_999)],
      assets.zero,
      [f.client_pkh],
    ),
  )
}

test approve_fails_when_datum_not_updated() fail {
  run_spend(
    Approve(0),
    spend_tx(
      [payout(1_000_000_000), next_position([False, False], 2_000_000_000)],
      assets.zero,
      [f.client_pkh],
    ),
  )
}

test approve_fails_when_payee_swapped() fail {
  let d = t_datum(False)
  let ms = release(d.milestones, 0)
  let hijacked =
    t_position(EscrowDatum { ..d, payee: f.key(f.client_pkh), milestones: ms }, 2_000_000_000)
  run_spend(
    Approve(0),
    spend_tx([payout(1_000_000_000), hijacked], assets.zero, [f.client_pkh]),
  )
}

test approve_fails_twice() fail {
  escrow.spend(
    f.protocol(50),
    Some(t_datum(True)),
    Approve(0),
    f.ref(0),
    spend_tx([payout(1_000_000_000)], assets.zero, [f.client_pkh]),
  )
}

test approve_last_burns_token() {
  escrow.spend(
    f.protocol(50),
    Some(t_datum(True)),
    Approve(1),
    f.ref(0),
    f.tx(
      [f.input(f.ref(0), t_position(t_datum(True), 2_000_000_000))],
      [f.out(f.key(f.payee_pkh), from_lovelace(2_000_000_000), NoDatum)],
      from_asset(f.script_hash, t_name, -1),
      [f.client_pkh],
      False,
    ),
  )
}

test approve_last_fails_without_burn() fail {
  escrow.spend(
    f.protocol(50),
    Some(t_datum(True)),
    Approve(1),
    f.ref(0),
    f.tx(
      [f.input(f.ref(0), t_position(t_datum(True), 2_000_000_000))],
      [f.out(f.key(f.payee_pkh), from_lovelace(2_000_000_000), NoDatum)],
      assets.zero,
      [f.client_pkh],
      False,
    ),
  )
}

test auto_release_after_date_ok() {
  run_spend(
    AutoRelease(1),
    f.between(
      spend_tx(
        [payout(2_000_000_000), next_position([False, True], 1_000_000_000)],
        assets.zero,
        [],
      ),
      5_001,
      9_000,
    ),
  )
}

test auto_release_before_date_fails() fail {
  run_spend(
    AutoRelease(1),
    f.between(
      spend_tx(
        [payout(2_000_000_000), next_position([False, True], 1_000_000_000)],
        assets.zero,
        [],
      ),
      4_000,
      9_000,
    ),
  )
}

test auto_release_without_date_fails() fail {
  run_spend(
    AutoRelease(0),
    f.between(
      spend_tx(
        [payout(1_000_000_000), next_position([True, False], 2_000_000_000)],
        assets.zero,
        [],
      ),
      5_001,
      9_000,
    ),
  )
}

test cancel_needs_both() {
  run_spend(
    Cancel,
    spend_tx([], from_asset(f.script_hash, t_name, -1), [f.client_pkh, f.payee_pkh]),
  )
}

test cancel_fails_with_one_signature() fail {
  run_spend(Cancel, spend_tx([], from_asset(f.script_hash, t_name, -1), [f.client_pkh]))
}

test double_satisfaction_blocked() fail {
  // Two escrow positions spent together could share one payout output.
  let t =
    spend_tx(
      [payout(1_000_000_000), next_position([True, False], 2_000_000_000)],
      assets.zero,
      [f.client_pkh],
    )
  run_spend(
    Approve(0),
    Transaction {
      ..t,
      inputs: [f.input(f.ref(1), t_position(t_datum(False), 3_000_000_000)), ..t.inputs],
    },
  )
}

test fee_rounds_up() {
  and {
    common.fee_for(1, 50) == 1,
    common.fee_for(10_000, 50) == 50,
    common.fee_for(10_001, 50) == 51,
    common.fee_for(0, 50) == 0,
  }
}

test unused_merge_negate() {
  // keeps imports exercised in both directions of value maths
  merge(from_lovelace(1), negate(from_lovelace(1))) == assets.zero
}
