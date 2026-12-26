/**
 * Network selection with a hard mainnet gate.
 *
 * Default is Stellar testnet. Mainnet requires ALL of:
 *   LOSSBOOK_NETWORK=mainnet
 *   LOSSBOOK_MAINNET=1            (explicit owner opt-in)
 *   LOSSBOOK_DATA_DIR containing "mainnet" (never reuse the demo/testnet book:
 *     seeded demo lots must never be harvested against real funds)
 * and forbids a demo price. Caps are clamped tiny on mainnet regardless of
 * env: <=10 XLM per swap, <=1 live harvest/day.
 */
export interface NetworkConfig {
  network: "testnet" | "mainnet";
  isMainnet: boolean;
  passphrase: string;
  horizonUrl: string;
  rpcUrl: string;
  explorerBase: string;
  chainId: string; // WalletConnect chain id
  xlmSac: string;
  usdcSac: string | null;
  maxSwapXlmCap: number;
  dailyHarvestCap: number;
}

export const TESTNET_XLM_SAC = "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC";
export const MAINNET_XLM_SAC = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";
// Circle USDC on Stellar mainnet (issuer GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN).
// Verified 2026-12-26 via a live Soroswap mainnet quote: 10 XLM -> 1.148259 USDC.
export const MAINNET_USDC_SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";

export function networkConfig(env: NodeJS.ProcessEnv = process.env): NetworkConfig {
  const requested = (env.LOSSBOOK_NETWORK ?? env.SOROSWAP_NETWORK ?? "testnet").toLowerCase();
  if (requested !== "testnet" && requested !== "mainnet") {
    throw new Error(`Refusing LOSSBOOK_NETWORK=${requested}: expected testnet or mainnet.`);
  }
  if (requested === "mainnet") {
    if (env.LOSSBOOK_MAINNET !== "1") {
      throw new Error("Refusing mainnet: set LOSSBOOK_MAINNET=1 as the explicit owner opt-in.");
    }
    if (env.LOSSBOOK_DEMO_PRICE_USD) {
      throw new Error("Refusing mainnet with LOSSBOOK_DEMO_PRICE_USD set: real funds need a real price.");
    }
    const dir = env.LOSSBOOK_DATA_DIR ?? "";
    if (!/mainnet/i.test(dir)) {
      throw new Error(
        "Refusing mainnet without a separate mainnet data dir (LOSSBOOK_DATA_DIR must contain 'mainnet'): " +
          "the demo/testnet book with seeded lots must never run against real funds.",
      );
    }
    return {
      network: "mainnet",
      isMainnet: true,
      passphrase: "Public Global Stellar Network ; September 2015",
      horizonUrl: env.STELLAR_HORIZON_URL ?? "https://horizon.stellar.org",
      rpcUrl: env.STELLAR_RPC_URL ?? "https://soroban-rpc.mainnet.stellar.gateway.fm",
      explorerBase: "https://stellar.expert/explorer/public",
      chainId: "stellar:pubnet",
      xlmSac: MAINNET_XLM_SAC,
      usdcSac: MAINNET_USDC_SAC,
      maxSwapXlmCap: 10,
      dailyHarvestCap: 1,
    };
  }
  return {
    network: "testnet",
    isMainnet: false,
    passphrase: "Test SDF Network ; September 2015",
    horizonUrl: env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org",
    rpcUrl: env.STELLAR_RPC_URL ?? "https://soroban-testnet.stellar.org",
    explorerBase: "https://stellar.expert/explorer/testnet",
    chainId: "stellar:testnet",
    xlmSac: TESTNET_XLM_SAC,
    usdcSac: null, // testnet USDC resolved/pinned via SOROSWAP_ASSET_OUT
    maxSwapXlmCap: 10,
    dailyHarvestCap: 4,
  };
}
