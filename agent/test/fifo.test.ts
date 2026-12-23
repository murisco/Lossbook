import assert from "node:assert/strict";
import test from "node:test";
import { applyHarvest, evaluateHarvest, unrealised } from "../src/fifo.ts";
import { seedState, taxCsv } from "../src/store.ts";
import type { PriceQuote } from "../src/types.ts";

const quote = (priceUsd: number): PriceQuote => ({
  asset: "XLM",
  priceUsd,
  source: "test",
  fetchedAt: "2026-12-23T00:00:00Z",
});

test("harvests FIFO lot down beyond threshold when benefit beats cost", () => {
  const { lots, policy } = seedState();
  const d = evaluateHarvest(lots, policy, quote(0.3), new Date("2026-12-23"));
  assert.equal(d.action, "harvest");
  assert.equal(d.amount, 1000); // cap reached on first FIFO lot
  assert.equal(d.lotsConsumed[0].lotId, "lot-001");
  assert.ok(Math.abs(d.realisedLossUsd - 120) < 1e-9);
  assert.equal(d.newLot?.costPerUnitUsd, 0.3);
});

test("applyHarvest keeps position with new cost basis", () => {
  const { lots, policy } = seedState();
  const d = evaluateHarvest(lots, policy, quote(0.3), new Date("2026-12-23"));
  const next = applyHarvest(lots, d);
  const total = next.reduce((s, l) => s + l.amount, 0);
  assert.equal(total, 1500); // coin kept
  assert.ok(next.some((l) => l.costPerUnitUsd === 0.3));
  assert.ok(next.some((l) => l.id === "lot-002"));
});

test("skips when price is above threshold", () => {
  const { lots, policy } = seedState();
  const d = evaluateHarvest(lots, policy, quote(0.4), new Date("2026-12-23"));
  assert.equal(d.action, "skip");
});

test("skips when paused or expired (capped permission enforced)", () => {
  const { lots, policy } = seedState();
  assert.equal(evaluateHarvest(lots, { ...policy, paused: true }, quote(0.3)).action, "skip");
  assert.equal(
    evaluateHarvest(lots, policy, quote(0.3), new Date("2027-06-01")).action,
    "skip",
  );
});

test("skips when estimated benefit does not beat swap cost", () => {
  const { lots, policy } = seedState();
  const d = evaluateHarvest(
    lots,
    { ...policy, taxRateBps: 10, estCostBps: 500 },
    quote(0.3),
    new Date("2026-12-23"),
  );
  assert.equal(d.action, "skip");
  assert.match(d.reason, /does not beat/);
});

test("FIFO order is never violated", () => {
  const { policy } = seedState();
  const lots = [
    { id: "cheap-first", asset: "XLM", amount: 100, costPerUnitUsd: 0.31, acquiredAt: "2026-01-01" },
    { id: "expensive-second", asset: "XLM", amount: 100, costPerUnitUsd: 0.9, acquiredAt: "2026-02-01" },
  ];
  const d = evaluateHarvest(lots, policy, quote(0.3), new Date("2026-12-23"));
  assert.equal(d.action, "skip"); // first lot not down enough; second lot untouched
});

test("unrealised PnL and tax CSV shape", () => {
  const { lots, policy } = seedState();
  const u = unrealised(lots, quote(0.3));
  assert.ok(Math.abs(u.costUsd - 610) < 1e-9);
  assert.ok(Math.abs(u.valueUsd - 450) < 1e-9);
  const csv = taxCsv({ lots, policy, runs: [] });
  assert.match(csv, /realised_loss_usd/);
});
