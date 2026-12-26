import type { PriceQuote } from "./types.ts";
import { networkConfig } from "./network.ts";

const COINGECKO_IDS: Record<string, string> = {
  XLM: "stellar",
  USDC: "usd-coin",
  AQUA: "aquarius",
};

/**
 * Price source abstraction. Every quote carries its source so the proof log
 * can show where each number came from. Demo price is explicit and disclosed.
 *
 * Fallback chain (fail closed — no valid price, no harvest):
 *   1. disclosed demo price (LOSSBOOK_DEMO_PRICE_USD), judges only
 *   2. CoinGecko public API
 *   3. Soroswap GET /price?network=testnet (needs SOROSWAP_API_KEY + asset C...)
 * If every source fails, fetchPrice throws and the agent skips the run.
 */
export type PriceSource = (asset: string) => Promise<PriceQuote>;

export async function fetchPriceWithSources(asset: string, sources: PriceSource[]): Promise<PriceQuote> {
  const errors: string[] = [];
  for (const source of sources) {
    try {
      const quote = await source(asset);
      if (quote.priceUsd > 0) return quote;
      errors.push(`${quote.source}: non-positive price`);
    } catch (err) {
      errors.push((err as Error).message);
    }
  }
  throw new Error(`All price sources failed for ${asset}: ${errors.join(" | ")}`);
}

const demoSource: PriceSource = async (asset) => {
  const demoPrice = process.env.LOSSBOOK_DEMO_PRICE_USD;
  if (!demoPrice) throw new Error("demo price not set");
  return {
    asset,
    priceUsd: Number(demoPrice),
    source: "demo price (disclosed, LOSSBOOK_DEMO_PRICE_USD)",
    fetchedAt: new Date().toISOString(),
  };
};

const coinGeckoSource: PriceSource = async (asset) => {
  const id = COINGECKO_IDS[asset];
  if (!id) throw new Error(`No CoinGecko id mapped for asset ${asset}`);
  const headers: Record<string, string> = { accept: "application/json" };
  if (process.env.COINGECKO_API_KEY) headers["x-cg-demo-api-key"] = process.env.COINGECKO_API_KEY;
  const res = await fetch(
    `https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`,
    { headers, signal: AbortSignal.timeout(15_000) },
  );
  if (!res.ok) throw new Error(`CoinGecko price fetch failed: HTTP ${res.status}`);
  const body = (await res.json()) as Record<string, { usd?: number }>;
  const priceUsd = body[id]?.usd;
  if (!priceUsd) throw new Error(`CoinGecko returned no USD price for ${asset}`);
  return { asset, priceUsd, source: "CoinGecko public API /simple/price", fetchedAt: new Date().toISOString() };
};

const soroswapPriceSource: PriceSource = async (asset) => {
  const key = process.env.SOROSWAP_API_KEY;
  const contract = process.env.SOROSWAP_ASSET_IN;
  if (!key || !contract) throw new Error("Soroswap price needs SOROSWAP_API_KEY + SOROSWAP_ASSET_IN");
  const base = process.env.SOROSWAP_API_BASE ?? "https://api.soroswap.finance";
  const res = await fetch(`${base}/price?network=${networkConfig().network}&asset=${contract}&referenceCurrency=USD`, {
    headers: { authorization: `Bearer ${key}`, accept: "application/json" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`Soroswap price fetch failed: HTTP ${res.status}`);
  const body = (await res.json()) as { price?: number };
  if (!body.price) throw new Error("Soroswap returned no price");
  // GET /price returns a plain number in the reference currency (not stroops).
  return { asset, priceUsd: body.price, source: `Soroswap API GET /price?network=${networkConfig().network}`, fetchedAt: new Date().toISOString() };
};

export async function fetchPrice(asset: string): Promise<PriceQuote> {
  return fetchPriceWithSources(asset, [demoSource, coinGeckoSource, soroswapPriceSource]);
}

/**
 * Swap venue interface. Live wiring lives in soroswap.ts (dry-run by default).
 * Soroswap is Stellar's AMM/aggregator with testnet router + SDK/API quotes.
 * Kept behind an interface so the decision engine never depends on one venue.
 */
export interface SwapVenue {
  name: string;
  quote(assetIn: string, assetOut: string, amountIn: number): Promise<{ amountOut: number; source: string }>;
}

export const demoVenue: SwapVenue = {
  name: "demo venue (disclosed simulation)",
  async quote(assetIn, assetOut, amountIn) {
    return { amountOut: amountIn, source: `simulated ${assetIn}->${assetOut} at spot, no slippage` };
  },
};
