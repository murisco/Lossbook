import { rm } from "node:fs/promises";
import { runOnce } from "./run-once.ts";
import { runLogPath, taxCsvPath } from "./store.ts";

/**
 * Judge demo: no real money, no keys to provide.
 * Seeds FIFO lots bought at $0.42/$0.38, sets a disclosed demo price of $0.30
 * (down ~29% on the first lot), runs the agent once, and anchors the proof
 * hash on Stellar testnet via a throwaway Friendbot account.
 */
process.env.LOSSBOOK_DEMO_PRICE_USD = process.env.LOSSBOOK_DEMO_PRICE_USD ?? "0.30";
await rm(runLogPath, { force: true }); // fresh seeded book for a clean demo

const record = await runOnce("demo");
const d = record.decision;
console.log("LossBook demo run");
console.log(`  Price: $${record.price.priceUsd} (${record.price.source})`);
console.log(`  Decision: ${d.action.toUpperCase()} — ${d.reason}`);
if (d.action === "harvest") {
  console.log(`  Booked loss: $${d.realisedLossUsd.toFixed(2)} on ${d.amount} ${d.asset} (position kept via rebuy lot)`);
  console.log(`  New cost basis: $${d.newLot?.costPerUnitUsd}/unit`);
}
console.log(`  Swap: ${record.swap?.mode ?? "none"} — ${record.swap?.note ?? ""}`);
console.log(`  Proof tx: ${record.proofTxHash ?? "not anchored (dry/offline run)"}`);
if (record.proofExplorerUrl) console.log(`  Explorer: ${record.proofExplorerUrl}`);
console.log(`  Run log: ${runLogPath}`);
console.log(`  Tax CSV: ${taxCsvPath}`);
console.log("Next: npm start  ->  http://localhost:4173");
