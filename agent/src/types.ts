export interface Lot {
  id: string;
  asset: string;
  amount: number; // units of asset
  costPerUnitUsd: number;
  acquiredAt: string; // ISO date
}

export interface Policy {
  asset: string;
  maxPerHarvest: number; // units of asset
  thresholdBps: number; // min loss vs cost, basis points
  expiry: string; // ISO date
  paused: boolean;
  taxRateBps: number; // estimated marginal rate, for benefit estimate only
  estCostBps: number; // estimated fees + slippage, bps of proceeds
}

export interface PriceQuote {
  asset: string;
  priceUsd: number;
  source: string;
  fetchedAt: string;
}

export interface HarvestDecision {
  action: "harvest" | "skip";
  reason: string;
  asset: string;
  amount: number;
  costBasisUsd: number;
  proceedsUsd: number;
  realisedLossUsd: number;
  lossBps: number;
  estBenefitUsd: number;
  estCostUsd: number;
  lotsConsumed: { lotId: string; amount: number; costPerUnitUsd: number }[];
  newLot: Lot | null;
}

export interface RunRecord {
  runId: string;
  startedAt: string;
  price: PriceQuote;
  decision: HarvestDecision;
  proofTxHash: string | null;
  proofExplorerUrl: string | null;
  mode: "demo" | "live-testnet";
  /** Stable key for the lots this run harvested; guards double-harvest. */
  idempotencyKey: string | null;
  swap: {
    mode: "simulated" | "dry-run" | "live-testnet";
    sellTxHash: string | null;
    rebuyTxHash: string | null;
    /** Actual XLM swapped on-chain (capped slice); lot amount is decision.amount. */
    swapAmountXlm?: number;
    note: string;
  } | null;
}
