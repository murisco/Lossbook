import { countryMode, scheduledRebuyAt, type CountryCode } from "./countries.ts";
import { evaluateHarvest } from "./fifo.ts";
import type { Lot, Policy, PriceQuote, RunRecord } from "./types.ts";

/** Sample wallets for the no-wallet simulator. Public demo lots, clearly simulated. */
export const SAMPLE_WALLETS: { id: string; label: string; lots: Lot[] }[] = [
  {
    id: "sample-1",
    label: "Sample wallet 1 — early buyer",
    lots: [
      { id: "s1-a", asset: "XLM", amount: 12000, costPerUnitUsd: 0.52, acquiredAt: "2026-08-14" },
      { id: "s1-b", asset: "XLM", amount: 4000, costPerUnitUsd: 0.44, acquiredAt: "2026-10-02" },
    ],
  },
  {
    id: "sample-2",
    label: "Sample wallet 2 — steady saver",
    lots: [
      { id: "s2-a", asset: "XLM", amount: 3000, costPerUnitUsd: 0.41, acquiredAt: "2026-09-01" },
      { id: "s2-b", asset: "XLM", amount: 2500, costPerUnitUsd: 0.29, acquiredAt: "2026-11-18" },
    ],
  },
  {
    id: "sample-3",
    label: "Sample wallet 3 — bought the top",
    lots: [{ id: "s3-a", asset: "XLM", amount: 20000, costPerUnitUsd: 0.61, acquiredAt: "2026-07-21" }],
  },
];

export function simulateSamples(policy: Policy, price: PriceQuote, country: CountryCode, now = new Date()) {
  const mode = countryMode(country);
  const simPolicy: Policy = { ...policy, country, maxPerHarvest: Number.MAX_SAFE_INTEGER, paused: false };
  const wallets = SAMPLE_WALLETS.map((w) => {
    const d = evaluateHarvest(w.lots, simPolicy, price, now);
    return {
      id: w.id,
      label: w.label,
      lots: w.lots,
      action: d.action,
      reason: d.reason,
      amountXlm: d.amount,
      realisedLossUsd: d.action === "harvest" ? d.realisedLossUsd : 0,
      lossBps: d.lossBps,
      estBenefitUsd: d.estBenefitUsd,
      estCostUsd: d.estCostUsd,
      rebuyMode: mode.mode,
      scheduledRebuyAt: d.action === "harvest" ? scheduledRebuyAt(now, mode) : null,
    };
  });
  return {
    simulated: true,
    note: "Simulated preview on public sample lots — nothing was sent on-chain.",
    country: mode.code,
    countryLabel: mode.label,
    rebuyMode: mode.mode,
    price,
    wallets,
    totalWouldBookUsd: wallets.reduce((a, w) => a + w.realisedLossUsd, 0),
    coinsWithLoss: wallets.filter((w) => w.action === "harvest").length,
  };
}

/** One bar per agent run for the checks chart. */
export function chartData(runs: RunRecord[], missedRuns = 0) {
  return {
    missedRuns,
    bars: runs.map((r) => ({
      runId: r.runId,
      startedAt: r.startedAt,
      kind: r.decision.action === "harvest" ? "harvest" : "checked",
      decision: r.decision.action,
      lossBookedUsd: r.decision.action === "harvest" ? r.decision.realisedLossUsd : 0,
      priceUsd: r.price.priceUsd,
      priceSource: r.price.source,
      swapMode: r.swap?.mode ?? null,
      reason: r.decision.reason,
    })),
  };
}

export interface SafetyCheck { label: string; pass: boolean; detail: string }

/** Plain-English, rules-based explanation of a run from its recorded numbers. */
export function explainRun(
  run: RunRecord | undefined,
  policy: Policy,
  budget: { liveToday: number; dailyCap: number; maxSwapXlm: number },
): { headline: string; why: string; checks: SafetyCheck[]; label: string } {
  const label = "Rules-based explanation generated from the recorded numbers (not an AI opinion; the rules made the decision).";
  if (!run) return { headline: "No runs yet", why: "The agent has not checked yet.", checks: [], label };
  const d = run.decision;
  const mode = countryMode(d.country ?? policy.country);
  const checks: SafetyCheck[] = [
    {
      label: `Loss threshold ≥ ${(policy.thresholdBps / 100).toFixed(0)}% below cost`,
      pass: d.lossBps >= policy.thresholdBps,
      detail: d.amount > 0 ? `Lots were ${(d.lossBps / 100).toFixed(1)}% below cost.` : "No FIFO lot was far enough below cost.",
    },
    {
      label: "Estimated benefit beats swap cost",
      pass: d.estBenefitUsd > d.estCostUsd,
      detail: `Benefit $${d.estBenefitUsd.toFixed(2)} vs est. fees+slippage $${d.estCostUsd.toFixed(2)} (${(policy.estCostBps / 100).toFixed(2)}% of proceeds).`,
    },
    {
      label: "Per-harvest cap respected",
      pass: (run.swap?.swapAmountXlm ?? 0) <= budget.maxSwapXlm,
      detail: run.swap?.swapAmountXlm
        ? `Swapped ${run.swap.swapAmountXlm} XLM of a ${d.amount} XLM lot (cap ${budget.maxSwapXlm} XLM).`
        : `No live swap this run; live cap is ${budget.maxSwapXlm} XLM per harvest.`,
    },
    {
      label: "Daily live-harvest budget",
      pass: budget.liveToday <= budget.dailyCap,
      detail: `${budget.liveToday}/${budget.dailyCap} live harvests used today (UTC).`,
    },
    {
      label: "Price source recorded",
      pass: Boolean(run.price.source),
      detail: `$${run.price.priceUsd} via ${run.price.source}.`,
    },
    {
      label: "Country rebuy mode",
      pass: true,
      detail: mode.mode === "instant"
        ? `${mode.label}: sell and buy back straight away.`
        : `${mode.label}: sell now, buyback scheduled ${d.scheduledRebuyAt ? "for " + d.scheduledRebuyAt.slice(0, 10) : "after 31 days"}.`,
    },
    {
      label: "Policy active (not paused/expired)",
      pass: !policy.paused && Date.now() <= new Date(policy.expiry).getTime(),
      detail: policy.paused ? "Policy is paused by the owner." : `Policy expires ${policy.expiry}.`,
    },
  ];
  const headline = d.action === "harvest"
    ? `Harvested: booked $${d.realisedLossUsd.toFixed(2)} loss on ${d.amount.toLocaleString()} XLM, coin ${mode.mode === "instant" ? "kept" : "to be rebought after 31 days"}.`
    : "Checked, nothing to do this time.";
  const why = d.action === "harvest"
    ? `The agent compared FIFO cost $${(d.amount ? d.costBasisUsd / d.amount : 0).toFixed(4)}/XLM with $${run.price.priceUsd} (${run.price.source}). The lots were ${(d.lossBps / 100).toFixed(1)}% down, past the ${(policy.thresholdBps / 100).toFixed(0)}% threshold, and the estimated benefit $${d.estBenefitUsd.toFixed(2)} beat estimated costs $${d.estCostUsd.toFixed(2)}, so it sold${mode.mode === "instant" ? " and bought back" : " into USDC and scheduled the rebuy"} and booked the loss.`
    : `The agent checked FIFO lots against $${run.price.priceUsd} (${run.price.source}) and skipped: ${d.reason}`;
  return { headline, why, checks, label };
}

/** Parse Horizon balances into holdings rows (native + trustlines). */
export function parseHoldings(account: unknown) {
  const balances = (account as { balances?: Record<string, unknown>[] })?.balances ?? [];
  return balances.map((b) => ({
    asset: b.asset_type === "native" ? "XLM" : String(b.asset_code ?? "unknown"),
    issuer: b.asset_type === "native" ? null : String(b.asset_issuer ?? ""),
    balance: Number(b.balance ?? 0),
    isNative: b.asset_type === "native",
  })).sort((a, b) => Number(b.isNative) - Number(a.isNative) || b.balance - a.balance);
}

/** Weighted average cost across lots; null when no lots. */
export function averageCost(lots: Lot[]): number | null {
  const amount = lots.reduce((a, l) => a + l.amount, 0);
  if (!(amount > 0)) return null;
  return lots.reduce((a, l) => a + l.amount * l.costPerUnitUsd, 0) / amount;
}
