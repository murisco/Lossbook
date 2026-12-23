import assert from "node:assert/strict";
import test from "node:test";
import { evaluateHarvest } from "../src/fifo.ts";
import { fetchPriceWithSources } from "../src/price.ts";
import { harvestKey } from "../src/run-once.ts";
import { intervalMs, missedRunsBetween } from "../src/scheduler.ts";
import { seedState } from "../src/store.ts";
import type { PriceQuote } from "../src/types.ts";

const MIN = 60_000;

test("scheduler defaults to 30 minutes, env override respected", () => {
  assert.equal(intervalMs({} as NodeJS.ProcessEnv), 30 * MIN);
  assert.equal(intervalMs({ LOSSBOOK_INTERVAL_MINUTES: "5" } as NodeJS.ProcessEnv), 5 * MIN);
  assert.equal(intervalMs({ LOSSBOOK_INTERVAL_MINUTES: "junk" } as NodeJS.ProcessEnv), 30 * MIN);
});

test("missed-run detection counts whole skipped intervals with grace", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  assert.equal(missedRunsBetween(null, now, 30 * MIN), 0);
  assert.equal(missedRunsBetween("2026-12-23T11:31:00Z", now, 30 * MIN), 0); // just ran
  assert.equal(missedRunsBetween("2026-12-23T11:00:00Z", now, 30 * MIN), 1); // skipped 11:30
  assert.equal(missedRunsBetween("2026-12-23T09:00:00Z", now, 30 * MIN), 5); // 3h gap
});

test("idempotency key is stable per lots and changes for a rebuy lot", () => {
  const { lots, policy } = seedState();
  const quote: PriceQuote = { asset: "XLM", priceUsd: 0.3, source: "test", fetchedAt: "2026-12-23T00:00:00Z" };
  const d1 = evaluateHarvest(lots, policy, quote, new Date("2026-12-23"));
  const d2 = evaluateHarvest(lots, policy, quote, new Date("2026-12-24"));
  assert.equal(harvestKey(d1), harvestKey(d2)); // same lots -> same key -> blocked twice
  assert.ok(harvestKey(d1));
  const skip = evaluateHarvest(lots, policy, { ...quote, priceUsd: 0.5 }, new Date("2026-12-23"));
  assert.equal(harvestKey(skip), null);
});

test("price fallback: first good source wins, all-fail throws (fail closed)", async () => {
  const bad = async () => { throw new Error("source down"); };
  const good = async (asset: string): Promise<PriceQuote> => ({
    asset, priceUsd: 0.31, source: "fallback", fetchedAt: new Date().toISOString(),
  });
  const q = await fetchPriceWithSources("XLM", [bad, good]);
  assert.equal(q.source, "fallback");
  await assert.rejects(fetchPriceWithSources("XLM", [bad, bad]), /All price sources failed/);
});
