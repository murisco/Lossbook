import { createHash } from "node:crypto";
// @stellar/stellar-sdk is the only runtime dependency (testnet proof anchoring).
import {
  Asset,
  Horizon,
  Keypair,
  Memo,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";

export const HORIZON_TESTNET = process.env.STELLAR_HORIZON_URL ?? "https://horizon-testnet.stellar.org";

/**
 * Anchor a run record on Stellar testnet: hash the canonical JSON and put the
 * hash in a transaction memo from a throwaway Friendbot-funded account.
 * Testnet only. The generated secret never leaves memory and is never printed.
 */
export async function anchorRunProof(
  record: unknown,
): Promise<{ txHash: string; explorerUrl: string; account: string }> {
  const server = new Horizon.Server(HORIZON_TESTNET);
  const keypair = Keypair.random();
  const account = keypair.publicKey();

  const friendbot = await fetch(`https://friendbot.stellar.org?addr=${encodeURIComponent(account)}`, {
    signal: AbortSignal.timeout(20_000),
  });
  if (!friendbot.ok) throw new Error(`Friendbot funding failed: HTTP ${friendbot.status}`);

  const hashHex = createHash("sha256").update(JSON.stringify(record)).digest("hex");
  const source = await server.loadAccount(account);
  const tx = new TransactionBuilder(source, {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(
      Operation.payment({
        destination: account,
        asset: Asset.native(),
        amount: "0.0000001",
      }),
    )
    .addMemo(Memo.hash(Buffer.from(hashHex, "hex")))
    .setTimeout(120)
    .build();
  tx.sign(keypair);
  const result = await server.submitTransaction(tx);
  return {
    txHash: result.hash,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${result.hash}`,
    account,
  };
}
