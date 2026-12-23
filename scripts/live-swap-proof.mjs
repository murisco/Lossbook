#!/usr/bin/env node
// Live Soroswap TESTNET round-trip proof: XLM -> USDC -> XLM.
// API key never enters this process: calls go through the Muse custom
// connector bridge (surrogate injection) at
// ~/workspace/custom-connectors/custom.soroswap/bin/soroswap_api.py
// Agent secret derived in-process from identity file outside repo.
import { createHmac, pbkdf2Sync } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";

const XLM = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const USDC = process.env.SOROSWAP_ASSET_OUT ?? "CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F";
const AMOUNT_XLM = Number(process.env.LOSSBOOK_SWAP_XLM ?? 10);
const BRIDGE = join(homedir(), "workspace/custom-connectors/custom.soroswap/bin/soroswap_api.py");
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function keypairFromIdentity(name) {
  const toml = readFileSync(join(homedir(), ".config/stellar/identity", `lossbook-${name}.toml`), "utf8");
  const phrase = toml.match(/seed_phrase\s*=\s*"([^"]+)"/)[1];
  const seed = pbkdf2Sync(phrase.normalize("NFKD"), "mnemonic".normalize("NFKD"), 2048, 64, "sha512");
  let node = createHmac("sha512", "ed25519 seed").update(seed).digest();
  let key = node.subarray(0, 32), chain = node.subarray(32);
  for (const index of [44, 148, 0]) {
    const buf = Buffer.alloc(37); key.copy(buf, 1); buf.writeUInt32BE(index + 0x80000000, 33);
    node = createHmac("sha512", chain).update(buf).digest();
    key = node.subarray(0, 32); chain = node.subarray(32);
  }
  return Keypair.fromRawEd25519Seed(key);
}

function api(method, path, body) {
  const r = spawnSync("python3", [BRIDGE], { input: JSON.stringify({ method, path, body }), encoding: "utf8", timeout: 90000 });
  if (r.status !== 0) throw new Error(`bridge failed: ${r.stderr?.slice(0, 500)}`);
  const out = JSON.parse(r.stdout);
  if (out.status >= 400) {
    const e = new Error(`Soroswap ${path} HTTP ${out.status}: ${JSON.stringify(out.body).slice(0, 500)}`);
    e.status = out.status; e.body = out.body; throw e;
  }
  return out.body;
}
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));

async function leg(agent, assetIn, assetOut, amountStroops, label) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    const quote = api("POST", "/quote?network=testnet", {
      assetIn, assetOut, amount: String(amountStroops), tradeType: "EXACT_IN",
      protocols: ["soroswap"], slippageBps: 100,
    });
    console.log(`${label} quote: in=${quote.amountIn} out=${quote.amountOut} threshold=${quote.otherAmountThreshold} platform=${quote.platform ?? "?"}`);
    try {
      const built = api("POST", "/quote/build?network=testnet", { quote, from: agent.publicKey() });
      const tx = TransactionBuilder.fromXDR(built.xdr, Networks.TESTNET);
      tx.sign(agent);
      const sent = api("POST", "/send?network=testnet", { xdr: tx.toXDR() });
      const hash = sent.hash ?? sent.txHash;
      console.log(`${label} sent: ${hash}`);
      return { quote, hash };
    } catch (e) {
      if (e.status === 428) {
        // Trustline: body carries changeTrust XDR to sign+submit first.
        const xdr = e.body?.xdr ?? e.body?.trustlineXdr ?? e.body?.data?.xdr;
        console.log(`${label} 428 trustline needed; body keys=${Object.keys(e.body ?? {})}`);
        if (!xdr) throw e;
        const tx = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
        tx.sign(agent);
        const sent = api("POST", "/send?network=testnet", { xdr: tx.toXDR() });
        console.log(`trustline tx: ${sent.hash ?? sent.txHash}`);
        await sleep(6000);
        continue;
      }
      if (e.status === 409 && attempt < 3) { console.log(`${label} stale quote, retrying`); continue; }
      throw e;
    }
  }
  throw new Error(`${label} failed after retries`);
}

async function verifyTx(hash) {
  for (let i = 0; i < 15; i++) {
    const r = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}`);
    if (r.ok) { const d = await r.json(); return { successful: d.successful, ledger: d.ledger, fee: d.fee_charged }; }
    await sleep(3000);
  }
  return { successful: null };
}

const agent = keypairFromIdentity("agent");
console.log(`Agent: ${agent.publicKey()}`);
const sell = await leg(agent, XLM, USDC, BigInt(Math.round(AMOUNT_XLM * 1e7)), "SELL");
await sleep(6000);
const proceeds = BigInt(sell.quote.amountOut);
let rebuy;
try {
  rebuy = await leg(agent, USDC, XLM, proceeds, "REBUY");
} catch (e) {
  console.error(`REBUY FAILED, position in USDC. Sell tx ${sell.hash}. ${e.message}`);
  process.exit(2);
}
const [sellV, rebuyV] = [await verifyTx(sell.hash), await verifyTx(rebuy.hash)];
const proof = {
  network: "testnet", executedAt: new Date().toISOString(), agent: agent.publicKey(),
  assetIn: XLM, assetOut: USDC, router: "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD",
  sell: { amountInXlm: AMOUNT_XLM, amountOutUsdc: Number(proceeds) / 1e7, txHash: sell.hash, ...sellV },
  rebuy: { amountInUsdc: Number(proceeds) / 1e7, amountOutXlm: Number(BigInt(rebuy.quote.amountOut)) / 1e7, txHash: rebuy.hash, ...rebuyV },
};
mkdirSync(join(root, "data"), { recursive: true });
writeFileSync(join(root, "data/live-swap-proof.json"), JSON.stringify(proof, null, 2));
console.log(JSON.stringify(proof, null, 2));
