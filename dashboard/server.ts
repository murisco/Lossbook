import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unrealised } from "../agent/src/fifo.ts";
import { loadState } from "../agent/src/store.ts";

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 4173);

const server = createServer(async (req, res) => {
  try {
    if (req.url === "/api/state") {
      const state = await loadState();
      const last = state.runs.at(-1);
      const price = last?.price ?? {
        asset: state.policy.asset,
        priceUsd: 0.3,
        source: "demo seed (run npm run demo)",
        fetchedAt: new Date().toISOString(),
      };
      res.writeHead(200, { "content-type": "application/json" });
      const harvests = state.runs.filter((r) => r.decision.action === "harvest");
      const proof = {
        runs: state.runs.length,
        harvests: harvests.length,
        lossesBookedUsd: harvests.reduce((a, r) => a + r.decision.realisedLossUsd, 0),
        missedRuns: state.missedRuns ?? 0,
        lastRunAt: state.lastRunAt ?? null,
        anchoredRuns: state.runs.filter((r) => r.proofTxHash).length,
      };
      res.end(JSON.stringify({ ...state, price, unrealised: unrealised(state.lots, price), proof }));
      return;
    }
    if (req.url === "/api/demo/run" && req.method === "POST") {
      process.env.LOSSBOOK_DEMO_PRICE_USD = process.env.LOSSBOOK_DEMO_PRICE_USD ?? "0.30";
      const { runOnce } = await import("../agent/src/run-once.ts");
      const record = await runOnce("demo");
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(record));
      return;
    }
    const html = await readFile(join(here, "index.html"), "utf8");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  } catch (err) {
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: (err as Error).message }));
  }
});

server.listen(port, "0.0.0.0", () => console.log(`LossBook dashboard: http://0.0.0.0:${port}`));

// On Railway (single service) run the 30-minute agent scheduler in-process.
if (process.env.LOSSBOOK_RUN_AGENT === "1") {
  const { runScheduler } = await import("../agent/src/scheduler.ts");
  runScheduler().catch((err) => console.error(`[agent] scheduler failed: ${(err as Error).message}`));
}
