import { Address, BASE_FEE, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

/**
 * Direct-from-vault harvest swap (vault v3).
 *
 * The agent signs ONE transaction invoking `harvest_swap` on the user's
 * vault. Inside that transaction the vault itself calls the Soroswap router
 * (sell XLM->USDC, buy back USDC->XLM, atomically), authorizing only the
 * exact token transfer to the exact pair. No agent-account float is used;
 * the agent only pays the network fee. Slippage floors come from on-chain
 * router quotes (router_get_amounts_out) minus a tolerance.
 */
export const TESTNET_ROUTER = "CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD";
export const TESTNET_USDC = "CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F";
export const TESTNET_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
const RPC_URL = "https://soroban-testnet.stellar.org";
export const stroops = (n: number) => BigInt(Math.round(n * 10_000_000));
export const unstroops = (v: bigint) => Number(v) / 10_000_000;
/** Slippage floor: quote minus tolerance bps (default 1%). */
export const minOut = (quoted: bigint, slippageBps = 100) =>
  (quoted * BigInt(10_000 - slippageBps)) / 10_000n;

export interface VaultSwapResult {
  txHash: string;
  receiptId: number;
  amountInXlm: number;
  proceedsUsdc: number;
  xlmReturned: number;
  note: string;
}

function agentKeypair(): Keypair {
  const secret = process.env.LOSSBOOK_AGENT_SECRET;
  if (!secret) throw new Error("agent secret not configured for vault swap");
  return Keypair.fromSecret(secret);
}

async function simulate(server: rpc.Server, source: string, op: xdr.Operation) {
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`simulation failed: ${sim.error}`);
  return scValToNative(sim.result!.retval);
}

export async function routerQuoteOut(
  amountIn: bigint, tokenIn: string, tokenOut: string,
  router = process.env.SOROSWAP_ROUTER ?? TESTNET_ROUTER,
  source = process.env.LOSSBOOK_AGENT_PUBLIC ?? "GDH2636GEZKFSOU6MRDLTVE6DY3DE5NOMCGQT4X7OREZ5AS3YESQMRJF",
): Promise<bigint> {
  const server = new rpc.Server(RPC_URL);
  const path = xdr.ScVal.scvVec([new Address(tokenIn).toScVal(), new Address(tokenOut).toScVal()]);
  const amounts = await simulate(server, source,
    new Contract(router).call("router_get_amounts_out", nativeToScVal(amountIn, { type: "i128" }), path));
  const out = Array.isArray(amounts) ? amounts[amounts.length - 1] : null;
  if (typeof out !== "bigint" || out <= 0n) throw new Error("Soroswap router returned no quote");
  return out;
}

async function submit(server: rpc.Server, kp: Keypair, op: xdr.Operation, label: string) {
  const account = await server.getAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(op).setTimeout(120).build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(kp);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`${label} rejected: ${JSON.stringify(sent.errorResult)}`);
  for (let i = 0; i < 45; i++) {
    const r = await server.getTransaction(sent.hash);
    if (r.status === "SUCCESS") return { hash: sent.hash, returnValue: r.returnValue ? scValToNative(r.returnValue) : null };
    if (r.status === "FAILED") throw new Error(`${label} failed on-chain: ${sent.hash}`);
    await new Promise((res) => setTimeout(res, 2000));
  }
  throw new Error(`${label} timed out: ${sent.hash}`);
}

export async function executeVaultHarvestSwap(args: {
  contractId: string; depositor: string; amountXlm: number; sellOnly: boolean;
  lossBookedUsd: number; priceUsd: number; lotRef: string; slippageBps?: number;
}): Promise<VaultSwapResult> {
  const kp = agentKeypair();
  const router = process.env.SOROSWAP_ROUTER ?? TESTNET_ROUTER;
  const usdc = process.env.SOROSWAP_ASSET_OUT ?? TESTNET_USDC;
  const amount = stroops(args.amountXlm);
  const quotedUsdc = await routerQuoteOut(amount, TESTNET_XLM_SAC, usdc, router, kp.publicKey());
  const minUsdc = minOut(quotedUsdc, args.slippageBps);
  let minXlmBack = 0n;
  if (!args.sellOnly) {
    const quotedBack = await routerQuoteOut(quotedUsdc, usdc, TESTNET_XLM_SAC, router, kp.publicKey());
    minXlmBack = minOut(quotedBack, args.slippageBps);
  }
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
  const server = new rpc.Server(RPC_URL);
  const op = new Contract(args.contractId).call("harvest_swap",
    new Address(kp.publicKey()).toScVal(),
    new Address(args.depositor).toScVal(),
    nativeToScVal(amount, { type: "i128" }),
    nativeToScVal(minUsdc, { type: "i128" }),
    nativeToScVal(minXlmBack, { type: "i128" }),
    nativeToScVal(deadline, { type: "u64" }),
    nativeToScVal(args.sellOnly, { type: "bool" }),
    nativeToScVal(stroops(args.lossBookedUsd), { type: "i128" }),
    nativeToScVal(stroops(args.priceUsd), { type: "i128" }),
    nativeToScVal(args.lotRef.slice(0, 9), { type: "symbol" }));
  const { hash, returnValue } = await submit(server, kp, op, "vault harvest_swap");
  const r = (returnValue ?? {}) as Record<string, unknown>;
  return {
    txHash: hash,
    receiptId: Number(r.receipt_id ?? -1),
    amountInXlm: args.amountXlm,
    proceedsUsdc: typeof r.proceeds_usdc === "bigint" ? unstroops(r.proceeds_usdc) : unstroops(quotedUsdc),
    xlmReturned: typeof r.xlm_returned === "bigint" ? unstroops(r.xlm_returned) : 0,
    note: args.sellOnly
      ? "Sold directly from your vault via Soroswap router; proceeds parked as pending USDC in the vault for the scheduled buyback."
      : "Sold and bought back directly from your vault via Soroswap router in one atomic transaction; your credit dropped only by the actual spread.",
  };
}

export async function executeVaultBuyback(args: {
  contractId: string; depositor: string; usdcAmount: number; lotRef: string; slippageBps?: number;
}): Promise<{ txHash: string; xlmReturned: number }> {
  const kp = agentKeypair();
  const router = process.env.SOROSWAP_ROUTER ?? TESTNET_ROUTER;
  const usdc = process.env.SOROSWAP_ASSET_OUT ?? TESTNET_USDC;
  const amount = stroops(args.usdcAmount);
  const quoted = await routerQuoteOut(amount, usdc, TESTNET_XLM_SAC, router, kp.publicKey());
  const deadline = BigInt(Math.floor(Date.now() / 1000) + 300);
  const server = new rpc.Server(RPC_URL);
  const op = new Contract(args.contractId).call("harvest_buyback",
    new Address(kp.publicKey()).toScVal(),
    new Address(args.depositor).toScVal(),
    nativeToScVal(amount, { type: "i128" }),
    nativeToScVal(minOut(quoted, args.slippageBps), { type: "i128" }),
    nativeToScVal(deadline, { type: "u64" }),
    nativeToScVal(args.lotRef.slice(0, 9), { type: "symbol" }));
  const { hash, returnValue } = await submit(server, kp, op, "vault harvest_buyback");
  return { txHash: hash, xlmReturned: typeof returnValue === "bigint" ? unstroops(returnValue) : unstroops(quoted) };
}
