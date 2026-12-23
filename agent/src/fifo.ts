import type { HarvestDecision, Lot, Policy, PriceQuote } from "./types.ts";
import { countryMode, scheduledRebuyAt } from "./countries.ts";

/**
 * FIFO decision engine (global country modes, see countries.ts).
 * Lots are consumed first-in, first-out.
 * A harvest is booked only when: policy not paused/expired, loss clears the
 * threshold, and estimated tax benefit beats estimated swap costs.
 * This is an estimate for decision-making, not tax advice.
 */
export function evaluateHarvest(
  lots: Lot[],
  policy: Policy,
  quote: PriceQuote,
  now: Date = new Date(),
): HarvestDecision {
  const base: HarvestDecision = {
    action: "skip",
    reason: "",
    asset: policy.asset,
    amount: 0,
    costBasisUsd: 0,
    proceedsUsd: 0,
    realisedLossUsd: 0,
    lossBps: 0,
    estBenefitUsd: 0,
    estCostUsd: 0,
    lotsConsumed: [],
    newLot: null,
    country: countryMode(policy.country).code,
    rebuyMode: countryMode(policy.country).mode,
    scheduledRebuyAt: null,
  };

  if (policy.paused) return { ...base, reason: "Policy paused by owner (kill switch)." };
  if (now.getTime() > new Date(policy.expiry).getTime())
    return { ...base, reason: "Policy expired; agent permission no longer valid." };
  if (quote.asset !== policy.asset)
    return { ...base, reason: `Price quote asset ${quote.asset} does not match policy asset ${policy.asset}.` };
  if (!(quote.priceUsd > 0)) return { ...base, reason: "No valid price; refusing to act." };

  const sorted = [...lots]
    .filter((l) => l.asset === policy.asset && l.amount > 0)
    .sort((a, b) => a.acquiredAt.localeCompare(b.acquiredAt));

  // Consume FIFO up to the per-harvest cap, only from lots currently at a loss
  // beyond the threshold. Stop at the first lot that does not qualify so FIFO
  // order is never violated.
  let remaining = policy.maxPerHarvest;
  const consumed: HarvestDecision["lotsConsumed"] = [];
  let amount = 0;
  let costBasisUsd = 0;

  for (const lot of sorted) {
    if (remaining <= 0) break;
    const lossBps = Math.floor(((lot.costPerUnitUsd - quote.priceUsd) / lot.costPerUnitUsd) * 10_000);
    if (lossBps < policy.thresholdBps) break;
    const take = Math.min(lot.amount, remaining);
    consumed.push({ lotId: lot.id, amount: take, costPerUnitUsd: lot.costPerUnitUsd });
    amount += take;
    costBasisUsd += take * lot.costPerUnitUsd;
    remaining -= take;
  }

  if (amount <= 0) {
    return {
      ...base,
      reason: `No FIFO lot is down at least ${policy.thresholdBps} bps vs cost at $${quote.priceUsd} (${quote.source}).`,
    };
  }

  const proceedsUsd = amount * quote.priceUsd;
  const realisedLossUsd = costBasisUsd - proceedsUsd;
  const lossBps = Math.floor((realisedLossUsd / costBasisUsd) * 10_000);
  const estBenefitUsd = (realisedLossUsd * policy.taxRateBps) / 10_000;
  const estCostUsd = (proceedsUsd * policy.estCostBps) / 10_000;

  if (estBenefitUsd <= estCostUsd) {
    return {
      ...base,
      amount,
      costBasisUsd,
      proceedsUsd,
      realisedLossUsd,
      lossBps,
      estBenefitUsd,
      estCostUsd,
      lotsConsumed: consumed,
      reason: `Loss exists but estimated benefit $${estBenefitUsd.toFixed(2)} does not beat estimated swap cost $${estCostUsd.toFixed(2)}.`,
    };
  }

  const mode = countryMode(policy.country);
  const dueAt = scheduledRebuyAt(now, mode);
  return {
    action: "harvest",
    reason:
      `FIFO lots down ${lossBps} bps (threshold ${policy.thresholdBps} bps); ` +
      `estimated benefit $${estBenefitUsd.toFixed(2)} beats estimated cost $${estCostUsd.toFixed(2)} ` +
      `at $${quote.priceUsd} via ${quote.source}. ` +
      (mode.mode === "instant"
        ? `Swap to USDC and straight back (${mode.label} instant mode); position kept, loss booked.`
        : `Sell to USDC now and schedule buyback for ${dueAt?.slice(0, 10)} (${mode.label} 31-day mode); loss booked.`),
    asset: policy.asset,
    amount,
    costBasisUsd,
    proceedsUsd,
    realisedLossUsd,
    lossBps,
    estBenefitUsd,
    estCostUsd,
    lotsConsumed: consumed,
    newLot: mode.mode === "instant" ? {
      id: `lot-rebuy-${now.getTime()}`,
      asset: policy.asset,
      amount,
      costPerUnitUsd: quote.priceUsd,
      acquiredAt: now.toISOString(),
    } : null,
    country: mode.code,
    rebuyMode: mode.mode,
    scheduledRebuyAt: dueAt,
  };
}

/** Apply a harvest to the lot book: remove consumed FIFO amounts, add rebuy lot. */
export function applyHarvest(lots: Lot[], decision: HarvestDecision): Lot[] {
  if (decision.action !== "harvest") return lots;
  const takeByLot = new Map(decision.lotsConsumed.map((c) => [c.lotId, c.amount]));
  const next: Lot[] = [];
  for (const lot of lots) {
    const take = takeByLot.get(lot.id) ?? 0;
    const left = lot.amount - take;
    if (left > 1e-12) next.push({ ...lot, amount: left });
  }
  if (decision.newLot) next.push(decision.newLot);
  return next;
}

export function unrealised(lots: Lot[], quote: PriceQuote): { costUsd: number; valueUsd: number; pnlUsd: number } {
  const mine = lots.filter((l) => l.asset === quote.asset);
  const costUsd = mine.reduce((s, l) => s + l.amount * l.costPerUnitUsd, 0);
  const valueUsd = mine.reduce((s, l) => s + l.amount * quote.priceUsd, 0);
  return { costUsd, valueUsd, pnlUsd: valueUsd - costUsd };
}
