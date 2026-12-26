import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  buildSwapXdr,
  executeHarvestSwap,
  fromStroops,
  quoteSwap,
  sendSignedXdr,
  signSwapXdr,
  soroswapConfig,
  SoroswapError,
  toStroops,
  TESTNET_XLM_SAC,
  type SoroswapConfig,
} from "../src/soroswap.ts";

const cfg = (over: Partial<SoroswapConfig> = {}): SoroswapConfig => ({
  apiBase: "https://api.soroswap.finance",
  network: "testnet",
  apiKey: "sk_test_mock",
  dryRun: true,
  slippageBps: 50,
  assetIn: TESTNET_XLM_SAC,
  assetOut: "CUSDC_TEST_TOKEN_MOCK",
  from: Keypair.random().publicKey(),
  ...over,
});

type Call = { url: string; init: RequestInit };
function mockFetch(handler: (url: string, body: any) => { status?: number; body: unknown }) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), init });
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const r = handler(String(url), body);
    return new Response(JSON.stringify(r.body), { status: r.status ?? 201 });
  }) as typeof fetch;
  return { fn, calls };
}

test("toStroops/fromStroops use integer smallest units (7 decimals)", () => {
  assert.equal(toStroops(1), "10000000");
  assert.equal(toStroops(1000), "10000000000");
  assert.equal(toStroops(0.0000001), "1");
  assert.throws(() => toStroops(0));
  assert.equal(fromStroops("3000000000"), 300);
});

test("config defaults to dry-run testnet and refuses mainnet", () => {
  const c = soroswapConfig({} as NodeJS.ProcessEnv);
  assert.equal(c.dryRun, true);
  assert.equal(c.network, "testnet");
  assert.equal(c.assetIn, TESTNET_XLM_SAC);
  assert.equal(soroswapConfig({ LOSSBOOK_LIVE_SWAP: "1" } as NodeJS.ProcessEnv).dryRun, false);
  assert.throws(() => soroswapConfig({ SOROSWAP_NETWORK: "mainnet" } as NodeJS.ProcessEnv), /LOSSBOOK_MAINNET=1/);
});

test("quote posts EXACT_IN, soroswap protocol, ?network=testnet, bearer key", async () => {
  const { fn, calls } = mockFetch(() => ({
    body: { amountIn: "10000000000", amountOut: "3000000000", otherAmountThreshold: "2985000000", platform: "router" },
  }));
  const q = await quoteSwap(cfg(), { assetIn: TESTNET_XLM_SAC, assetOut: "CUSDC", amountInUnits: 1000 }, fn);
  assert.equal(q.amountOut, "3000000000");
  assert.equal(q.otherAmountThreshold, "2985000000");
  assert.match(calls[0].url, /\/quote\?network=testnet$/);
  const sent = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(
    { amount: sent.amount, tradeType: sent.tradeType, protocols: sent.protocols, slippageBps: sent.slippageBps },
    { amount: "10000000000", tradeType: "EXACT_IN", protocols: ["soroswap"], slippageBps: 50 },
  );
  assert.equal((calls[0].init.headers as any).authorization, "Bearer sk_test_mock");
});

test("missing API key fails before any network call", async () => {
  const { fn, calls } = mockFetch(() => ({ body: {} }));
  await assert.rejects(
    quoteSwap(cfg({ apiKey: null }), { assetIn: "A", assetOut: "B", amountInUnits: 1 }, fn),
    /SOROSWAP_API_KEY/,
  );
  assert.equal(calls.length, 0);
});

test("428 trustline and 409 stale quote surface as typed errors", async () => {
  const trust = mockFetch(() => ({ status: 428, body: { action: "CREATE_TRUSTLINE" } }));
  const q = { assetIn: "A", assetOut: "B", amountIn: "1", amountOut: "1", otherAmountThreshold: null, platform: null, raw: {} };
  await assert.rejects(buildSwapXdr(cfg(), q, cfg().from!, trust.fn), (e: any) => e instanceof SoroswapError && e.needsTrustline);
  const stale = mockFetch(() => ({ status: 409, body: { message: "stale" } }));
  await assert.rejects(buildSwapXdr(cfg(), q, cfg().from!, stale.fn), (e: any) => e instanceof SoroswapError && e.staleQuote);
});

test("dry-run harvest quotes both legs and sends nothing", async () => {
  const { fn, calls } = mockFetch((_url, body) => ({
    body: {
      amountIn: body.amount,
      amountOut: body.assetIn === TESTNET_XLM_SAC ? "3000000000" : "9950000000",
      otherAmountThreshold: "1",
      platform: "router",
    },
  }));
  const r = await executeHarvestSwap(cfg(), { amountUnits: 1000 }, fn);
  assert.equal(r.mode, "dry-run");
  assert.equal(r.proceedsUnits, 300);
  assert.equal(r.sellTxHash, null);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((c) => c.url.includes("/quote?")));
});

test("live harvest: quote->build->sign->send per leg, hashes recorded", async () => {
  const signer = Keypair.random();
  // Build a real unsigned testnet tx XDR for the mock /quote/build to return.
  const { Account, Asset, Memo, Networks, Operation, TransactionBuilder } = await import("@stellar/stellar-sdk");
  const makeXdr = () =>
    new TransactionBuilder(new Account(signer.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.payment({ destination: signer.publicKey(), asset: Asset.native(), amount: "0.0000001" }))
      .addMemo(Memo.text("mock"))
      .setTimeout(120)
      .build()
      .toXDR();
  let sends = 0;
  const { fn, calls } = mockFetch((url, body) => {
    if (url.includes("/quote/build")) return { body: { xdr: makeXdr() } };
    if (url.includes("/send")) return { body: { hash: `txhash-${++sends}` } };
    return { body: { amountIn: body.amount, amountOut: body.assetIn === TESTNET_XLM_SAC ? "3000000000" : "9950000000", platform: "router" } };
  });
  const r = await executeHarvestSwap(
    cfg({ dryRun: false, from: signer.publicKey() }),
    { amountUnits: 1000, signerSecret: signer.secret() },
    fn,
  );
  assert.equal(r.mode, "live-testnet");
  assert.equal(r.sellTxHash, "txhash-1");
  assert.equal(r.rebuyTxHash, "txhash-2");
  assert.deepEqual(
    calls.map((c) => new URL(c.url).pathname),
    ["/quote", "/quote/build", "/send", "/quote", "/quote/build", "/send"],
  );
  // Signed XDR sent to /send really carries the signer signature.
  const sentXdr = JSON.parse(String(calls[2].init.body)).xdr;
  const tx = TransactionBuilder.fromXDR(sentXdr, Networks.TESTNET) as any;
  assert.equal(tx.signatures.length, 1);
});

test("signSwapXdr signs envelope; send returns hash", async () => {
  const signer = Keypair.random();
  const { Account, Asset, Networks, Operation, TransactionBuilder } = await import("@stellar/stellar-sdk");
  const xdr = new TransactionBuilder(new Account(signer.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: signer.publicKey(), asset: Asset.native(), amount: "0.0000001" }))
    .setTimeout(120)
    .build()
    .toXDR();
  const signed = signSwapXdr(xdr, signer.secret());
  const { fn } = mockFetch(() => ({ body: { hash: "abc123" } }));
  assert.equal((await sendSignedXdr(cfg(), signed, fn)).txHash, "abc123");
});
