import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { unrealised } from "../agent/src/fifo.ts";
import { loadState, taxCsv } from "../agent/src/store.ts";
import {
  WalletError,
  buildCreateVaultXdr,
  buildDepositXdr,
  buildInitializeVaultXdr,
  buildPauseXdr,
  buildWithdrawXdr,
  fundWithFriendbot,
  readHoldings,
  readVault,
  submitSignedXdr,
  SHARED_VAULT_OWNER,
  VAULT_CONTRACT_ID,
} from "./wallet.ts";
import { COUNTRY_MODES, countryMode } from "../agent/src/countries.ts";
import { chartData, explainRun, simulateSamples } from "../agent/src/insights.ts";
import { liveSwapSettings } from "../agent/src/live-swap.ts";
import { fetchPrice } from "../agent/src/price.ts";
import { checkDueUserVaults, publicRegistration, upsertRegistration, verifyVault } from "../agent/src/user-vaults.ts";
import { saveState } from "../agent/src/store.ts";
import { validateAddress, validateContractId } from "./wallet.ts";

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
        source: "demo price (disclosed)",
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
      const settings = liveSwapSettings();
      const today = new Date().toISOString().slice(0, 10);
      const liveToday = state.runs.filter((r) => r.startedAt.slice(0, 10) === today && r.decision.action === "harvest" && r.swap?.mode === "live-testnet").length;
      const budget = { liveToday, dailyCap: settings.dailyCap, maxSwapXlm: settings.maxSwapXlm, liveEnabled: settings.enabled };
      sendJson(res, 200, {
        ...state, userVaults: state.userVaults.map((r) => ({ id: r.id, contractId: r.contractId, shared: r.shared, lastCheckAt: r.lastCheckAt, nextCheckAt: r.nextCheckAt, lastResult: r.lastResult })), price, unrealised: unrealised(state.lots, price), proof, budget,
        chart: chartData(state.runs, state.missedRuns ?? 0),
        explanation: explainRun(last, state.policy, budget),
        countries: Object.values(COUNTRY_MODES),
        country: countryMode(state.policy.country),
      });
      return;
    }
    if (url.pathname === "/api/tax.csv") {
      const state = await loadState();
      res.writeHead(200, { "content-type": "text/csv; charset=utf-8", "content-disposition": 'attachment; filename="lossbook-tax-export.csv"' });
      res.end(taxCsv(state));
      return;
    }
    if (url.pathname === "/api/demo/run" && req.method === "POST") {
      process.env.LOSSBOOK_DEMO_PRICE_USD = process.env.LOSSBOOK_DEMO_PRICE_USD ?? "0.30";
      const { runOnce } = await import("../agent/src/run-once.ts");
      const record = await runOnce("demo");
      sendJson(res, 200, record);
      return;
    }
    if (url.pathname === "/api/config") {
      // Public config only. A Reown/WalletConnect project ID is a public
      // client identifier (allowlist origins in the Reown dashboard), not a secret.
      const projectId = process.env.REOWN_PROJECT_ID ?? process.env.WALLETCONNECT_PROJECT_ID ?? null;
      sendJson(res, 200, {
        network: "testnet",
        chainId: "stellar:testnet",
        walletConnect: { enabled: Boolean(projectId), projectId },
        vaultContractId: VAULT_CONTRACT_ID,
        sharedVaultOwner: SHARED_VAULT_OWNER,
        countries: Object.values(COUNTRY_MODES),
      });
      return;
    }
    if (url.pathname === "/api/simulate") {
      const state = await loadState();
      let price;
      try { price = await fetchPrice(state.policy.asset); }
      catch { price = state.runs.at(-1)?.price ?? { asset: "XLM", priceUsd: 0.26, source: "demo price (disclosed fallback)", fetchedAt: new Date().toISOString() }; }
      sendJson(res, 200, simulateSamples(state.policy, price, countryMode(url.searchParams.get("country")).code));
      return;
    }
    if (url.pathname === "/api/holdings" && req.method === "GET") {
      sendJson(res, 200, await readHoldings(url.searchParams.get("address")));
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
      sendJson(res, 200, await readVault(url.searchParams.get("contractId") ?? undefined, url.searchParams.get("address") ?? undefined));
      return;
    }
    if (url.pathname === "/api/vault/pause/build" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await buildPauseXdr(body.address, body.paused === true, body.contractId));
      return;
    }
    if (url.pathname === "/api/vault/create/build" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await buildCreateVaultXdr(body.address));
      return;
    }
    if (url.pathname === "/api/vault/initialize/build" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await buildInitializeVaultXdr(body.address, body.contractId));
      return;
    }
    if (url.pathname === "/api/friendbot" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await fundWithFriendbot(body.address));
      return;
    }
    if (url.pathname === "/api/deposit/build" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await buildDepositXdr(body.address, body.amount, body.contractId));
      return;
    }
    if (url.pathname === "/api/withdraw/build" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await buildWithdrawXdr(body.address, body.amount, body.contractId));
      return;
    }
    if (url.pathname === "/api/deposit/submit" && req.method === "POST") {
      const body = await readJsonBody(req);
      sendJson(res, 200, await submitSignedXdr(body.signedXdr));
      return;
    }

    if (url.pathname === "/api/user-vault/register" && req.method === "POST") {
      const body = await readJsonBody(req);
      const owner = validateAddress(body.address);
      const contractId = body.contractId ? validateContractId(body.contractId) : VAULT_CONTRACT_ID;
      const lotIn = (body.lot ?? {}) as Record<string, unknown>;
      const amount = Number(lotIn.amount), cost = Number(lotIn.costPerUnitUsd ?? lotIn.cost);
      const date = String(lotIn.acquiredAt ?? lotIn.date ?? "");
      if (!(amount > 0 && amount <= 100000) || !(cost > 0 && cost < 100) || !/^\d{4}-\d{2}-\d{2}/.test(date)) {
        sendJson(res, 400, { error: "Add a valid purchase lot: amount, cost per XLM and bought-on date." }); return;
      }
      const vault = await readVault(contractId, owner);
      const probe = { id: "", owner, contractId, shared: contractId === VAULT_CONTRACT_ID, country: String(body.country ?? "OTHER"),
        lots: [], harvestedKeys: [], scheduledRebuys: [], createdAt: "", updatedAt: "", lastCheckAt: null, nextCheckAt: null, lastResult: null, lastRunId: null };
      const problem = verifyVault(probe, vault);
      if (problem) { sendJson(res, 400, { error: problem, vault }); return; }
      const state = await loadState();
      const reg = upsertRegistration(state, { owner, contractId, shared: contractId === VAULT_CONTRACT_ID,
        country: String(body.country ?? "OTHER"),
        lot: { id: `user-lot-${Date.now()}`, asset: "XLM", amount, costPerUnitUsd: cost, acquiredAt: date } });
      await saveState(state);
      sendJson(res, 200, { ok: true, registration: publicRegistration(reg), vault });
      return;
    }
    if (url.pathname === "/api/user-vault/status" && req.method === "GET") {
      const owner = validateAddress(url.searchParams.get("address"));
      const contractId = url.searchParams.get("contractId") ? validateContractId(url.searchParams.get("contractId")) : VAULT_CONTRACT_ID;
      const state = await loadState();
      const reg = state.userVaults.find((r) => r.owner === owner && r.contractId === contractId);
      sendJson(res, 200, { registered: Boolean(reg), registration: reg ? publicRegistration(reg) : null });
      return;
    }
    if (url.pathname === "/api/user-vault/check" && req.method === "POST") {
      const body = await readJsonBody(req);
      const owner = validateAddress(body.address);
      const contractId = body.contractId ? validateContractId(body.contractId) : VAULT_CONTRACT_ID;
      const state0 = await loadState();
      const reg0 = state0.userVaults.find((r) => r.owner === owner && r.contractId === contractId);
      if (!reg0) { sendJson(res, 404, { error: "Vault not registered yet. Deposit and add a purchase lot first." }); return; }
      const runs = await checkDueUserVaults({ readVault: (cid, o) => readVault(cid, o) }, reg0.id);
      const state = await loadState();
      const reg = state.userVaults.find((r) => r.id === reg0.id);
      sendJson(res, 200, { ok: true, run: runs[0] ?? null, registration: reg ? publicRegistration(reg) : null });
      return;
    }
    if (url.pathname.startsWith("/api/")) { sendJson(res, 404, { error: "Unknown API route." }); return; }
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
