import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Extract the pure wallet-env helpers from the dashboard page and exercise
// them with mock environments (Varial in-app browser, injected provider,
// plain mobile Safari, desktop extension).
const html = readFileSync(new URL("../../dashboard/index.html", import.meta.url), "utf8");
const block = html.match(/\/\* wallet-env:start[\s\S]*?\*\/([\s\S]*?)\/\* wallet-env:end \*\//)![1];
const sandbox: Record<string, unknown> = { console };
vm.createContext(sandbox);
vm.runInContext(
  block +
    "\n;this.__api = { detectWalletEnv, walletDiagText, wcDeepLinks, buildPickerOptions, requestInjectedAccess, signWithInjected };",
  sandbox,
);
const api = sandbox.__api as any;

const MOBILE_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
const VARIAL_UA = MOBILE_UA + " FreighterMobile/1.32.30";

test("inside Varial browser: beacon detected, top option is in-app approve, no QR-first", () => {
  const win = { stellar: { provider: "freighter", platform: "mobile", version: "1.32.30" }, freighterApi: {} };
  const env = api.detectWalletEnv(win, { userAgent: VARIAL_UA }, "no");
  assert.equal(env.inVarialBrowser, true);
  assert.equal(env.providerMethods, false); // production beacon carries no methods
  const opts = api.buildPickerOptions(env, true);
  assert.equal(opts[0].id, "walletconnect-varial");
  assert.match(opts[0].name, /connect in this browser/);
  assert.match(opts[0].desc, /no QR/);
  assert.match(api.walletDiagText(env), /in-Varial-browser YES/);
  assert.match(api.walletDiagText(env), /beacon freighter\/mobile v1\.32\.30/);
  assert.match(api.walletDiagText(env), /provider methods no/);
});

test("beacon alone (no UA marker) still counts as in-Varial-browser", () => {
  const env = api.detectWalletEnv(
    { stellar: { provider: "freighter", platform: "mobile", version: "1" } },
    { userAgent: MOBILE_UA }, "no");
  assert.equal(env.inVarialBrowser, true);
  assert.equal(api.buildPickerOptions(env, true)[0].id, "walletconnect-varial");
});

test("injected provider with methods on mobile: one-tap connect + sign via provider", async () => {
  const calls: string[] = [];
  const provider = {
    provider: "freighter", platform: "mobile", version: "2",
    requestAccess: async () => { calls.push("access"); return { address: "GABC" }; },
    getNetwork: async () => ({ network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" }),
    signTransaction: async (xdr: string) => { calls.push("sign:" + xdr); return { signedTxXdr: "SIGNED" }; },
  };
  const env = api.detectWalletEnv({ stellar: provider, freighterApi: {} }, { userAgent: VARIAL_UA }, "no");
  assert.equal(env.providerMethods, true);
  assert.equal(api.buildPickerOptions(env, true)[0].id, "varial-injected");
  const got = await api.requestInjectedAccess(provider);
  assert.equal(got.address, "GABC");
  assert.equal(got.passphrase, "Test SDF Network ; September 2015");
  const signed = await api.signWithInjected(provider, "XDR1", "GABC", got.passphrase);
  assert.equal(signed, "SIGNED");
  assert.deepEqual(calls, ["access", "sign:XDR1"]);
});

test("desktop extension answered: injected option first on any UA", () => {
  const env = api.detectWalletEnv({ freighterApi: {} }, { userAgent: "Mozilla/5.0 (Macintosh) Chrome/140" }, "yes");
  assert.equal(api.buildPickerOptions(env, true)[0].id, "varial-injected");
});

test("plain mobile Safari: WalletConnect first, diag shows beacon absent", () => {
  const env = api.detectWalletEnv({ freighterApi: {} }, { userAgent: MOBILE_UA }, "no");
  assert.equal(env.inVarialBrowser, false);
  assert.equal(api.buildPickerOptions(env, true)[0].id, "walletconnect");
  assert.match(api.walletDiagText(env), /beacon absent/);
  assert.match(api.walletDiagText(env), /extension answered no/);
});

test("deep links are app-specific schemes with encoded pairing URI, never bare wc:", () => {
  const uri = "wc:abc@2?relay-protocol=irn&symKey=deadbeef";
  const links = api.wcDeepLinks(uri);
  assert.equal(links[0].href, "freighterwallet://wc?uri=" + encodeURIComponent(uri));
  assert.equal(links[1].href, "lobstr://wc?uri=" + encodeURIComponent(uri));
  assert.ok(links.every((l: any) => !l.href.startsWith("wc:")));
});

test("page never links the bare pairing URI as the open-app button", () => {
  assert.ok(!html.includes("href='\" + esc(uri)"), "generic wc: href must be gone");
  assert.ok(html.includes("freighterwallet://wc?uri="));
  assert.ok(html.includes("pickerDiag"));
});
