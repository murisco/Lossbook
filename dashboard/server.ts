import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unrealised } from "../agent/src/fifo.ts";
import { loadState } from "../agent/src/store.ts";
import {
  WalletError,
  buildDepositXdr,
  fundWithFriendbot,
  readVault,
  submitSignedXdr,
} from "./wallet.ts";

const here = dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 4173);

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 200_000) throw new WalletError("Request body too large.", 413);
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new WalletError("Request body must be JSON.");
  }
}

function sendJson(res: import("node:http").ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === "/api/state") {
      const state = await loadState();
      const last = state.runs.at(-1);
      const price = last?.price ?? {
        asset: state.policy.asset,
        priceUsd: 0.3,
        source: "demo seed (run npm run demo)",
        fetchedAt: new Date().toISOString(),
      };
      const harvests = state.runs.filter((r) => r.decision.action === "harvest");
      const proof = {
        runs: state.runs.length,
        harvests: harvests.length,
        lossesBookedUsd: harvests.reduce((a, r) => a + r.decision.realisedLossUsd, 0),
        missedRuns: state.missedRuns ?? 0,
        lastRunAt: state.lastRunAt ?? null,
        anchoredRuns: state.runs.filter((r) => r.proofTxHash).length,
      };
      sendJson(res, 200, { ...state, price, unrealised: unrealised(state.lots, price), proof });
      return;
    }
    if (url.pathname === "/api/demo/run" && req.method === "POST") {
      process.env.LOSSBOOK_DEMO_PRICE_USD = process.env.LOSSBOOK_DEMO_PRICE_USD ?? "0.30";
      const { runOnce } = await import("../agent/src/run-once.ts");
      const record = await runOnce("demo");
      sendJson(res, 200, record);
      return;
    }
    // --- Wallet (Varial Wallet, formerly Freighter; testnet only) ---
    if (url.pathname === "/freighter-api.js") {
      // Official @stellar/freighter-api bundle, served same-origin so the
      // page needs no external assets. Exposes window.freighterApi.
      const js = await readFile(
        join(here, "..", "node_modules", "@stellar", "freighter-api", "build", "index.min.js"),
        "utf8",
      );
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "public, max-age=86400",
      });
      res.end(js);
      return;
    }
    if (url.pathname === "/api/vault" && req.method === "GET") {
      sendJson(res, 200, await readVault());
      return;
    }
    if (url.pathname === "/api/friendbot" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await fundWithFriendbot(body.address));
      return;
    }
    if (url.pathname === "/api/deposit/build" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await buildDepositXdr(body.address, body.amount));
      return;
    }
    if (url.pathname === "/api/deposit/submit" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await submitSignedXdr(body.signedXdr));
      return;
    }
    const html = await readFile(join(here, "index.html"), "utf8");
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(html);
  } catch (err) {
    const status = err instanceof WalletError ? err.status : 500;
    sendJson(res, status, { error: (err as Error).message });
  }
});

server.listen(port, "0.0.0.0", () => console.log(`LossBook dashboard: http://0.0.0.0:${port}`));

// On Railway (single service) run the 30-minute agent scheduler in-process.
if (process.env.LOSSBOOK_RUN_AGENT === "1") {
  const { runScheduler } = await import("../agent/src/scheduler.ts");
  runScheduler().catch((err) => console.error(`[agent] scheduler failed: ${(err as Error).message}`));
}
