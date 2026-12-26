export interface Lot {
  id: string;
  asset: string;
  amount: number; // units of asset
  costPerUnitUsd: number;
  acquiredAt: string; // ISO date
}

export interface Policy {
  /** Tax country mode code: NG | US | GB | CA | AU | OTHER (see countries.ts). */
  country?: string;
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
  country?: string;
  rebuyMode?: "instant" | "delayed-31d";
  /** ISO date the delayed buyback becomes due (31-day modes); null if instant. */
  scheduledRebuyAt?: string | null;
}

export interface RunRecord {
  runId: string;
  startedAt: string;
  price: PriceQuote;
  decision: HarvestDecision;
  proofTxHash: string | null;
  proofExplorerUrl: string | null;
  mode: "demo" | "live-testnet" | "live-mainnet";
  /** Stable key for the lots this run harvested; guards double-harvest. */
  idempotencyKey: string | null;
  scope?: { kind: "seeded" | "user-vault"; label: string; owner?: string; contractId?: string; registrationId?: string };
  swap: {
    mode: "simulated" | "dry-run" | "live-testnet" | "live-mainnet";
    sellTxHash: string | null;
    rebuyTxHash: string | null;
    /** Actual XLM swapped on-chain (capped slice); lot amount is decision.amount. */
    swapAmountXlm?: number;
    note: string;
  } | null;
}

/** A delayed (31-day) buyback waiting to become due. */
export interface ScheduledRebuy {
  id: string;
  createdAt: string;
  dueAt: string;
  asset: string;
  amountXlm: number;
  proceedsUsdc: number | null;
  country: string;
  status: "scheduled" | "done" | "failed";
  rebuyTxHash?: string | null;
  note?: string;
}

export interface UserVaultRegistration {
  id: string; owner: string; contractId: string; shared: boolean; country: string;
  lots: Lot[]; harvestedKeys: string[]; scheduledRebuys: ScheduledRebuy[];
  createdAt: string; updatedAt: string; lastCheckAt: string | null; nextCheckAt: string | null;
  lastResult: string | null; lastRunId: string | null;
}
