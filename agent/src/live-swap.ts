import type { RunRecord } from "./types.ts";
import { networkConfig } from "./network.ts";

/**
 * Live-swap guardrails for unattended Railway runs (testnet only).
 * Kill switch LOSSBOOK_LIVE_SWAP=1 enables; anything else = simulated.
 * Enabled but misconfigured = fail-closed SKIP (loss NOT booked), never crash.
 * Caps: max XLM per swap, max live harvests/day (UTC), min agent reserve.
 */
export interface LiveSwapSettings {
  enabled: boolean;
  maxSwapXlm: number;
  dailyCap: number;
  minReserveXlm: number;
}

export function liveSwapSettings(env: NodeJS.ProcessEnv = process.env): LiveSwapSettings {
  const num = (v: string | undefined, dflt: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : dflt;
  };
  const net = networkConfig(env);
  return {
    enabled: env.LOSSBOOK_LIVE_SWAP === "1",
    // Hard clamps: mainnet can never exceed 10 XLM/swap or 1 harvest/day,
    // whatever the env says.
    maxSwapXlm: Math.min(num(env.LOSSBOOK_MAX_SWAP_XLM, 10), net.maxSwapXlmCap),
    dailyCap: Math.min(Math.floor(num(env.LOSSBOOK_MAX_LIVE_HARVESTS_PER_DAY, 4)), net.dailyHarvestCap),
    minReserveXlm: num(env.LOSSBOOK_MIN_AGENT_RESERVE_XLM, 5),
  };
}

export type LiveSwapPlan =
  | { action: "simulated"; swapAmountXlm: 0; reason: string }
  | { action: "skip"; swapAmountXlm: 0; reason: string }
  | { action: "live"; swapAmountXlm: number; reason: string };

export function planLiveSwap(args: {
  settings: LiveSwapSettings;
  lotAmountXlm: number;
  runs: RunRecord[];
  now?: Date;
  hasApiKey: boolean;
  hasAgentSecret: boolean;
  hasAssetOut: boolean;
  hasAgentPublic: boolean;
  agentBalanceXlm: number | null; // null = balance check failed
}): LiveSwapPlan {
  const s = args.settings;
  if (!s.enabled) {
    return { action: "simulated", swapAmountXlm: 0, reason: "Kill switch off (LOSSBOOK_LIVE_SWAP!=1): disclosed simulated swap." };
  }
  const missing = [
    !args.hasApiKey && "SOROSWAP_API_KEY",
    !args.hasAgentSecret && "LOSSBOOK_AGENT_SECRET",
    !args.hasAssetOut && "SOROSWAP_ASSET_OUT",
    !args.hasAgentPublic && "LOSSBOOK_AGENT_PUBLIC",
  ].filter(Boolean);
  if (missing.length) {
    return { action: "skip", swapAmountXlm: 0, reason: `Live swap enabled but ${missing.join(", ")} missing — fail-closed, loss NOT booked.` };
  }
  const now = args.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  const liveToday = args.runs.filter(
    (r) => r.startedAt.slice(0, 10) === today && r.decision.action === "harvest" && (r.swap?.mode === "live-testnet" || r.swap?.mode === "live-mainnet"),
  ).length;
  if (liveToday >= s.dailyCap) {
    return { action: "skip", swapAmountXlm: 0, reason: `Daily live-harvest cap reached (${liveToday}/${s.dailyCap} UTC) — loss NOT booked.` };
  }
  if (args.agentBalanceXlm == null) {
    return { action: "skip", swapAmountXlm: 0, reason: "Agent balance check failed — fail-closed, loss NOT booked." };
  }
  const spendable = args.agentBalanceXlm - s.minReserveXlm;
  const swapAmountXlm = Math.min(args.lotAmountXlm, s.maxSwapXlm, spendable);
  if (swapAmountXlm < 0.1) {
    return { action: "skip", swapAmountXlm: 0, reason: `Agent balance ${args.agentBalanceXlm} XLM leaves <0.1 XLM above ${s.minReserveXlm} XLM reserve — loss NOT booked.` };
  }
  return {
    action: "live",
    swapAmountXlm,
    reason: `Live swap capped at ${swapAmountXlm} XLM of ${args.lotAmountXlm} XLM lot (max ${s.maxSwapXlm}/swap, ${liveToday + 1}/${s.dailyCap} today).`,
  };
}

/** Native XLM balance from Horizon testnet; null on any failure (fail-closed). */
export async function fetchAgentBalanceXlm(publicKey: string, fetchFn: typeof fetch = fetch): Promise<number | null> {
  try {
    const base = networkConfig().horizonUrl;
    const res = await fetchFn(`${base}/accounts/${publicKey}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { balances?: { asset_type: string; balance: string }[] };
    const native = body.balances?.find((b) => b.asset_type === "native");
    const n = native ? Number(native.balance) : NaN;
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}
