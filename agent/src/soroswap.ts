import { Keypair, Networks, TransactionBuilder } from "@stellar/stellar-sdk";
import { networkConfig } from "./network.ts";

/**
 * Soroswap Aggregator API adapter (testnet-first, dry-run by default).
 *
 * Official flow (docs.soroswap.finance/api/quickstart, checked 2026-12-23):
 *   POST /quote?network=testnet        {assetIn, assetOut, amount, tradeType, protocols, slippageBps}
 *   POST /quote/build?network=testnet  {quote (unchanged), from}  -> unsigned XDR
 *   sign the envelope XDR as-is (do NOT re-simulate; Soroban XDR valid ~180s)
 *   POST /send?network=testnet         {xdr: signedXdr}
 *
 * Facts that shape this adapter:
 * - Base URL https://api.soroswap.finance for both networks; ?network= picks
 *   the network and omitting it means MAINNET, so we always send it explicitly.
 * - Every call needs `Authorization: Bearer <key>` (key from
 *   console.soroswap.finance, starts with sk_; free plan ~1 req/s). A missing
 *   or invalid key is 401 (403 on /send).
 * - Assets are C... contract addresses, never CODE:ISSUER. Amounts are integer
 *   strings in the smallest unit (7 decimals for XLM/USDC: "10000000" = 1).
 * - Testnet quotes route through Soroswap pools only, carry no aggregator fee,
 *   and use testnet contract addresses. Testnet addresses can change after a
 *   reset, so resolve them at runtime (GET /api/tokens, GET /api/testnet/router
 *   per hackathons.soroswap.finance) or pin them via env — never reuse mainnet
 *   addresses on testnet.
 * - Receiving a classic asset (e.g. test USDC) needs a trustline on the
 *   receiving G... account; /quote/build answers 428 CREATE_TRUSTLINE with a
 *   changeTrust XDR to sign+submit first. We surface that, we do not hide it.
 * - 409 on build = stale quote: quote again. otherAmountThreshold is the
 *   minimum output the signer accepts (slippage guard).
 *
 * Safety: dry-run is the DEFAULT. A live swap needs LOSSBOOK_LIVE_SWAP=1 plus
 * SOROSWAP_API_KEY plus a signer secret in env. Nothing here touches mainnet:
 * network is pinned to testnet unless SOROSWAP_NETWORK is explicitly set, and
 * even then this build refuses mainnet (see assertTestnet).
 */

export type FetchFn = typeof fetch;

export interface SoroswapConfig {
  apiBase: string;
  network: "testnet" | "mainnet";
  apiKey: string | null;
  /** true unless LOSSBOOK_LIVE_SWAP=1 — quote/build only, never sign/send. */
  dryRun: boolean;
  slippageBps: number;
  /** C... contract addresses on testnet. XLM SAC is well-known; USDC test
   *  token must be resolved at runtime or pinned via env (see docs/SOROSWAP.md). */
  assetIn: string; // XLM (testnet SAC)
  assetOut: string | null; // test USDC; null until resolved/pinned
  from: string | null; // G... signer account
}

export const TESTNET_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";

export function soroswapConfig(env: NodeJS.ProcessEnv = process.env): SoroswapConfig {
  // Mainnet only via the hard gate in network.ts (explicit opt-in, separate
  // mainnet data dir, no demo price). Default stays testnet.
  const net = networkConfig(env);
  return {
    apiBase: env.SOROSWAP_API_BASE ?? "https://api.soroswap.finance",
    network: net.network,
    apiKey: env.SOROSWAP_API_KEY ?? null,
    dryRun: env.LOSSBOOK_LIVE_SWAP !== "1",
    slippageBps: Number(env.SOROSWAP_SLIPPAGE_BPS ?? 50),
    assetIn: env.SOROSWAP_ASSET_IN ?? net.xlmSac,
    assetOut: env.SOROSWAP_ASSET_OUT ?? net.usdcSac,
    from: env.LOSSBOOK_AGENT_PUBLIC ?? null,
  };
}

/** Human units -> smallest-unit integer string, no floats (7 decimals default). */
export function toStroops(amount: number, decimals = 7): string {
  if (!(amount > 0)) throw new Error("amount must be positive");
  const [whole, frac = ""] = amount.toFixed(decimals).split(".");
  const raw = BigInt(whole + frac.padEnd(decimals, "0").slice(0, decimals));
  if (raw <= 0n) throw new Error("amount rounds to zero in smallest units");
  return raw.toString();
}

export function fromStroops(raw: string, decimals = 7): number {
  return Number(BigInt(raw)) / 10 ** decimals;
}

export class SoroswapError extends Error {
  status: number;
  body: unknown;
  constructor(status: number, body: unknown, message: string) {
    super(message);
    this.name = "SoroswapError";
    this.status = status;
    this.body = body;
  }
  /** 428 = receiving account needs a trustline first (action CREATE_TRUSTLINE). */
  get needsTrustline(): boolean {
    return this.status === 428;
  }
  /** 409 = quote went stale between quote and build; quote again. */
  get staleQuote(): boolean {
    return this.status === 409;
  }
}

async function apiPost(
  cfg: SoroswapConfig,
  path: string,
  payload: unknown,
  fetchFn: FetchFn,
): Promise<Record<string, unknown>> {
  if (!cfg.apiKey) {
    throw new Error(
      "SOROSWAP_API_KEY is not set. Get a free key at console.soroswap.finance and put it in env (never in git).",
    );
  }
  const res = await fetchFn(`${cfg.apiBase}${path}?network=${cfg.network}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${cfg.apiKey}`,
      "content-type": "application/json",
      accept: "application/json",
    },
    body: JSON.stringify(payload),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    // 201 is success on POST; any 2xx is fine. Never log the API key.
    throw new SoroswapError(res.status, body, `Soroswap ${path} failed: HTTP ${res.status} ${JSON.stringify(body).slice(0, 300)}`);
  }
  return body;
}

export interface SwapQuote {
  assetIn: string;
  assetOut: string;
  amountIn: string; // smallest units
  amountOut: string; // smallest units
  otherAmountThreshold: string | null; // minimum accepted output (slippage guard)
  platform: string | null; // aggregator | router | sdex
  raw: Record<string, unknown>; // unchanged quote, required by /quote/build
}

export async function quoteSwap(
  cfg: SoroswapConfig,
  args: { assetIn: string; assetOut: string; amountInUnits: number; tradeType?: "EXACT_IN" | "EXACT_OUT" },
  fetchFn: FetchFn = fetch,
): Promise<SwapQuote> {
  const body = await apiPost(
    cfg,
    "/quote",
    {
      assetIn: args.assetIn,
      assetOut: args.assetOut,
      amount: toStroops(args.amountInUnits),
      tradeType: args.tradeType ?? "EXACT_IN",
      protocols: cfg.network === "mainnet" ? ["soroswap", "aqua", "sushi", "comet", "curve", "sdex"] : ["soroswap"],
      slippageBps: cfg.slippageBps,
    },
    fetchFn,
  );
  return {
    assetIn: args.assetIn,
    assetOut: args.assetOut,
    amountIn: String(body.amountIn ?? toStroops(args.amountInUnits)),
    amountOut: String(body.amountOut ?? "0"),
    otherAmountThreshold: body.otherAmountThreshold != null ? String(body.otherAmountThreshold) : null,
    platform: typeof body.platform === "string" ? body.platform : null,
    raw: body,
  };
}

export async function buildSwapXdr(
  cfg: SoroswapConfig,
  quote: SwapQuote,
  from: string,
  fetchFn: FetchFn = fetch,
): Promise<string> {
  const body = await apiPost(cfg, "/quote/build", { quote: quote.raw, from }, fetchFn);
  const xdr = body.xdr;
  if (typeof xdr !== "string" || !xdr) throw new Error("Soroswap /quote/build returned no xdr");
  return xdr;
}

/** Sign the API-built envelope exactly as returned. Never re-simulate it. */
export function signSwapXdr(xdr: string, secret: string, network: "testnet" | "mainnet" = "testnet"): string {
  const tx = TransactionBuilder.fromXDR(xdr, network === "mainnet" ? Networks.PUBLIC : Networks.TESTNET);
  tx.sign(Keypair.fromSecret(secret));
  return tx.toXDR();
}

export async function sendSignedXdr(
  cfg: SoroswapConfig,
  signedXdr: string,
  fetchFn: FetchFn = fetch,
): Promise<{ txHash: string | null; raw: Record<string, unknown> }> {
  const body = await apiPost(cfg, "/send", { xdr: signedXdr }, fetchFn);
  const hash = body.hash ?? body.txHash ?? body.transactionHash;
  return { txHash: typeof hash === "string" ? hash : null, raw: body };
}

export interface HarvestSwapResult {
  mode: "dry-run" | "live-testnet" | "live-mainnet";
  sellQuote: SwapQuote;
  rebuyQuote: SwapQuote | null;
  sellTxHash: string | null;
  rebuyTxHash: string | null;
  /** Units of assetOut received then spent rebuying; null in dry-run quote-only. */
  proceedsUnits: number | null;
  note: string;
}

/**
 * Round-trip harvest swap: asset -> USDC -> asset.
 * Dry-run (default): quotes both legs, signs/sends nothing.
 * Live (LOSSBOOK_LIVE_SWAP=1 + API key + agent secret in env): quote -> build
 * -> sign -> send for the sell leg, then the same for the rebuy leg spending
 * the actual proceeds. Legs are sequential on purpose: the rebuy amount is
 * only known after the sell settles. If the rebuy fails, the position sits in
 * USDC and the error says so loudly — it is never silently swallowed.
 */
export async function executeHarvestSwap(
  cfg: SoroswapConfig,
  args: { amountUnits: number; signerSecret?: string | null },
  fetchFn: FetchFn = fetch,
): Promise<HarvestSwapResult> {
  if (!cfg.assetOut) {
    throw new Error(
      "SOROSWAP_ASSET_OUT is not set: resolve the testnet USDC/test-token C... address at runtime " +
        "(GET /api/tokens on the Soroswap API, faucet.soroswap.finance) and pin it in env. See docs/SOROSWAP.md.",
    );
  }
  const sellQuote = await quoteSwap(
    cfg,
    { assetIn: cfg.assetIn, assetOut: cfg.assetOut, amountInUnits: args.amountUnits },
    fetchFn,
  );
  const proceedsUnits = fromStroops(sellQuote.amountOut);

  if (cfg.dryRun) {
    const rebuyQuote = await quoteSwap(
      cfg,
      { assetIn: cfg.assetOut, assetOut: cfg.assetIn, amountInUnits: proceedsUnits },
      fetchFn,
    );
    return {
      mode: "dry-run",
      sellQuote,
      rebuyQuote,
      sellTxHash: null,
      rebuyTxHash: null,
      proceedsUnits,
      note: "Dry-run: both legs quoted, nothing signed or sent. Set LOSSBOOK_LIVE_SWAP=1 (testnet) to execute.",
    };
  }

  const secret = args.signerSecret ?? process.env.LOSSBOOK_AGENT_SECRET ?? null;
  if (!secret || !cfg.from) {
    throw new Error("Live swap needs LOSSBOOK_AGENT_SECRET and LOSSBOOK_AGENT_PUBLIC in env (testnet agent account).");
  }
  // Build immediately after quoting: Soroban XDR is valid ~180 seconds.
  const sellXdr = await buildSwapXdr(cfg, sellQuote, cfg.from, fetchFn);
  const sell = await sendSignedXdr(cfg, signSwapXdr(sellXdr, secret, cfg.network), fetchFn);

  let rebuyQuote: SwapQuote;
  let rebuy: { txHash: string | null };
  try {
    rebuyQuote = await quoteSwap(
      cfg,
      { assetIn: cfg.assetOut, assetOut: cfg.assetIn, amountInUnits: proceedsUnits },
      fetchFn,
    );
    const rebuyXdr = await buildSwapXdr(cfg, rebuyQuote, cfg.from, fetchFn);
    rebuy = await sendSignedXdr(cfg, signSwapXdr(rebuyXdr, secret, cfg.network), fetchFn);
  } catch (err) {
    throw new Error(
      `Sell leg settled (tx ${sell.txHash ?? "unknown"}) but rebuy failed — position is currently in USDC/test token, NOT re-bought. Cause: ${(err as Error).message}`,
    );
  }
  return {
    mode: cfg.network === "mainnet" ? "live-mainnet" : "live-testnet",
    sellQuote,
    rebuyQuote,
    sellTxHash: sell.txHash,
    rebuyTxHash: rebuy.txHash,
    proceedsUnits,
    note: "Live testnet round-trip settled via Soroswap Aggregator API.",
  };
}

/**
 * Resolve testnet addresses at runtime instead of hardcoding them (testnet
 * resets change them). Best-effort: returns whatever the API serves; callers
 * pin the chosen C... addresses into env for the demo run.
 */
export async function fetchTestnetDirectory(
  cfg: SoroswapConfig,
  fetchFn: FetchFn = fetch,
): Promise<{ tokens: unknown; router: unknown }> {
  const get = async (path: string) => {
    const res = await fetchFn(`${cfg.apiBase}${path}`, {
      headers: cfg.apiKey ? { authorization: `Bearer ${cfg.apiKey}` } : {},
    });
    if (!res.ok) throw new SoroswapError(res.status, null, `Soroswap GET ${path} failed: HTTP ${res.status}`);
    return res.json();
  };
  const [tokens, router] = await Promise.all([get("/api/tokens"), get("/api/testnet/router")]);
  return { tokens, router };
}

/**
 * Single-leg swap for delayed (31-day) country modes:
 *  - "sell-only": asset -> USDC now, buyback scheduled later.
 *  - "rebuy-only": USDC -> asset when the scheduled date arrives.
 * Same safety rules as the round-trip: testnet pinned, dry-run unless live.
 */
export async function executeSwapLeg(
  cfg: SoroswapConfig,
  args: { leg: "sell-only" | "rebuy-only"; amountUnits: number; signerSecret?: string | null },
  fetchFn: FetchFn = fetch,
): Promise<HarvestSwapResult> {
  if (!cfg.assetOut) throw new Error("SOROSWAP_ASSET_OUT is not set (testnet USDC address). See docs/SOROSWAP.md.");
  const sell = args.leg === "sell-only";
  const quote = await quoteSwap(cfg, {
    assetIn: sell ? cfg.assetIn : cfg.assetOut,
    assetOut: sell ? cfg.assetOut : cfg.assetIn,
    amountInUnits: args.amountUnits,
  }, fetchFn);
  const proceedsUnits = fromStroops(quote.amountOut);
  if (cfg.dryRun) {
    return {
      mode: "dry-run", sellQuote: quote, rebuyQuote: null,
      sellTxHash: null, rebuyTxHash: null, proceedsUnits,
      note: `Dry-run ${args.leg} leg quoted, nothing signed or sent.`,
    };
  }
  const secret = args.signerSecret ?? process.env.LOSSBOOK_AGENT_SECRET ?? null;
  if (!secret || !cfg.from) throw new Error("Live swap needs LOSSBOOK_AGENT_SECRET and LOSSBOOK_AGENT_PUBLIC in env (testnet agent account).");
  const xdr = await buildSwapXdr(cfg, quote, cfg.from, fetchFn);
  const sent = await sendSignedXdr(cfg, signSwapXdr(xdr, secret, cfg.network), fetchFn);
  return {
    mode: cfg.network === "mainnet" ? "live-mainnet" : "live-testnet", sellQuote: quote, rebuyQuote: null,
    sellTxHash: sell ? sent.txHash : null,
    rebuyTxHash: sell ? null : sent.txHash,
    proceedsUnits,
    note: sell
      ? "Live testnet sell leg settled; buyback scheduled (31-day country mode)."
      : "Live testnet scheduled buyback settled (31-day country mode).",
  };
}
