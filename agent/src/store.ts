import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Lot, Policy, RunRecord, ScheduledRebuy, UserVaultRegistration } from "./types.ts";
import { countryMode } from "./countries.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
// On Railway, LOSSBOOK_DATA_DIR points at the persistent volume mount (/data)
// so the proof run log survives redeploys. Locally it defaults to ./data.
export const dataDir = process.env.LOSSBOOK_DATA_DIR?.trim()
  ? process.env.LOSSBOOK_DATA_DIR.trim()
  : join(root, "data");
export const runLogPath = join(dataDir, "run-log.json");
export const taxCsvPath = join(dataDir, "tax-export.csv");

export interface BookState {
  lots: Lot[];
  policy: Policy;
  runs: RunRecord[];
  /** Idempotency keys of lots already harvested (never harvest twice). */
  harvestedKeys: string[];
  lastRunAt: string | null;
  missedRuns: number;
  scheduledRebuys: ScheduledRebuy[];
  userVaults: UserVaultRegistration[];
}

export function seedState(): BookState {
  // Mainnet book starts EMPTY: no seeded/demo lots, ever. A real lot is added
  // only from a real purchase (see docs/MAINNET.md). Policy is tiny by design.
  if (process.env.LOSSBOOK_NETWORK === "mainnet") {
    return {
      lots: [],
      policy: {
        country: countryMode(process.env.LOSSBOOK_COUNTRY ?? "NG").code,
        asset: "XLM", maxPerHarvest: 10, thresholdBps: 200,
        expiry: "2027-01-31", paused: false, taxRateBps: 1800, estCostBps: 60,
      },
      runs: [], harvestedKeys: [], lastRunAt: null, missedRuns: 0, scheduledRebuys: [], userVaults: [],
    };
  }
  return {
    lots: [
      { id: "lot-001", asset: "XLM", amount: 1000, costPerUnitUsd: 0.42, acquiredAt: "2026-09-14" },
      { id: "lot-002", asset: "XLM", amount: 500, costPerUnitUsd: 0.38, acquiredAt: "2026-10-02" },
    ],
    policy: {
      country: countryMode(process.env.LOSSBOOK_COUNTRY ?? "OTHER").code,
      asset: "XLM",
      maxPerHarvest: 1000,
      thresholdBps: 1000, // book only when down >= 10% vs cost
      expiry: "2027-01-31",
      paused: false,
      taxRateBps: 1800, // 18% estimated marginal band, benefit estimate only
      estCostBps: 60, // 0.6% estimated fees + slippage
    },
    runs: [],
    harvestedKeys: [],
    lastRunAt: null,
    missedRuns: 0,
    scheduledRebuys: [],
    userVaults: [],
  };
}

export async function loadState(): Promise<BookState> {
  try {
    const parsed = JSON.parse(await readFile(runLogPath, "utf8")) as Partial<BookState>;
    const seed = seedState();
    return {
      lots: parsed.lots ?? seed.lots,
      policy: { ...(parsed.policy ?? seed.policy),
        ...(process.env.LOSSBOOK_COUNTRY ? { country: countryMode(process.env.LOSSBOOK_COUNTRY).code } : {}) },
      runs: parsed.runs ?? [],
      harvestedKeys: parsed.harvestedKeys ?? [],
      lastRunAt: parsed.lastRunAt ?? parsed.runs?.at(-1)?.startedAt ?? null,
      missedRuns: parsed.missedRuns ?? 0,
      scheduledRebuys: parsed.scheduledRebuys ?? [],
      userVaults: parsed.userVaults ?? [],
    };
  } catch {
    return seedState();
  }
}

export async function saveState(state: BookState): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  await writeFile(runLogPath, JSON.stringify(state, null, 2) + "\n");
  await writeFile(taxCsvPath, taxCsv(state));
}

/** Tax-ready CSV: one row per booked harvest. Estimates only, not tax advice. */
export function taxCsv(state: BookState): string {
  const header =
    "run_id,date,asset,amount,cost_basis_usd,proceeds_usd,realised_loss_usd,loss_bps,price_usd,price_source,proof_tx_hash,method,country,rebuy_mode,scheduled_rebuy_at,note,vault_contract,owner,sell_tx_hash,rebuy_tx_hash";
  const rows = state.runs
    .filter((r) => r.decision.action === "harvest")
    .map((r) => {
      const d = r.decision;
      const cells = [
        r.runId,
        r.startedAt,
        d.asset,
        d.amount.toFixed(7),
        d.costBasisUsd.toFixed(2),
        d.proceedsUsd.toFixed(2),
        d.realisedLossUsd.toFixed(2),
        String(d.lossBps),
        String(r.price.priceUsd),
        `"${r.price.source.replaceAll('"', '""')}"`,
        r.proofTxHash ?? "",
        "FIFO",
        d.country ?? state.policy.country ?? "OTHER",
        d.rebuyMode ?? "instant",
        d.scheduledRebuyAt ?? "",
        `"${countryMode(d.country ?? state.policy.country).csvNote}"`,
        r.scope?.contractId ?? "", r.scope?.owner ?? "", r.swap?.sellTxHash ?? "", r.swap?.rebuyTxHash ?? "",
      ];
      return cells.join(",");
    });
  return [header, ...rows].join("\n") + "\n";
}
