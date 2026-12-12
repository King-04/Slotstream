//// Test fixtures for the Slotstream validators. Not used on-chain.

use aiken/interval
use cardano/address.{Address, from_script, from_verification_key}
use cardano/assets.{Assets, add, from_lovelace}
use cardano/transaction.{
  Datum, InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
  placeholder,
}
use helpers.{mock_settings_input, test_settings_policy, test_settings_token_name}
use slotstream/common.{Asset, Protocol}

pub const client_pkh = #"c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1c1"

pub const payee_pkh = #"b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2"

pub const creator_pkh = #"e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3e3"

pub const creator2_pkh = #"e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4e4"

pub const fee_pkh = #"fefefefefefefefefefefefefefefefefefefefefefefefefefefefe"

pub const vesting_hash = #"22de5b9b3db7c2e9f7cef943d5c8a6e667193114328c9676276a8bb1"

pub const script_hash = #"5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c"

pub const ada = Asset { policy: "", name: "" }

pub fn protocol(bps: Int) -> Protocol {
  Protocol {
    fee_pkh,
    fee_bps: bps,
    settings_policy: test_settings_policy,
    settings_token_name: test_settings_token_name,
  }
}

pub fn key(pkh: ByteArray) -> Address {
  from_verification_key(pkh)
}

pub fn script_addr() -> Address {
  from_script(script_hash)
}

pub fn seed() -> OutputReference {
  OutputReference {
    transaction_id: #"abababababababababababababababababababababababababababababababab",
    output_index: 3,
  }
}

pub fn ref(i: Int) -> OutputReference {
  OutputReference {
    transaction_id: #"cdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd",
    output_index: i,
  }
}

pub fn out(address: Address, value: Assets, datum: Datum) -> Output {
  Output { address, value, datum, reference_script: None }
}

pub fn input(r: OutputReference, o: Output) -> Input {
  Input { output_reference: r, output: o }
}

pub fn wallet_input(r: OutputReference, pkh: ByteArray) -> Input {
  input(r, out(key(pkh), from_lovelace(50_000_000_000), NoDatum))
}

pub fn with_token(v: Assets, name: ByteArray) -> Assets {
  add(v, script_hash, name, 1)
}

pub fn inline(d: Data) -> Datum {
  InlineDatum(d)
}

pub fn fee_out(lovelace: Int) -> Output {
  out(key(fee_pkh), from_lovelace(lovelace), NoDatum)
}

/// A transaction with the Settings reference input attached.
pub fn tx(
  inputs: List<Input>,
  outputs: List<Output>,
  mint: Assets,
  signers: List<ByteArray>,
  paused: Bool,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: inputs,
    outputs: outputs,
    mint: mint,
    extra_signatories: signers,
    reference_inputs: [mock_settings_input(paused)],
  }
}

pub fn between(t: Transaction, from: Int, until: Int) -> Transaction {
  Transaction { ..t, validity_range: interval.between(from, until) }
}
