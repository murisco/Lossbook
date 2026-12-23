import assert from "node:assert/strict";
import test from "node:test";
import {
  WalletError,
  fundWithFriendbot,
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

const jsonRes = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

test("fundWithFriendbot funds an unfunded testnet account via proxy", async () => {
  const calls = [];
  const fakeFetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes("horizon-testnet")) return jsonRes(404, {});
    return jsonRes(200, { hash: "abc123" });
  };
  const out = await fundWithFriendbot(AGENT, fakeFetch, () => 1_000_000);
  assert.equal(out.status, "funded");
  assert.equal(out.hash, "abc123");
  assert.ok(calls[1].startsWith("https://friendbot.stellar.org/?addr="));
  // Cooldown: immediate repeat is refused without another Friendbot call.
  await assert.rejects(() => fundWithFriendbot(AGENT, fakeFetch, () => 1_001_000), /Wait a minute/);
});

test("fundWithFriendbot reports already-funded instead of re-funding", async () => {
  const other = "GDOQR27Q3H7AQ46PWCBPMIFA7ULWFPXWC55KBQV3RX6OT2NZMO2RNZJP";
  const fakeFetch = async () =>
    jsonRes(200, { balances: [{ asset_type: "native", balance: "9999.5" }] });
  const out = await fundWithFriendbot(other, fakeFetch, () => 2_000_000);
  assert.equal(out.status, "already-funded");
  assert.equal(out.balanceXlm, "9999.5");
});

test("fundWithFriendbot rejects bad addresses and surfaces Friendbot errors", async () => {
  await assert.rejects(() => fundWithFriendbot("hello", async () => jsonRes(200, {})), WalletError);
  const failing = async (url) =>
    String(url).includes("horizon-testnet") ? jsonRes(404, {}) : jsonRes(429, {});
  const fresh = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
  await assert.rejects(() => fundWithFriendbot(fresh, failing, () => 3_000_000), /rate limit/);
});
