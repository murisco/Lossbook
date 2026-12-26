// Wallet endpoints: Varial Wallet (formerly Freighter) connect support (testnet only).
//
// The browser talks to the Varial Wallet extension via the official
// @stellar/freighter-api bundle (served same-origin at /freighter-api.js).
// Signing always happens inside the user's wallet; this server only
// (a) reads vault state via Soroban RPC simulation, (b) builds an unsigned
// deposit invocation XDR for the connected address, and (c) submits the
// signed XDR the wallet returns. No keys ever reach this server.
import {
  Address,
  Operation,
  xdr,
  BASE_FEE,
  Contract,
  Networks,
  StrKey,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
} from "@stellar/stellar-sdk";

export const VAULT_CONTRACT_ID =
  process.env.LOSSBOOK_VAULT_CONTRACT_ID ??
  "CDBDXILPWFFBL4KBQND6NONN7AYIAVDAGBMDOK5CVPCPHSDMSZMPNVH5";
export const RPC_URL = "https://soroban-testnet.stellar.org";
export const HORIZON_URL = "https://horizon-testnet.stellar.org";
export const NETWORK_PASSPHRASE = Networks.TESTNET;
if (NETWORK_PASSPHRASE !== "Test SDF Network ; September 2015") {
  throw new Error("Refusing: not the Stellar testnet passphrase");
}
// Existing funded testnet account used as simulation source for read calls.
const SIM_SOURCE = "GDH2636GEZKFSOU6MRDLTVE6DY3DE5NOMCGQT4X7OREZ5AS3YESQMRJF";
export const MAX_DEPOSIT_XLM = 1000;

export class WalletError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

/** Validate a Stellar account address (G...). Returns it or throws. */
export function validateAddress(value: unknown): string {
  if (typeof value !== "string" || !StrKey.isValidEd25519PublicKey(value)) {
    throw new WalletError("Invalid Stellar address: expected a G... account on testnet.");
  }
  return value;
}

/** Parse an XLM amount (string or number) into stroops (bigint). */
export function parseAmountToStroops(value: unknown): bigint {
  const text = typeof value === "number" ? String(value) : value;
  if (typeof text !== "string" || !/^\d+(\.\d{1,7})?$/.test(text.trim())) {
    throw new WalletError("Invalid amount: enter a positive XLM amount with up to 7 decimals.");
  }
  const [whole, frac = ""] = text.trim().split(".");
  const stroops = BigInt(whole) * 10_000_000n + BigInt(frac.padEnd(7, "0"));
  if (stroops <= 0n) throw new WalletError("Amount must be greater than 0 XLM.");
  if (stroops > BigInt(MAX_DEPOSIT_XLM) * 10_000_000n) {
    throw new WalletError(`Demo cap: deposits are limited to ${MAX_DEPOSIT_XLM} testnet XLM.`);
  }
  return stroops;
}

export function stroopsToXlm(stroops: bigint): string {
  const whole = stroops / 10_000_000n;
  const frac = (stroops % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

const server = new rpc.Server(RPC_URL);
export const VAULT_WASM_HASH = "1030c8271691c73152adfcd3ab368090e2dddee3d8102e85880a7b478032dedf";
export const XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const SOROSWAP_ROUTER = process.env.SOROSWAP_ROUTER ?? "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD";
export const USDC_SAC = process.env.SOROSWAP_ASSET_OUT ?? "CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F";
export const SHARED_VAULT_OWNER = "GDOQR27Q3H7AQ46PWCBPMIFA7ULWFPXWC55KBQV3RX6OT2NZMO2RNZJP";
export const AGENT_PUBLIC = process.env.LOSSBOOK_AGENT_PUBLIC ?? "GDH2636GEZKFSOU6MRDLTVE6DY3DE5NOMCGQT4X7OREZ5AS3YESQMRJF";

export function validateContractId(value: unknown): string {
  if (typeof value !== "string" || !StrKey.isValidContract(value)) {
    throw new WalletError("Invalid contract ID: expected a C... Soroban contract on testnet.");
  }
  return value;
}

async function simulateRead(method: string, contractId: string = VAULT_CONTRACT_ID, args: xdr.ScVal[] = []) {
  const vault = new Contract(contractId);
  const account = await server.getAccount(SIM_SOURCE);
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(vault.call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new WalletError(`Vault read (${method}) failed: ${sim.error}`, 502);
  }
  return scValToNative(sim.result!.retval);
}

/** Live vault state read from Soroban testnet (balance, policy, receipts). */
export async function readVault(contractId: string = VAULT_CONTRACT_ID, address?: unknown) {
  const cid = validateContractId(contractId);
  const who = address ? validateAddress(address) : null;
  const [balance, policy, harvestCount, totalLoss, paused, yourDeposit] = await Promise.all([
    simulateRead("balance", cid),
    simulateRead("policy", cid),
    simulateRead("harvest_count", cid),
    simulateRead("total_loss_booked", cid),
    simulateRead("is_paused", cid),
    who ? simulateRead("depositor_balance", cid, [new Address(who).toScVal()]).catch(() => 0) : Promise.resolve(null),
  ]);
  return {
    contractId: cid,
    network: "testnet",
    balanceStroops: String(balance),
    balanceXlm: stroopsToXlm(BigInt(balance)),
    harvestCount: Number(harvestCount),
    totalLossBooked: String(totalLoss),
    paused: Boolean(paused),
    yourDepositStroops: yourDeposit === null ? null : String(yourDeposit),
    yourDepositXlm: yourDeposit === null ? null : stroopsToXlm(BigInt(yourDeposit)),
    policy: policy
      ? {
          agent: policy.agent,
          maxPerHarvestStroops: String(policy.max_per_harvest),
          maxPerHarvestXlm: stroopsToXlm(BigInt(policy.max_per_harvest)),
          thresholdBps: Number(policy.threshold_bps),
          expiry: Number(policy.expiry),
        }
      : null,
    explorerUrl: `https://stellar.expert/explorer/testnet/contract/${cid}`,
  };
}

/**
 * Build an unsigned, simulated+assembled deposit invocation for the
 * connected wallet to sign in Varial Wallet. Source = user address, so the
 * wallet signature also satisfies the contract's from.require_auth().
 */
export async function buildDepositXdr(address: unknown, amount: unknown, contractId: unknown = VAULT_CONTRACT_ID) {
  const cid = validateContractId(contractId ?? VAULT_CONTRACT_ID);
  const vault = new Contract(cid);
  const from = validateAddress(address);
  const stroops = parseAmountToStroops(amount);
  let account;
  try {
    account = await server.getAccount(from);
  } catch {
    throw new WalletError(
      "Account not found on Stellar testnet. Fund it first (Varial Wallet testnet faucet / Friendbot), then retry.",
      404,
    );
  }
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(
      vault.call(
        "deposit",
        new Address(from).toScVal(),
        nativeToScVal(stroops, { type: "i128" }),
      ),
    )
    .setTimeout(180)
    .build();
  let prepared;
  try {
    prepared = await server.prepareTransaction(tx);
  } catch (err) {
    throw new WalletError(
      `Deposit simulation failed (check balance covers amount + fees/reserve): ${(err as Error).message}`,
      502,
    );
  }
  return {
    xdr: prepared.toXDR(),
    networkPassphrase: NETWORK_PASSPHRASE,
    contractId: cid,
    amountXlm: stroopsToXlm(stroops),
    amountStroops: stroops.toString(),
  };
}

/** Submit a wallet-signed deposit XDR and wait for the result. */
export async function submitSignedXdr(signedXdr: unknown) {
  if (typeof signedXdr !== "string" || signedXdr.length < 20 || signedXdr.length > 100_000) {
    throw new WalletError("Invalid signed transaction XDR.");
  }
  let tx: Transaction;
  try {
    tx = new Transaction(signedXdr, NETWORK_PASSPHRASE);
  } catch {
    throw new WalletError("Could not parse signed XDR for Stellar testnet.");
  }
  if (tx.signatures.length === 0) {
    throw new WalletError("Transaction is not signed. Approve it in Varial Wallet first.");
  }
  const sent = await server.sendTransaction(tx);
  if (sent.status === "ERROR") {
    throw new WalletError(`Submission rejected: ${JSON.stringify(sent.errorResult)}`, 502);
  }
  for (let i = 0; i < 30; i++) {
    const result = await server.getTransaction(sent.hash);
    if (result.status === "SUCCESS") {
      return {
        hash: sent.hash,
        status: "SUCCESS",
        ledger: result.ledger,
        explorerUrl: `https://stellar.expert/explorer/testnet/tx/${sent.hash}`,
      };
    }
    if (result.status === "FAILED") {
      throw new WalletError(`Deposit failed on-chain: ${sent.hash}`, 502);
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  return {
    hash: sent.hash,
    status: "PENDING",
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${sent.hash}`,
  };
}

export const FRIENDBOT_URL = "https://friendbot.stellar.org";
const FRIENDBOT_COOLDOWN_MS = 60_000;
const friendbotAttempts = new Map<string, number>();

type FetchLike = typeof fetch;

/**
 * Fund a connected testnet account via Friendbot (server-side proxy, so the
 * browser never hits CORS). Testnet only: the address is validated, an
 * already-funded account is reported instead of re-funding, and repeat calls
 * for the same address are cooled down to stay friendly to Friendbot limits.
 */
export async function fundWithFriendbot(
  address: unknown,
  fetchImpl: FetchLike = fetch,
  now: () => number = Date.now,
) {
  const addr = validateAddress(address);
  const last = friendbotAttempts.get(addr) ?? 0;
  if (now() - last < FRIENDBOT_COOLDOWN_MS) {
    throw new WalletError(
      "Friendbot was just asked for this address. Wait a minute, then check your balance.",
      429,
    );
  }
  // Already funded? Report balance instead of asking Friendbot again.
  try {
    const acct = await fetchImpl(`${HORIZON_URL}/accounts/${encodeURIComponent(addr)}`);
    if (acct.ok) {
      const j = (await acct.json()) as { balances?: { asset_type: string; balance: string }[] };
      const native = (j.balances ?? []).find((b) => b.asset_type === "native");
      return {
        status: "already-funded",
        address: addr,
        balanceXlm: native?.balance ?? "0",
        message: "This testnet account already has XLM — no Friendbot top-up needed.",
      };
    }
    if (acct.status !== 404) throw new Error(`Horizon ${acct.status}`);
  } catch (err) {
    if (err instanceof WalletError) throw err;
    throw new WalletError("Could not check the testnet account balance. Try again shortly.", 502);
  }
  friendbotAttempts.set(addr, now());
  let res: Response;
  try {
    res = await fetchImpl(`${FRIENDBOT_URL}/?addr=${encodeURIComponent(addr)}`);
  } catch {
    throw new WalletError("Friendbot is unreachable right now. Try again in a minute.", 502);
  }
  if (res.status === 429) {
    throw new WalletError("Friendbot rate limit hit. Wait a minute and try again.", 429);
  }
  if (!res.ok) {
    throw new WalletError(
      `Friendbot could not fund this account (HTTP ${res.status}). It may already be funded — refresh your balance.`,
      502,
    );
  }
  let hash: string | null = null;
  try {
    const j = (await res.json()) as { hash?: string };
    hash = typeof j.hash === "string" ? j.hash : null;
  } catch { /* Friendbot funded but returned no JSON body we can parse. */ }
  return {
    status: "funded",
    address: addr,
    hash,
    explorerUrl: hash ? `https://stellar.expert/explorer/testnet/tx/${hash}` : null,
    message: "Friendbot sent free test XLM to your wallet.",
  };
}

/** Auto-read holdings (native XLM + trustlines) from Horizon testnet. */
export async function readHoldings(address: unknown, fetchImpl: FetchLike = fetch) {
  const addr = validateAddress(address);
  const res = await fetchImpl(`${HORIZON_URL}/accounts/${encodeURIComponent(addr)}`);
  if (res.status === 404) {
    return { address: addr, funded: false, holdings: [], message: "Account not funded on testnet yet — use Friendbot." };
  }
  if (!res.ok) throw new WalletError(`Horizon holdings read failed: HTTP ${res.status}`, 502);
  const j = (await res.json()) as { balances?: Record<string, unknown>[] };
  const { parseHoldings } = await import("../agent/src/insights.ts");
  return { address: addr, funded: true, holdings: parseHoldings(j) };
}

async function buildInvokeXdr(address: unknown, contractId: string, method: string, args: xdr.ScVal[] = []) {
  const from = validateAddress(address);
  let account;
  try { account = await server.getAccount(from); }
  catch { throw new WalletError("Account not found on Stellar testnet. Fund it first, then retry.", 404); }
  const contract = new Contract(contractId);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(contract.call(method, ...args))
    .setTimeout(180)
    .build();
  try {
    const prepared = await server.prepareTransaction(tx);
    return { xdr: prepared.toXDR(), networkPassphrase: NETWORK_PASSPHRASE, contractId, method };
  } catch (err) {
    throw new WalletError(
      `${method} simulation failed — check the vault exists and you are allowed to do this (pause is owner-only; withdraw is limited to your own deposit). (${(err as Error).message})`, 502);
  }
}

/** Owner kill switch: pause / unpause the vault (wallet-signed). */
export async function buildPauseXdr(address: unknown, paused: boolean, contractId: unknown = VAULT_CONTRACT_ID) {
  const cid = validateContractId(contractId ?? VAULT_CONTRACT_ID);
  if (cid === VAULT_CONTRACT_ID && validateAddress(address) !== SHARED_VAULT_OWNER) {
    throw new WalletError(
      "Only the vault owner can pause. This is the shared demo vault (owner-only pause) — create your own vault to control pause yourself.", 403);
  }
  return buildInvokeXdr(address, cid, paused ? "pause" : "unpause");
}

/**
 * Per-user vault, step 1: create a fresh LossBook vault contract from the
 * already-uploaded WASM hash. User signs; server submits. The new contract
 * ID is derived deterministically from deployer + salt and returned so the
 * browser can store it and run step 2 (initialize).
 */
export async function buildCreateVaultXdr(address: unknown) {
  const from = validateAddress(address);
  let account;
  try { account = await server.getAccount(from); }
  catch { throw new WalletError("Account not found on Stellar testnet. Fund it first (Friendbot), then retry.", 404); }
  const salt = Buffer.from(crypto.getRandomValues(new Uint8Array(32)));
  const op = Operation.createCustomContract({
    address: new Address(from),
    wasmHash: Buffer.from(VAULT_WASM_HASH, "hex"),
    salt,
  });
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(op)
    .setTimeout(180)
    .build();
  let prepared;
  let simulatedId: string | null = null;
  try {
    const sim = await server.simulateTransaction(tx);
    if (!rpc.Api.isSimulationError(sim) && sim.result?.retval) {
      const v = scValToNative(sim.result.retval);
      if (typeof v === "string" && StrKey.isValidContract(v)) simulatedId = v;
    }
    prepared = await server.prepareTransaction(tx);
  }
  catch (err) { throw new WalletError(`Create-vault simulation failed: ${(err as Error).message}`, 502); }
  // Deterministic contract ID for deployer+salt (same derivation the network uses).
  const { hash } = await import("@stellar/stellar-sdk");
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(NETWORK_PASSPHRASE)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(from).toScAddress(), salt }),
      ),
    }),
  );
  const contractId = simulatedId ?? StrKey.encodeContract(hash(preimage.toXDR()));
  return { xdr: prepared.toXDR(), networkPassphrase: NETWORK_PASSPHRASE, contractId, wasmHash: VAULT_WASM_HASH };
}

/** Per-user vault, step 2: initialize with owner = user, capped agent policy. */
export async function buildInitializeVaultXdr(address: unknown, contractId: unknown) {
  const owner = validateAddress(address);
  const cid = validateContractId(contractId);
  const expiry = Math.floor(Date.now() / 1000) + 180 * 86_400;
  return buildInvokeXdr(owner, cid, "initialize", [
    new Address(owner).toScVal(),
    new Address(XLM_SAC).toScVal(),
    new Address(AGENT_PUBLIC).toScVal(),
    nativeToScVal(100n * 10_000_000n, { type: "i128" }), // max 100 XLM / harvest
    nativeToScVal(1000, { type: "u32" }), // >=10% loss threshold
    nativeToScVal(BigInt(expiry), { type: "u64" }),
    new Address(SOROSWAP_ROUTER).toScVal(),
    new Address(USDC_SAC).toScVal(),
  ]);
}

/** Withdraw your own credited deposit (any depositor, even while paused). */
export async function buildWithdrawXdr(address: unknown, amount: unknown, contractId: unknown = VAULT_CONTRACT_ID) {
  const cid = validateContractId(contractId ?? VAULT_CONTRACT_ID);
  const from = validateAddress(address);
  const stroops = parseAmountToStroops(amount);
  const result = await buildInvokeXdr(from, cid, "withdraw_own", [
    new Address(from).toScVal(),
    nativeToScVal(stroops, { type: "i128" }),
  ]);
  return { ...result, amountXlm: stroopsToXlm(stroops), amountStroops: stroops.toString() };
}
