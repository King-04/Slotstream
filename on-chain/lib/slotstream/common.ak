//// Shared types and checks for the Slotstream validators (escrow, campaign).
////
//// Both validators are "multivalidators": one script that is at once a
//// minting policy and a spending validator, so the state token's policy id
//// equals the script hash of the address that holds it. That lets the policy
//// check where its token goes without a circular parameter.

use aiken/collection/dict
use aiken/collection/list
use aiken/primitive/bytearray
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{AssetName, Assets, PolicyId}
use cardano/transaction.{Input, Output, OutputReference, Transaction}
use protocol_settings

/// The asset a position holds. ADA is `Asset { policy: "", name: "" }`.
pub type Asset {
  policy: PolicyId,
  name: AssetName,
}

/// Protocol parameters shared by every Slotstream validator.
pub type Protocol {
  /// Payment key hash of the address that receives protocol fees.
  fee_pkh: ByteArray,
  /// Fee in basis points (1/10,000) of the amount locked.
  fee_bps: Int,
  /// ContractsLibrary Settings instance holding `ProtocolSettings`.
  settings_policy: PolicyId,
  settings_token_name: AssetName,
}

pub const max_fee_bps = 1000

/// Quantity of `asset` in a value (lovelace for ADA).
pub fn amount_of(value: Assets, asset: Asset) -> Int {
  assets.quantity_of(value, asset.policy, asset.name)
}

/// Fee owed on `amount`, rounded up so it is always at least the rate.
pub fn fee_for(amount: Int, bps: Int) -> Int {
  ( amount * bps + 9999 ) / 10000
}

/// Some output pays at least `fee_for(amount)` of `asset` to the fee key.
pub fn fee_paid(outputs: List<Output>, p: Protocol, asset: Asset, amount: Int) -> Bool {
  let fee = fee_for(amount, p.fee_bps)
  fee == 0 || list.any(
    outputs,
    fn(o) {
      o.address.payment_credential == VerificationKey(p.fee_pkh) && amount_of(
        o.value,
        asset,
      ) >= fee
    },
  )
}

/// Reads the ContractsLibrary Settings reference input. Fails if absent.
pub fn paused(tx: Transaction, p: Protocol) -> Bool {
  protocol_settings.read(tx, p.settings_policy, p.settings_token_name).pause_protocol
}

/// 28 bytes of the seed's tx id ++ 4-byte big-endian (index * 256 + sub).
pub fn state_token_name(seed: OutputReference, sub: Int) -> AssetName {
  bytearray.take(seed.transaction_id, 28)
    |> bytearray.concat(
        bytearray.from_int_big_endian(seed.output_index * 256 + sub, 4),
      )
}

/// The policy mints exactly `name` once and nothing else.
pub fn mints_exactly(tx: Transaction, policy: PolicyId, name: AssetName, qty: Int) -> Bool {
  when dict.to_pairs(assets.tokens(tx.mint, policy)) is {
    [Pair(n, q)] -> n == name && q == qty
    _ -> False
  }
}

/// Every token of `policy` in this transaction's mint is a burn.
pub fn only_burns(tx: Transaction, policy: PolicyId) -> Bool {
  let pairs = dict.to_pairs(assets.tokens(tx.mint, policy))
  pairs != [] && list.all(pairs, fn(Pair(_, q)) { q < 0 })
}

/// The state token carried by a value: the single unit of `policy` it holds.
pub fn state_token(value: Assets, policy: PolicyId) -> Option<AssetName> {
  when dict.to_pairs(assets.tokens(value, policy)) is {
    [Pair(n, 1)] -> Some(n)
    _ -> None
  }
}

/// Only ADA, the position's asset and its state token: no token dust.
pub fn clean_value(value: Assets, asset: Asset, policy: PolicyId) -> Bool {
  list.all(
    assets.flatten(value),
    fn(entry) {
      let (pol, name, _) = entry
      pol == assets.ada_policy_id || pol == policy || pol == asset.policy && name == asset.name
    },
  )
}

pub fn script_address_of(address: Address) -> Option<ByteArray> {
  when address.payment_credential is {
    Script(h) -> Some(h)
    VerificationKey(_) -> None
  }
}

pub fn key_of(address: Address) -> Option<ByteArray> {
  when address.payment_credential is {
    VerificationKey(h) -> Some(h)
    Script(_) -> None
  }
}

/// The payment key of `address` signed the transaction.
pub fn signed_by(tx: Transaction, address: Address) -> Bool {
  when key_of(address) is {
    Some(k) -> list.has(tx.extra_signatories, k)
    None -> False
  }
}

/// Exactly one input sits at `address` (blocks double satisfaction across
/// positions of the same script in one transaction).
pub fn single_script_input(inputs: List<Input>, policy: PolicyId) -> Bool {
  list.count(
    inputs,
    fn(i) { i.output.address.payment_credential == Script(policy) },
  ) == 1
}

/// The one output that carries the state token back to the script.
pub fn continuing_output(
  outputs: List<Output>,
  policy: PolicyId,
  token: AssetName,
) -> Option<Output> {
  when
    list.filter(
      outputs,
      fn(o) { assets.quantity_of(o.value, policy, token) == 1 },
    )
  is {
    [o] ->
      if o.address.payment_credential == Script(policy) && o.reference_script == None {
        Some(o)
      } else {
        None
      }
    _ -> None
  }
}
