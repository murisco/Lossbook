import assert from "node:assert/strict";
import test from "node:test";
import {
  WalletError,
  parseAmountToStroops,
  stroopsToXlm,
  submitSignedXdr,
  validateAddress,
} from "../../dashboard/wallet.ts";

const AGENT = "GDH2636GEZKFSOU6MRDLTVE6DY3DE5NOMCGQT4X7OREZ5AS3YESQMRJF";

test("validateAddress accepts G... and rejects junk/contracts", () => {
  assert.equal(validateAddress(AGENT), AGENT);
  for (const bad of ["", "hello", "CBUURFXOXQDRN5TMCSCYN3RY53DDBGQXXB6MOGSQXSEWXQCKAFPJCFOF", 42, null]) {
    assert.throws(() => validateAddress(bad), WalletError);
  }
});

test("parseAmountToStroops converts exactly and enforces demo cap", () => {
  assert.equal(parseAmountToStroops("1"), 10_000_000n);
  assert.equal(parseAmountToStroops("0.0000001"), 1n);
  assert.equal(parseAmountToStroops("12.5"), 125_000_000n);
  assert.equal(parseAmountToStroops(2.25), 22_500_000n);
  assert.equal(parseAmountToStroops("1000"), 10_000_000_000n);
  for (const bad of ["0", "-5", "1.00000001", "abc", "", "1000.1", "1e3", null]) {
    assert.throws(() => parseAmountToStroops(bad), WalletError, String(bad));
  }
});

test("stroopsToXlm formats without floats", () => {
  assert.equal(stroopsToXlm(1_000_000_000n), "100");
  assert.equal(stroopsToXlm(125_000_000n), "12.5");
  assert.equal(stroopsToXlm(1n), "0.0000001");
});

test("submitSignedXdr rejects garbage before any network call", async () => {
  await assert.rejects(() => submitSignedXdr("not-xdr"), WalletError);
  await assert.rejects(() => submitSignedXdr(""), WalletError);
  await assert.rejects(() => submitSignedXdr(null), WalletError);
});
