import { createHash } from "node:crypto";
import { applyHarvest, evaluateHarvest } from "./fifo.ts";
import { fetchPrice } from "./price.ts";
import { fetchAgentBalanceXlm, liveSwapSettings, planLiveSwap } from "./live-swap.ts";
import { executeHarvestSwap, soroswapConfig } from "./soroswap.ts";
import { anchorRunProof } from "./stellar.ts";
import { loadState, saveState, taxCsvPath } from "./store.ts";
import type { HarvestDecision, RunRecord } from "./types.ts";

/**
 * Idempotency key for a harvest: the exact FIFO lots + amounts + cost basis.
 * The same lots can never be harvested twice, even if the scheduler retries,
 * two ticks overlap, or the process restarts mid-run. A rebuy creates a new
 * lot id, so a genuinely new harvest later gets a different key.
 */
export function harvestKey(decision: HarvestDecision): string | null {
  if (decision.action !== "harvest") return null;
  const canonical = decision.lotsConsumed
    .map((c) => `${c.lotId}:${c.amount}:${c.costPerUnitUsd}`)
    .sort()
    .join("|");
  return createHash("sha256").update(canonical).digest("hex").slice(0, 32);
}

/** One agent run: price check -> FIFO decision -> swap -> proof anchor -> persist. */
export async function runOnce(mode: "demo" | "live-testnet"): Promise<RunRecord> {
  const state = await loadState();
  const price = await fetchPrice(state.policy.asset);
  let decision = evaluateHarvest(state.lots, state.policy, price);
  const key = harvestKey(decision);
  let swap: RunRecord["swap"] = null;

  if (decision.action === "harvest" && key && state.harvestedKeys.includes(key)) {
    decision = {
      ...decision,
      action: "skip",
      reason: `Idempotency guard: lots ${decision.lotsConsumed.map((c) => c.lotId).join(", ")} were already harvested (key ${key}); refusing to double-harvest.`,
      newLot: null,
    };
  } else if (decision.action === "harvest") {
    const cfg = soroswapConfig();
    const settings = liveSwapSettings();
    const balance = settings.enabled && cfg.from ? await fetchAgentBalanceXlm(cfg.from) : null;
    const plan = planLiveSwap({
      settings,
      lotAmountXlm: decision.amount,
      runs: state.runs,
      hasApiKey: Boolean(cfg.apiKey),
      hasAgentSecret: Boolean(process.env.LOSSBOOK_AGENT_SECRET),
      hasAssetOut: Boolean(cfg.assetOut),
      hasAgentPublic: Boolean(cfg.from),
      agentBalanceXlm: balance,
    });
    if (plan.action === "skip") {
      // Fail-closed: enabled but cannot safely swap -> book nothing.
      decision = { ...decision, action: "skip", reason: plan.reason, newLot: null };
    } else if (plan.action === "live") {
      try {
        const result = await executeHarvestSwap(cfg, { amountUnits: plan.swapAmountXlm });
        swap = {
          mode: result.mode,
          sellTxHash: result.sellTxHash,
          rebuyTxHash: result.rebuyTxHash,
          swapAmountXlm: plan.swapAmountXlm,
          note: `${plan.reason} ${result.note}`,
        };
      } catch (err) {
        decision = {
          ...decision,
          action: "skip",
          reason: `Harvest aborted, loss NOT booked: swap execution failed — ${(err as Error).message}`,
          newLot: null,
        };
      }
    } else {
      swap = {
        mode: "simulated",
        sellTxHash: null,
        rebuyTxHash: null,
        note: "Simulated swap (disclosed): LOSSBOOK_LIVE_SWAP=1 + SOROSWAP_API_KEY enables capped live testnet swaps (max LOSSBOOK_MAX_SWAP_XLM per harvest).",
      };
    }
  }

  const record: RunRecord = {
    runId: `run-${new Date().toISOString().replaceAll(/[:.]/g, "-")}`,
    startedAt: new Date().toISOString(),
    price,
    decision,
    proofTxHash: null,
    proofExplorerUrl: null,
    mode,
    idempotencyKey: decision.action === "harvest" ? key : null,
    swap,
  };

  try {
    if (process.env.LOSSBOOK_SKIP_ANCHOR === "1") throw new Error("anchoring skipped (LOSSBOOK_SKIP_ANCHOR=1)");
    const proof = await Promise.race([
      anchorRunProof(record),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("proof anchoring timed out after 45s")), 45_000),
      ),
    ]);
    record.proofTxHash = proof.txHash;
    record.proofExplorerUrl = proof.explorerUrl;
  } catch (err) {
    console.warn(`Proof anchoring failed (run still logged locally): ${(err as Error).message}`);
  }

  if (decision.action === "harvest" && key) state.harvestedKeys.push(key);
  state.lots = applyHarvest(state.lots, decision);
  state.runs.push(record);
  state.lastRunAt = record.startedAt;
  await saveState(state);
  return record;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const record = await runOnce("live-testnet");
  console.log(JSON.stringify(record, null, 2));
  console.log(`Tax CSV: ${taxCsvPath}`);
}
