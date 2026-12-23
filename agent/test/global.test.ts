import assert from "node:assert/strict";
import test from "node:test";
import { COUNTRY_MODES, countryMode, scheduledRebuyAt } from "../src/countries.ts";
import { applyHarvest, evaluateHarvest } from "../src/fifo.ts";
import { averageCost, chartData, explainRun, parseHoldings, simulateSamples } from "../src/insights.ts";
import { seedState, taxCsv } from "../src/store.ts";
import type { RunRecord } from "../src/types.ts";

const price = { asset: "XLM", priceUsd: 0.26, source: "test", fetchedAt: "2026-12-23T00:00:00Z" };
const lots = [{ id: "lot-1", asset: "XLM", amount: 1000, costPerUnitUsd: 0.42, acquiredAt: "2026-09-14" }];

test("country modes: NG/US/OTHER instant, GB/CA/AU delayed 31d", () => {
  for (const c of ["NG", "US", "OTHER"] as const) assert.equal(COUNTRY_MODES[c].mode, "instant");
  for (const c of ["GB", "CA", "AU"] as const) {
    assert.equal(COUNTRY_MODES[c].mode, "delayed-31d");
    assert.equal(COUNTRY_MODES[c].rebuyDelayDays, 31);
  }
  assert.equal(countryMode("xx").code, "OTHER");
  assert.equal(scheduledRebuyAt(new Date("2026-12-23T00:00:00Z"), COUNTRY_MODES.GB), "2027-01-23T00:00:00.000Z");
  assert.equal(scheduledRebuyAt(new Date(), COUNTRY_MODES.NG), null);
});

test("instant mode harvests with rebuy lot; delayed mode schedules rebuy, no lot yet", () => {
  const base = seedState().policy;
  const instant = evaluateHarvest(lots, { ...base, country: "US" }, price, new Date("2026-12-23T00:00:00Z"));
  assert.equal(instant.action, "harvest");
  assert.ok(instant.newLot);
  assert.equal(instant.scheduledRebuyAt, null);
  assert.equal(applyHarvest(lots, instant).length, 1);

  const delayed = evaluateHarvest(lots, { ...base, country: "GB" }, price, new Date("2026-12-23T00:00:00Z"));
  assert.equal(delayed.action, "harvest");
  assert.equal(delayed.newLot, null);
  assert.equal(delayed.scheduledRebuyAt, "2027-01-23T00:00:00.000Z");
  assert.match(delayed.reason, /31-day/);
  assert.equal(applyHarvest(lots, delayed).length, 0); // sold, awaiting scheduled buyback
});

test("simulator: sample wallets would-book totals, clearly simulated", () => {
  const sim = simulateSamples(seedState().policy, price, "GB", new Date("2026-12-23T00:00:00Z"));
  assert.equal(sim.simulated, true);
  assert.equal(sim.wallets.length, 3);
  assert.ok(sim.totalWouldBookUsd > 0);
  assert.ok(sim.wallets.every((w) => w.action !== "harvest" || w.scheduledRebuyAt));
  const us = simulateSamples(seedState().policy, price, "US");
  assert.ok(us.wallets.every((w) => w.scheduledRebuyAt === null));
});

test("holdings parse + average cost", () => {
  const h = parseHoldings({ balances: [
    { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: "GISSUER", balance: "12.5" },
    { asset_type: "native", balance: "9999.79" },
  ] });
  assert.equal(h[0].asset, "XLM");
  assert.equal(h[1].asset, "USDC");
  assert.equal(averageCost([
    { id: "a", asset: "XLM", amount: 100, costPerUnitUsd: 0.4, acquiredAt: "2026-01-01" },
    { id: "b", asset: "XLM", amount: 100, costPerUnitUsd: 0.2, acquiredAt: "2026-02-01" },
  ]), 0.3);
  assert.equal(averageCost([]), null);
});

test("chart data + explanation from recorded numbers", () => {
  const run: RunRecord = {
    runId: "run-1", startedAt: "2026-12-23T10:00:00Z", price,
    decision: evaluateHarvest(lots, { ...seedState().policy, country: "NG" }, price),
    proofTxHash: null, proofExplorerUrl: null, mode: "live-testnet", idempotencyKey: "k",
    swap: { mode: "live-testnet", sellTxHash: "a", rebuyTxHash: "b", swapAmountXlm: 10, note: "" },
  };
  const chart = chartData([run], 0);
  assert.equal(chart.bars[0].kind, "harvest");
  const ex = explainRun(run, seedState().policy, { liveToday: 1, dailyCap: 4, maxSwapXlm: 10 });
  assert.match(ex.headline, /Harvested/);
  assert.ok(ex.checks.length >= 6);
  assert.ok(ex.checks.find((c) => c.label.includes("threshold"))?.pass);
  assert.match(ex.label, /Rules-based/);
});

test("tax CSV is country-aware", () => {
  const state = seedState();
  state.policy.country = "GB";
  state.runs.push({
    runId: "run-gb", startedAt: "2026-12-23T10:00:00Z", price,
    decision: evaluateHarvest(lots, state.policy, price, new Date("2026-12-23T00:00:00Z")),
    proofTxHash: "abc", proofExplorerUrl: null, mode: "live-testnet", idempotencyKey: "k2", swap: null,
  });
  const csv = taxCsv(state);
  assert.match(csv, /country,rebuy_mode,scheduled_rebuy_at/);
  assert.match(csv, /GB,delayed-31d,2027-01-23/);
  assert.match(csv, /UK mode/);
  assert.doesNotMatch(csv, /Nigeria 2026\); not tax advice/);
});
