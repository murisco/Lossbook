import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { evaluateHarvest } from "../src/fifo.ts";
import { chartData, plainPriceSource, plainReason } from "../src/insights.ts";
import { seedState } from "../src/store.ts";
import type { RunRecord } from "../src/types.ts";

const html = readFileSync(new URL("../../dashboard/index.html", import.meta.url), "utf8");

test("run log: mobile cards, no clipped wide table, plain reasons", () => {
  // Card layout replaces the 600px-minimum table that clipped on phones.
  assert.match(html, /class="run-list" id="runsBody"/);
  assert.match(html, /class="run-card \$\{harvest \? "harvest" : "skip"\}"/);
  assert.ok(!html.includes('<tbody id="runsBody">'));
  assert.match(html, /\.run-card\{min-width:0;overflow-wrap:anywhere/);
  assert.match(html, /Sell proof ↗/);
  assert.match(html, /Buyback proof ↗/);
  // Stored old reasons are translated before display.
  assert.match(html, /No purchase is down/);
  assert.ok(!html.includes("LOSSBOOK_DEMO_PRICE_USD"));
  // Homepage stays clean as the log grows: latest 5, batches, harvest filter.
  assert.match(html, /const RUNS_PAGE = 5/);
  assert.match(html, /runsVisible \+= RUNS_BATCH/);
  assert.match(html, /Harvests only/);
  assert.match(html, /total checks/);
  assert.match(html, /id="runsMore"/);
});

test("plain reasons: stored jargon and new decisions read clearly", () => {
  assert.equal(
    plainReason("No FIFO lot is down at least 1000 bps vs cost at $0.26 (demo price (disclosed, LOSSBOOK_DEMO_PRICE_USD))."),
    "No purchase is down 10% or more at $0.26 demo price, so nothing to book.",
  );
  assert.equal(plainPriceSource("demo price (disclosed, LOSSBOOK_DEMO_PRICE_USD)"), "demo price");
  const { lots, policy } = seedState();
  const d = evaluateHarvest(lots, policy, {
    asset: "XLM", priceUsd: 0.4, source: "demo price (disclosed)", fetchedAt: "2026-12-26T00:00:00Z",
  }, new Date("2026-12-26"));
  assert.equal(d.reason, "No purchase is down 10% or more at $0.4 demo price, so nothing to book.");
  const run = {
    runId: "r1", startedAt: "2026-12-26T00:00:00Z",
    price: { asset: "XLM", priceUsd: 0.26, source: "demo price (disclosed, LOSSBOOK_DEMO_PRICE_USD)", fetchedAt: "" },
    decision: { action: "skip", reason: "No FIFO lot is down at least 1000 bps vs cost at $0.26 (demo price (disclosed, LOSSBOOK_DEMO_PRICE_USD)).", realisedLossUsd: 0 },
    swap: null,
  } as unknown as RunRecord;
  const bar = chartData([run]).bars[0];
  assert.equal(bar.reason, "No purchase is down 10% or more at $0.26 demo price, so nothing to book.");
  assert.equal(bar.priceSource, "demo price");
});
