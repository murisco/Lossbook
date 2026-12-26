import test from "node:test"; import assert from "node:assert/strict";
import { minOut, stroops, unstroops } from "../src/vault-swap.ts";
import { seedState } from "../src/store.ts";
import { checkUserVault, upsertRegistration } from "../src/user-vaults.ts";
test("slippage floor and stroops", () => {
  assert.equal(minOut(1_000_000n, 100), 990_000n);
  assert.equal(stroops(1.5), 15_000_000n);
  assert.equal(unstroops(15_000_000n), 1.5);
});
test("user vault harvest swaps directly from vault, one tx proof", async () => {
  process.env.LOSSBOOK_LIVE_SWAP = "1"; process.env.LOSSBOOK_AGENT_SECRET = "test-only-not-a-key";
  const owner = "GDOQR27Q3H7AQ46PWCBPMIFA7ULWFPXWC55KBQV3RX6OT2NZMO2RNZJP";
  const agent = "GDH2636GEZKFSOU6MRDLTVE6DY3DE5NOMCGQT4X7OREZ5AS3YESQMRJF";
  const cid = "CAZEX3YVY2UM3ETHTVMPUQIALCAKQKH4MFYXL2IPITRDYSOABSLM7ESI";
  const st = seedState();
  const reg = upsertRegistration(st, { owner, contractId: cid, shared: false, country: "NG",
    lot: { id: "l1", asset: "XLM", amount: 10, costPerUnitUsd: 0.42, acquiredAt: "2026-09-01" } });
  let seen: unknown = null;
  const r = await checkUserVault(st, reg, {
    readVault: async () => ({ contractId: cid, balanceXlm: "110", yourDepositXlm: "10", paused: false,
      policy: { agent, maxPerHarvestXlm: "100", thresholdBps: 1000, expiry: 1999999999 } }),
    price: async () => ({ asset: "XLM", priceUsd: 0.26, source: "demo price", fetchedAt: new Date().toISOString() }),
    vaultSwap: async (a) => { seen = a; return { txHash: "vaulttx", receiptId: 3, amountInXlm: a.amountXlm,
      proceedsUsdc: 1.13, xlmReturned: 9.94, note: "direct" }; },
    recordHarvest: async () => { throw new Error("must not record separately"); },
  });
  assert.equal(r.decision.action, "harvest");
  assert.equal(r.proofTxHash, "vaulttx");
  assert.equal(r.swap?.sellTxHash, "vaulttx");
  assert.equal(r.swap?.rebuyTxHash, "vaulttx");
  assert.match(r.swap?.note ?? "", /receipt #3/);
  assert.equal((seen as { depositor: string }).depositor, owner);
  delete process.env.LOSSBOOK_LIVE_SWAP; delete process.env.LOSSBOOK_AGENT_SECRET;
});
