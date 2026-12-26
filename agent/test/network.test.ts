import { test } from "node:test";
import assert from "node:assert/strict";
import { networkConfig, MAINNET_XLM_SAC, MAINNET_USDC_SAC } from "../src/network.ts";
import { liveSwapSettings } from "../src/live-swap.ts";
import { seedState } from "../src/store.ts";

const mainnetEnv = {
  LOSSBOOK_NETWORK: "mainnet", LOSSBOOK_MAINNET: "1", LOSSBOOK_DATA_DIR: "/data-mainnet",
} as NodeJS.ProcessEnv;

test("default is testnet; mainnet needs explicit opt-in + separate data dir + no demo price", () => {
  assert.equal(networkConfig({} as NodeJS.ProcessEnv).network, "testnet");
  assert.throws(() => networkConfig({ LOSSBOOK_NETWORK: "mainnet" } as NodeJS.ProcessEnv), /LOSSBOOK_MAINNET=1/);
  assert.throws(() => networkConfig({ ...mainnetEnv, LOSSBOOK_DATA_DIR: "/data" }), /separate mainnet data dir/);
  assert.throws(() => networkConfig({ ...mainnetEnv, LOSSBOOK_DEMO_PRICE_USD: "0.26" }), /real price/);
  const m = networkConfig(mainnetEnv);
  assert.equal(m.chainId, "stellar:pubnet");
  assert.equal(m.xlmSac, MAINNET_XLM_SAC);
  assert.equal(m.usdcSac, MAINNET_USDC_SAC);
});

test("mainnet caps clamp to 10 XLM/swap and 1/day whatever env says", () => {
  const s = liveSwapSettings({ ...mainnetEnv, LOSSBOOK_LIVE_SWAP: "1",
    LOSSBOOK_MAX_SWAP_XLM: "1000", LOSSBOOK_MAX_LIVE_HARVESTS_PER_DAY: "99" } as NodeJS.ProcessEnv);
  assert.equal(s.maxSwapXlm, 10);
  assert.equal(s.dailyCap, 1);
});

test("mainnet seed book is empty with tiny policy — no demo lots", () => {
  const prev = process.env.LOSSBOOK_NETWORK;
  process.env.LOSSBOOK_NETWORK = "mainnet";
  try {
    const st = seedState();
    assert.deepEqual(st.lots, []);
    assert.equal(st.policy.maxPerHarvest, 10);
  } finally {
    if (prev === undefined) delete process.env.LOSSBOOK_NETWORK; else process.env.LOSSBOOK_NETWORK = prev;
  }
});
