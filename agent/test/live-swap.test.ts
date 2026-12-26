import assert from "node:assert/strict";
import test from "node:test";
import { liveSwapSettings, planLiveSwap } from "../src/live-swap.ts";
import type { RunRecord } from "../src/types.ts";

const base = {
  lotAmountXlm: 1000,
  runs: [] as RunRecord[],
  now: new Date("2026-12-23T15:00:00Z"),
  hasApiKey: true, hasAgentSecret: true, hasAssetOut: true, hasAgentPublic: true,
  agentBalanceXlm: 500,
};
const on = liveSwapSettings({ LOSSBOOK_LIVE_SWAP: "1", LOSSBOOK_MAX_SWAP_XLM: "10" } as NodeJS.ProcessEnv);

test("kill switch off = simulated, defaults cap 10 / 4 per day / 5 reserve", () => {
  const s = liveSwapSettings({} as NodeJS.ProcessEnv);
  assert.deepEqual(s, { enabled: false, maxSwapXlm: 10, dailyCap: 4, minReserveXlm: 5 });
  assert.equal(planLiveSwap({ ...base, settings: s }).action, "simulated");
  assert.equal(planLiveSwap({ ...base, settings: liveSwapSettings({ LOSSBOOK_LIVE_SWAP: "0" } as NodeJS.ProcessEnv) }).action, "simulated");
});

test("1000 XLM lot swaps only capped 10 XLM slice", () => {
  const p = planLiveSwap({ ...base, settings: on });
  assert.equal(p.action, "live");
  assert.equal(p.swapAmountXlm, 10);
  assert.match(p.reason, /10 XLM of the 1000 XLM purchase/);
});

test("enabled but missing key/secret = fail-closed skip, not simulated booking", () => {
  for (const over of [{ hasApiKey: false }, { hasAgentSecret: false }, { hasAssetOut: false }]) {
    const p = planLiveSwap({ ...base, ...over, settings: on });
    assert.equal(p.action, "skip");
    assert.match(p.reason, /safety stop kept the loss unbooked/);
  }
});

test("daily cap and reserve/balance failures skip", () => {
  const liveRun = (startedAt: string) => ({ startedAt, decision: { action: "harvest" }, swap: { mode: "live-testnet" } }) as unknown as RunRecord;
  const runs = Array.from({ length: 4 }, () => liveRun("2026-12-23T01:00:00Z"));
  assert.equal(planLiveSwap({ ...base, runs, settings: on }).action, "skip");
  assert.equal(planLiveSwap({ ...base, runs: [liveRun("2026-12-22T01:00:00Z")], settings: on }).action, "live");
  assert.equal(planLiveSwap({ ...base, agentBalanceXlm: null, settings: on }).action, "skip");
  assert.equal(planLiveSwap({ ...base, agentBalanceXlm: 5.05, settings: on }).action, "skip");
  assert.equal(planLiveSwap({ ...base, agentBalanceXlm: 12, settings: on }).swapAmountXlm, 7);
});
