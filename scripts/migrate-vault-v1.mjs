#!/usr/bin/env node
// One-time testnet migration from vault v1 (owner-only withdraw) to v2
// (per-depositor ledger): owner empties v1, then returns Opeyemi's 10 test
// XLM deposit (tx 96fd6a30...33ba) to his wallet. Testnet only, asserted.
import { createHmac, pbkdf2Sync } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Asset, BASE_FEE, Contract, Keypair, Networks, Operation,
  TransactionBuilder, nativeToScVal, rpc, scValToNative,
} from "@stellar/stellar-sdk";

const RPC_URL = "https://soroban-testnet.stellar.org";
if (Networks.TESTNET !== "Test SDF Network ; September 2015") throw new Error("not testnet");
const OLD_VAULT = "CBUURFXOXQDRN5TMCSCYN3RY53DDBGQXXB6MOGSQXSEWXQCKAFPJCFOF";
const RETURN_TO = "GBSUXCSJBWAAXXTLNJ52YHW4UJ7M3YNIV6UAT6S33MF7P7ASG35KRIAN";
const RETURN_XLM = "10";

function ownerKeypair() {
  const path = join(homedir(), ".config/stellar/identity", "lossbook-owner.toml");
  const match = readFileSync(path, "utf8").match(/seed_phrase\s*=\s*"([^"]+)"/);
  if (!match) throw new Error("No seed_phrase in owner identity file");
  const seed = pbkdf2Sync(match[1].normalize("NFKD"), "mnemonic".normalize("NFKD"), 2048, 64, "sha512");
  let node = createHmac("sha512", "ed25519 seed").update(seed).digest();
  let key = node.subarray(0, 32); let chain = node.subarray(32);
  for (const index of [44, 148, 0]) {
    const buf = Buffer.alloc(37); key.copy(buf, 1);
    buf.writeUInt32BE(index + 0x80000000, 33);
    node = createHmac("sha512", chain).update(buf).digest();
    key = node.subarray(0, 32); chain = node.subarray(32);
  }
  return Keypair.fromRawEd25519Seed(key);
}

const owner = ownerKeypair();
const server = new rpc.Server(RPC_URL);
const vault = new Contract(OLD_VAULT);

async function submit(label, operation, prepare = true) {
  const account = await server.getAccount(owner.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(operation).setTimeout(120).build();
  const prepared = prepare ? await server.prepareTransaction(tx) : tx;
  prepared.sign(owner);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`${label}: ${JSON.stringify(sent.errorResult)}`);
  for (let i = 0; i < 60; i++) {
    const r = await server.getTransaction(sent.hash);
    if (r.status === "SUCCESS") { console.log(`${label}: SUCCESS ${sent.hash} ledger ${r.ledger}`); return sent.hash; }
    if (r.status === "FAILED") throw new Error(`${label} FAILED ${sent.hash}`);
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`${label} timed out ${sent.hash}`);
}

async function readBalance() {
  const account = await server.getAccount(owner.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(vault.call("balance")).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  return BigInt(scValToNative(sim.result.retval));
}

const before = await readBalance();
console.log(`Old vault balance stroops: ${before}`);
if (before !== 1_100_000_000n) throw new Error(`Expected 110 XLM in old vault, found ${before} stroops — refusing.`);
const withdrawHash = await submit("old_vault_withdraw_all",
  vault.call("withdraw", nativeToScVal(before, { type: "i128" })));
const after = await readBalance();
console.log(`Old vault balance after: ${after}`);
if (after !== 0n) throw new Error("Old vault not empty after withdraw");
const returnHash = await submit("return_10_xlm_to_opeyemi",
  Operation.payment({ destination: RETURN_TO, asset: Asset.native(), amount: RETURN_XLM }), false);
const record = {
  network: "testnet", migratedAt: new Date().toISOString(), oldVault: OLD_VAULT,
  oldBalanceStroops: before.toString(), withdrawTx: withdrawHash,
  returnedTo: RETURN_TO, returnedXlm: RETURN_XLM, returnTx: returnHash,
  originalDepositTx: "96fd6a306bb75ca5134739289a2bd3d2a139f3ec3ddcf7227ae65c00341c33ba",
};
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
writeFileSync(join(root, "data/migration-v1-to-v2.json"), JSON.stringify(record, null, 2) + "\n");
console.log(JSON.stringify(record, null, 2));
