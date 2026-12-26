import { runOnce } from "./run-once.ts";
import { loadState, saveState } from "./store.ts";

/**
 * 30-minute agent loop (`npm run agent`).
 * - Runs immediately, then every LOSSBOOK_INTERVAL_MINUTES (default 30).
 * - Appends every run to the public run log (data/run-log.json) via runOnce.
 * - Missed-run detection: on startup and each tick, gaps longer than one
 *   interval are counted into state.missedRuns and logged — the proof page
 *   shows runs AND missed runs, like Harvo's "ran N times, missed none".
 * - A failed tick (price source down etc.) is logged and the loop continues;
 *   it never crashes the scheduler and never harvests on a failed price.
 * - Overlap guard: a tick that is still running skips the next slot instead
 *   of double-running (idempotency in run-once is the second line of defence).
 */

export const DEFAULT_INTERVAL_MS = 30 * 60 * 1000;

export function intervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const mins = Number(env.LOSSBOOK_INTERVAL_MINUTES ?? 30);
  return Number.isFinite(mins) && mins > 0 ? mins * 60 * 1000 : DEFAULT_INTERVAL_MS;
}

/** Whole intervals elapsed between lastRunAt and now, minus the run due now. */
export function missedRunsBetween(lastRunAt: string | null, now: Date, interval: number): number {
  if (!lastRunAt) return 0;
  const elapsed = now.getTime() - new Date(lastRunAt).getTime();
  if (elapsed <= interval * 1.5) return 0; // grace for jitter / slow ticks
  return Math.floor(elapsed / interval) - 1;
}

export async function tick(now: Date = new Date()): Promise<void> {
  const before = await loadState();
  const missed = missedRunsBetween(before.lastRunAt, now, intervalMs());
  const record = await runOnce(process.env.LOSSBOOK_DEMO_PRICE_USD ? "demo" : process.env.LOSSBOOK_NETWORK === "mainnet" ? "live-mainnet" : "live-testnet");
  if (missed > 0) {
    const state = await loadState();
    state.missedRuns = (state.missedRuns ?? 0) + missed;
    await saveState(state);
    console.warn(`[agent] detected ${missed} missed run(s) since ${before.lastRunAt}; total missed = ${state.missedRuns}`);
  }
  console.log(
    `[agent] ${record.startedAt} ${record.decision.action.toUpperCase()} — ${record.decision.reason}` +
      (record.proofTxHash ? ` proof=${record.proofTxHash}` : " proof=none"),
  );
  try {
    const { checkDueUserVaults } = await import("./user-vaults.ts");
    const { readVault } = await import("../../dashboard/wallet.ts");
    const userRuns = await checkDueUserVaults({ readVault: (cid, owner) => readVault(cid, owner), now });
    for (const r of userRuns) console.log(`[agent] user-vault ${r.scope?.contractId} ${r.decision.action.toUpperCase()} — ${r.decision.reason}`);
  } catch (e) { console.error(`[agent] user-vault checks failed: ${(e as Error).message}`); }
}

export async function runScheduler(): Promise<void> {
  const every = intervalMs();
  console.log(`[agent] LossBook scheduler starting; interval ${every / 60000} min; Ctrl-C to stop.`);
  let running = false;
  const run = async () => {
    if (running) {
      console.warn("[agent] previous tick still running; skipping this slot (no overlap).");
      return;
    }
    running = true;
    try {
      await tick();
    } catch (err) {
      console.error(`[agent] tick failed (loop continues, no harvest on failure): ${(err as Error).message}`);
    } finally {
      running = false;
    }
  };
  await run();
  setInterval(run, every);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await runScheduler();
}
