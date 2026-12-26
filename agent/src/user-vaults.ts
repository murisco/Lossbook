import { createHash } from "node:crypto";
import { Address, BASE_FEE, Contract, Keypair, Networks, TransactionBuilder, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { applyHarvest, evaluateHarvest } from "./fifo.ts";
import { fetchPrice } from "./price.ts";
import { fetchAgentBalanceXlm, liveSwapSettings, planLiveSwap } from "./live-swap.ts";
import { executeHarvestSwap, executeSwapLeg, soroswapConfig } from "./soroswap.ts";
import { executeVaultBuyback, executeVaultHarvestSwap, type VaultSwapResult } from "./vault-swap.ts";
import { loadState, saveState, type BookState } from "./store.ts";
import { countryMode } from "./countries.ts";
import type { Lot, Policy, PriceQuote, RunRecord, UserVaultRegistration } from "./types.ts";

export interface VaultOnChain {
  contractId: string; balanceXlm: string; yourDepositXlm: string | null; paused: boolean;
  policy: { agent: string; maxPerHarvestXlm: string; thresholdBps: number; expiry: number } | null;
}
export interface UserVaultDeps {
  readVault: (contractId: string, owner: string) => Promise<VaultOnChain>;
  price?: () => Promise<PriceQuote>;
  swap?: (amount: number, delayed: boolean) => Promise<{ mode: "simulated" | "live-testnet"; sellTxHash: string | null; rebuyTxHash: string | null; note: string }>;
  recordHarvest?: (reg: UserVaultRegistration, amount: number, proceeds: number, loss: number, price: number, lotRef: string) => Promise<string>;
  vaultSwap?: (args: { contractId: string; depositor: string; amountXlm: number; sellOnly: boolean; lossBookedUsd: number; priceUsd: number; lotRef: string }) => Promise<VaultSwapResult>;
  vaultBuyback?: (args: { contractId: string; depositor: string; usdcAmount: number; lotRef: string }) => Promise<{ txHash: string; xlmReturned: number }>;
  agentPublic?: string;
  now?: Date;
}
export const AGENT_PUBLIC = () => process.env.LOSSBOOK_AGENT_PUBLIC ?? "GDH2636GEZKFSOU6MRDLTVE6DY3DE5NOMCGQT4X7OREZ5AS3YESQMRJF";
export const registrationId = (owner: string, contractId: string) =>
  createHash("sha256").update(`${owner}:${contractId}`).digest("hex").slice(0, 16);

export function upsertRegistration(state: BookState, input: {
  owner: string; contractId: string; shared: boolean; country: string; lot: Lot; now?: Date;
}): UserVaultRegistration {
  const now = (input.now ?? new Date()).toISOString();
  let reg = state.userVaults.find((r) => r.owner === input.owner && r.contractId === input.contractId);
  if (!reg) {
    reg = { id: registrationId(input.owner, input.contractId), owner: input.owner, contractId: input.contractId,
      shared: input.shared, country: countryMode(input.country).code, lots: [], harvestedKeys: [], scheduledRebuys: [],
      createdAt: now, updatedAt: now, lastCheckAt: null, nextCheckAt: now, lastResult: null, lastRunId: null };
    state.userVaults.push(reg);
  }
  reg.country = countryMode(input.country).code; reg.shared = input.shared; reg.updatedAt = now;
  const same = reg.lots.some((l) => l.amount === input.lot.amount && l.costPerUnitUsd === input.lot.costPerUnitUsd && l.acquiredAt === input.lot.acquiredAt);
  if (!same) reg.lots.push(input.lot);
  if (!reg.nextCheckAt) reg.nextCheckAt = now;
  return reg;
}

export function verifyVault(reg: UserVaultRegistration, v: VaultOnChain, agent = AGENT_PUBLIC()): string | null {
  if (!v.policy) return "Vault is not initialized yet, so the agent cannot monitor it.";
  if (v.policy.agent !== agent) return "This vault does not authorize the LossBook agent, so nothing was done.";
  if (!(Number(v.yourDepositXlm ?? 0) > 0)) return "No deposit from your wallet is in this vault yet, so there is nothing to monitor. Deposit first, then check again.";
  if (!(Number(v.balanceXlm) > 0)) return "Vault balance is empty, so nothing was done.";
  if (v.policy.expiry * 1000 <= Date.now()) return "Vault permission has expired, so the agent did nothing.";
  return null;
}

async function realRecordHarvest(reg: UserVaultRegistration, amount: number, proceeds: number, loss: number, price: number, lotRef: string): Promise<string> {
  const secret = process.env.LOSSBOOK_AGENT_SECRET;
  if (!secret) throw new Error("agent secret not configured");
  const kp = Keypair.fromSecret(secret);
  if (kp.publicKey() !== AGENT_PUBLIC()) throw new Error("agent key does not match authorized agent");
  const server = new rpc.Server("https://soroban-testnet.stellar.org");
  const account = await server.getAccount(kp.publicKey());
  const stroops = (n: number) => BigInt(Math.round(n * 10_000_000));
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(reg.contractId).call("record_harvest",
      new Address(kp.publicKey()).toScVal(), nativeToScVal(stroops(amount), { type: "i128" }),
      nativeToScVal(stroops(proceeds), { type: "i128" }), nativeToScVal(stroops(loss), { type: "i128" }),
      nativeToScVal(stroops(price), { type: "i128" }), nativeToScVal(lotRef.slice(0, 9), { type: "symbol" })))
    .setTimeout(120).build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(kp);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`record_harvest rejected: ${JSON.stringify(sent.errorResult)}`);
  for (let i = 0; i < 30; i++) {
    const r = await server.getTransaction(sent.hash);
    if (r.status === "SUCCESS") return sent.hash;
    if (r.status === "FAILED") throw new Error(`record_harvest failed on-chain: ${sent.hash}`);
    await new Promise((res) => setTimeout(res, 2000));
  }
  return sent.hash;
}

export async function checkUserVault(state: BookState, reg: UserVaultRegistration, deps: UserVaultDeps): Promise<RunRecord> {
  const now = deps.now ?? new Date();
  // Delayed buybacks due: spend pending USDC in the vault back to XLM.
  for (const due of reg.scheduledRebuys.filter((r) => r.status === "scheduled" && r.dueAt <= now.toISOString())) {
    try {
      const buyback = deps.vaultBuyback ?? ((a) => executeVaultBuyback(a));
      if (!deps.vaultBuyback && !(liveSwapSettings().enabled && process.env.LOSSBOOK_AGENT_SECRET)) throw new Error("live swaps off");
      const r = await buyback({ contractId: reg.contractId, depositor: reg.owner, usdcAmount: due.proceedsUsdc ?? 0, lotRef: due.id });
      due.status = "done"; due.rebuyTxHash = r.txHash;
      due.note = `Buyback settled directly in your vault: ${r.xlmReturned} XLM credited back to you.`;
      reg.lots.push({ id: `lot-rebuy-${due.id}`, asset: "XLM", amount: r.xlmReturned, costPerUnitUsd: 0, acquiredAt: now.toISOString() });
    } catch (e) {
      due.note = `Scheduled buyback not settled yet, pending USDC stays in your vault: ${(e as Error).message}`;
    }
  }
  const price = deps.price ? await deps.price() : await fetchPrice("XLM");
  const vault = await deps.readVault(reg.contractId, reg.owner);
  const problem = verifyVault(reg, vault, deps.agentPublic);
  const deposit = Number(vault.yourDepositXlm ?? 0);
  const policy: Policy = {
    country: reg.country, asset: "XLM",
    maxPerHarvest: Math.max(0, Math.min(Number(vault.policy?.maxPerHarvestXlm ?? 100), deposit, Number(vault.balanceXlm || 0))),
    thresholdBps: vault.policy?.thresholdBps ?? 1000,
    expiry: vault.policy ? new Date(vault.policy.expiry * 1000).toISOString() : now.toISOString(),
    paused: vault.paused, taxRateBps: 1800, estCostBps: 60,
  };
  let decision = problem
    ? { ...evaluateHarvest([], policy, price, now), reason: problem }
    : evaluateHarvest(reg.lots, policy, price, now);
  const key = decision.action === "harvest"
    ? createHash("sha256").update(reg.id + "|" + decision.lotsConsumed.map((c) => `${c.lotId}:${c.amount}:${c.costPerUnitUsd}`).sort().join("|")).digest("hex").slice(0, 32)
    : null;
  let swap: RunRecord["swap"] = null;
  let proofTxHash: string | null = null;
  if (decision.action === "harvest" && key && reg.harvestedKeys.includes(key)) {
    decision = { ...decision, action: "skip", reason: "This purchase was already harvested in your vault, so it was not booked twice.", newLot: null };
  } else if (decision.action === "harvest") {
    if (deps.swap) {
      try {
        const r = await deps.swap(Math.min(decision.amount, liveSwapSettings().maxSwapXlm), decision.rebuyMode === "delayed-31d");
        swap = { ...r, swapAmountXlm: Math.min(decision.amount, liveSwapSettings().maxSwapXlm) };
      } catch (e) {
        decision = { ...decision, action: "skip", reason: `Harvest aborted, loss NOT booked: swap failed — ${(e as Error).message}`, newLot: null };
      }
    } else {
      const cfg = soroswapConfig(); const settings = liveSwapSettings();
      const today = now.toISOString().slice(0, 10);
      const liveToday = state.runs.filter((r) => r.startedAt.slice(0, 10) === today && r.decision.action === "harvest" && r.swap?.mode === "live-testnet").length;
      const swapAmount = Math.min(decision.amount, settings.maxSwapXlm, deposit);
      if (!settings.enabled) {
        swap = { mode: "simulated", sellTxHash: null, rebuyTxHash: null, note: "Simulated swap (disclosed, live swaps off)." };
      } else if (!process.env.LOSSBOOK_AGENT_SECRET || swapAmount < 0.1 || liveToday >= settings.dailyCap) {
        decision = { ...decision, action: "skip", newLot: null,
          reason: liveToday >= settings.dailyCap
            ? `Daily live-harvest limit reached (${liveToday}/${settings.dailyCap}), so nothing was booked.`
            : "Live swap setup is incomplete, so the safety stop kept the loss unbooked." };
      } else {
        // Preferred: swap directly from the user's vault (v3, atomic).
        try {
          const vaultSwap = deps.vaultSwap ?? ((a) => executeVaultHarvestSwap(a));
          const scale = decision.amount > 0 ? swapAmount / decision.amount : 1;
          const r = await vaultSwap({ contractId: reg.contractId, depositor: reg.owner, amountXlm: swapAmount,
            sellOnly: decision.rebuyMode === "delayed-31d",
            lossBookedUsd: decision.realisedLossUsd * scale, priceUsd: price.priceUsd, lotRef: key ?? "userlot" });
          proofTxHash = r.txHash;
          if (decision.rebuyMode === "delayed-31d") decision = { ...decision, proceedsUsd: r.proceedsUsdc };
          swap = { mode: "live-testnet", sellTxHash: r.txHash,
            rebuyTxHash: decision.rebuyMode === "delayed-31d" ? null : r.txHash,
            swapAmountXlm: swapAmount,
            note: `Live swap capped at ${swapAmount} XLM (maximum ${settings.maxSwapXlm} XLM per swap, ${liveToday + 1}/${settings.dailyCap} today). ${r.note} Proceeds ${r.proceedsUsdc} USDC${r.xlmReturned ? `, ${r.xlmReturned} XLM back` : ""}, receipt #${r.receiptId} on your vault, one transaction.` };
        } catch (e) {
          const msg = (e as Error).message;
          if (!/harvest_swap|SwapNotConfigured|not.*function|Missing/i.test(msg)) {
            decision = { ...decision, action: "skip", reason: `Harvest aborted, loss NOT booked: vault swap failed — ${msg}`, newLot: null };
          } else {
            // Older v2 vault without harvest_swap: disclosed agent-account fallback.
            try {
              const balance = cfg.from ? await fetchAgentBalanceXlm(cfg.from) : null;
              const plan = planLiveSwap({ settings, lotAmountXlm: decision.amount, runs: state.runs,
                hasApiKey: Boolean(cfg.apiKey), hasAgentSecret: Boolean(process.env.LOSSBOOK_AGENT_SECRET),
                hasAssetOut: Boolean(cfg.assetOut), hasAgentPublic: Boolean(cfg.from), agentBalanceXlm: balance });
              if (plan.action !== "live") throw new Error(plan.reason);
              const r = decision.rebuyMode === "delayed-31d"
                ? await executeSwapLeg(cfg, { leg: "sell-only", amountUnits: plan.swapAmountXlm })
                : await executeHarvestSwap(cfg, { amountUnits: plan.swapAmountXlm });
              swap = { mode: r.mode, sellTxHash: r.sellTxHash, rebuyTxHash: r.rebuyTxHash, swapAmountXlm: plan.swapAmountXlm,
                note: `This vault predates direct vault swaps, so the capped agent-account fallback ran; receipt is recorded on your vault. Create a fresh vault for direct-from-vault swaps. ${r.note}` };
            } catch (e2) {
              decision = { ...decision, action: "skip", reason: `Harvest aborted, loss NOT booked: swap failed — ${(e2 as Error).message}`, newLot: null };
            }
          }
        }
      }
    }
    if (decision.action === "harvest" && !proofTxHash) {
      try {
        proofTxHash = deps.recordHarvest
          ? await deps.recordHarvest(reg, decision.amount, decision.proceedsUsd, decision.realisedLossUsd, price.priceUsd, key ?? "userlot")
          : await realRecordHarvest(reg, decision.amount, decision.proceedsUsd, decision.realisedLossUsd, price.priceUsd, key ?? "userlot");
      } catch (e) {
        swap = swap ? { ...swap, note: `${swap.note} Vault receipt recording failed: ${(e as Error).message}` } : swap;
      }
    }
  }
  const record: RunRecord = {
    runId: `user-${reg.id}-${now.toISOString().replaceAll(/[:.]/g, "-")}`, startedAt: now.toISOString(), price, decision,
    proofTxHash, proofExplorerUrl: proofTxHash ? `https://stellar.expert/explorer/testnet/tx/${proofTxHash}` : null,
    mode: swap?.mode === "live-testnet" ? "live-testnet" : "demo",
    idempotencyKey: decision.action === "harvest" ? key : null, swap,
    scope: { kind: "user-vault", label: reg.shared ? "User vault (shared)" : "User vault", owner: reg.owner, contractId: reg.contractId, registrationId: reg.id },
  };
  if (decision.action === "harvest" && key) {
    reg.harvestedKeys.push(key);
    if (decision.rebuyMode === "delayed-31d" && decision.scheduledRebuyAt) {
      reg.scheduledRebuys.push({ id: key, createdAt: record.startedAt, dueAt: decision.scheduledRebuyAt, asset: "XLM",
        amountXlm: decision.amount, proceedsUsdc: decision.proceedsUsd, country: reg.country, status: "scheduled",
        note: "31-day mode: buyback scheduled; position in USDC until due." });
      state.scheduledRebuys.push(reg.scheduledRebuys.at(-1)!);
    }
  }
  reg.lots = applyHarvest(reg.lots, decision);
  reg.lastCheckAt = record.startedAt;
  reg.nextCheckAt = new Date(now.getTime() + 30 * 60_000).toISOString();
  reg.lastResult = `${decision.action.toUpperCase()}: ${decision.reason}`;
  reg.lastRunId = record.runId; reg.updatedAt = record.startedAt;
  state.runs.push(record);
  return record;
}

export async function checkDueUserVaults(deps: UserVaultDeps, forceId?: string): Promise<RunRecord[]> {
  const state = await loadState();
  const now = deps.now ?? new Date();
  const due = state.userVaults.filter((r) => forceId ? r.id === forceId : !r.nextCheckAt || r.nextCheckAt <= now.toISOString());
  const out: RunRecord[] = [];
  for (const reg of due) {
    try { out.push(await checkUserVault(state, reg, deps)); }
    catch (e) {
      reg.lastCheckAt = now.toISOString(); reg.nextCheckAt = new Date(now.getTime() + 30 * 60_000).toISOString();
      reg.lastResult = `SKIP: Could not verify your vault on-chain (${(e as Error).message}), so nothing was done.`;
    }
  }
  if (due.length) await saveState(state);
  return out;
}
export function publicRegistration(reg: UserVaultRegistration) {
  return { ...reg, monitoring: true, label: reg.shared ? "Monitoring your deposit in the shared vault" : "Monitoring your vault" };
}
