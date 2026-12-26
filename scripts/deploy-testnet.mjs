#!/usr/bin/env node
// Deploy LossBook vault to Stellar TESTNET via @stellar/stellar-sdk RPC.
// Node respects the egress proxy env (NODE_USE_ENV_PROXY); the stellar CLI
// does not in this environment, hence this script. Testnet only: the network
// passphrase and RPC URL are hardcoded and asserted before any submission.
//
// Identities are read from the stellar CLI identity files outside the repo
// (~/.config/stellar/identity/lossbook-{owner,agent}.toml, seed_phrase) and
// derived with SEP-0005 (m/44'/148'/0'). Secrets never leave this process.
//
// Usage: node scripts/deploy-testnet.mjs [--force]
// Refuses to redeploy if data/deployment-testnet.json exists (use --force).
import { createHmac, pbkdf2Sync, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";

const RPC_URL = "https://soroban-testnet.stellar.org";
const NETWORK_PASSPHRASE = Networks.TESTNET;
if (NETWORK_PASSPHRASE !== "Test SDF Network ; September 2015") {
  throw new Error("Refusing: not the Stellar testnet passphrase");
}
const NATIVE_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const MAX_PER_HARVEST = 1_000_000_000n; // 100 XLM in stroops
const THRESHOLD_BPS = 1000;
const EXPIRY = 1_798_761_600n; // 2027-01-01T00:00:00Z
const DEPOSIT = 1_000_000_000n;

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const wasmPath = join(
  root,
  "contracts/lossbook-vault/target/wasm32v1-none/release/lossbook_vault.wasm",
);
const deploymentPath = join(root, "data/deployment-testnet.json");

if (existsSync(deploymentPath) && !process.argv.includes("--force")) {
  console.error(
    `Already deployed: ${deploymentPath} exists. Pass --force to redeploy.`,
  );
  process.exit(1);
}

// SEP-0005 key derivation from a BIP39 seed phrase (SLIP-0010 ed25519).
function keypairFromIdentity(name) {
  const path =
    process.env[`LOSSBOOK_${name.toUpperCase()}_IDENTITY`] ??
    join(homedir(), ".config/stellar/identity", `lossbook-${name}.toml`);
  const toml = readFileSync(path, "utf8");
  const match = toml.match(/seed_phrase\s*=\s*"([^"]+)"/);
  if (!match) throw new Error(`No seed_phrase in identity file for ${name}`);
  const seed = pbkdf2Sync(
    match[1].normalize("NFKD"),
    "mnemonic".normalize("NFKD"),
    2048,
    64,
    "sha512",
  );
  let node = createHmac("sha512", "ed25519 seed").update(seed).digest();
  let key = node.subarray(0, 32);
  let chain = node.subarray(32);
  for (const index of [44, 148, 0]) {
    const buf = Buffer.alloc(37);
    key.copy(buf, 1);
    buf.writeUInt32BE(index + 0x80000000, 33);
    node = createHmac("sha512", chain).update(buf).digest();
    key = node.subarray(0, 32);
    chain = node.subarray(32);
  }
  return Keypair.fromRawEd25519Seed(key);
}

const owner = keypairFromIdentity("owner");
const agent = keypairFromIdentity("agent");
console.log(`Owner: ${owner.publicKey()}`);
console.log(`Agent: ${agent.publicKey()}`);

const server = new rpc.Server(RPC_URL);
const health = await server.getHealth();
console.log(`RPC healthy, latest ledger ${health.latestLedger}`);

async function submit(label, signer, operation) {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(120)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(signer);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${label}: send failed: ${JSON.stringify(sent.errorResult)}`);
  }
  console.log(`${label}: submitted ${sent.hash}`);
  for (let i = 0; i < 60; i++) {
    const result = await server.getTransaction(sent.hash);
    if (result.status === "SUCCESS") {
      console.log(`${label}: SUCCESS in ledger ${result.ledger}`);
      return { hash: sent.hash, returnValue: result.returnValue };
    }
    if (result.status === "FAILED") {
      throw new Error(`${label}: FAILED ${sent.hash}: ${JSON.stringify(result.resultXdr)}`);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`${label}: timed out waiting for ${sent.hash}`);
}

const addr = (a) => new Address(a).toScVal();
const i128 = (v) => nativeToScVal(v, { type: "i128" });

// 1. Upload WASM.
const wasm = readFileSync(wasmPath);
console.log(`WASM: ${wasm.length} bytes`);
const upload = await submit(
  "upload_wasm",
  owner,
  Operation.uploadContractWasm({ wasm }),
);
const wasmHash = scValToNative(upload.returnValue);
console.log(`WASM hash: ${Buffer.from(wasmHash).toString("hex")}`);

// 2. Create contract instance.
const create = await submit(
  "create_contract",
  owner,
  Operation.createCustomContract({
    address: new Address(owner.publicKey()),
    wasmHash,
    salt: randomBytes(32),
  }),
);
const contractId = Address.fromScVal(create.returnValue).toString();
console.log(`Contract ID: ${contractId}`);
const vault = new Contract(contractId);

// 3. Initialize with capped policy.
const init = await submit(
  "initialize",
  owner,
  vault.call(
    "initialize",
    addr(owner.publicKey()),
    addr(NATIVE_SAC),
    addr(agent.publicKey()),
    i128(MAX_PER_HARVEST),
    nativeToScVal(THRESHOLD_BPS, { type: "u32" }),
    nativeToScVal(EXPIRY, { type: "u64" }),
  ),
);

// 4. Owner deposits 100 XLM.
const deposit = await submit(
  "deposit",
  owner,
  vault.call("deposit", addr(owner.publicKey()), i128(DEPOSIT)),
);

// 5. Agent records the demo harvest inside the cap.
const harvest = await submit(
  "record_harvest",
  agent,
  vault.call(
    "record_harvest",
    addr(agent.publicKey()),
    i128(1_000_000_000n),
    i128(300_000_000n),
    i128(120_000_000n),
    i128(3_000_000n),
    nativeToScVal("lot001", { type: "symbol" }),
  ),
);
console.log(`Receipt id: ${scValToNative(harvest.returnValue)}`);

// 6. Verify with read-only simulations.
async function read(label, operation) {
  const account = await server.getAccount(owner.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`${label} simulation failed: ${sim.error}`);
  }
  const value = scValToNative(sim.result.retval);
  console.log(
    `${label}: ${JSON.stringify(value, (_, v) =>
      typeof v === "bigint" ? v.toString() : v,
    )}`,
  );
  return value;
}

const balance = await read("balance", vault.call("balance"));
const harvestCount = await read("harvest_count", vault.call("harvest_count"));
const totalLoss = await read("total_loss_booked", vault.call("total_loss_booked"));
const receipt = await read(
  "receipt(0)",
  vault.call("receipt", nativeToScVal(0n, { type: "u64" })),
);
const policy = await read("policy", vault.call("policy"));
const ownerDeposit = await read(
  "depositor_balance(owner)",
  vault.call("depositor_balance", addr(owner.publicKey())),
);
const totalDeposits = await read("total_deposits", vault.call("total_deposits"));

const deployment = {
  network: "testnet",
  rpc: RPC_URL,
  deployedAt: new Date().toISOString(),
  contractId,
  wasmHash: Buffer.from(wasmHash).toString("hex"),
  owner: owner.publicKey(),
  agent: agent.publicKey(),
  token: NATIVE_SAC,
  transactions: {
    uploadWasm: upload.hash,
    createContract: create.hash,
    initialize: init.hash,
    deposit: deposit.hash,
    recordHarvest: harvest.hash,
  },
  verification: {
    balanceStroops: balance.toString(),
    harvestCount: harvestCount.toString(),
    ownerDepositStroops: ownerDeposit.toString(),
    totalDepositsStroops: totalDeposits.toString(),
    totalLossBooked: totalLoss.toString(),
    receipt: JSON.parse(
      JSON.stringify(receipt, (_, v) =>
        typeof v === "bigint" ? v.toString() : v,
      ),
    ),
    policy: JSON.parse(
      JSON.stringify(policy, (_, v) =>
        typeof v === "bigint" ? v.toString() : v,
      ),
    ),
  },
  explorer: `https://stellar.expert/explorer/testnet/contract/${contractId}`,
};
mkdirSync(dirname(deploymentPath), { recursive: true });
writeFileSync(deploymentPath, JSON.stringify(deployment, null, 2) + "\n");
console.log(`Wrote ${deploymentPath}`);
console.log(JSON.stringify(deployment, null, 2));
