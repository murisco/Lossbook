import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

// Pure wallet helpers from the dashboard page, exercised with mock envs.
// UX contract (2026-12-24): one simple picker everywhere —
// WalletConnect, Browser wallet, Albedo, View-only. No wallet-specific
// top option, no visible diagnostics.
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
const DESKTOP_UA = "Mozilla/5.0 (Macintosh) Chrome/140";
const SIMPLE_IDS = ["walletconnect", "browser", "albedo", "viewonly"];

test("simple picker ordering in every context: WalletConnect, Browser wallet, Albedo, View-only", () => {
  const envs = [
    api.detectWalletEnv({ stellar: { provider: "freighter", platform: "mobile", version: "1" }, freighterApi: {} }, { userAgent: VARIAL_UA }, "no"),
    api.detectWalletEnv({ freighterApi: {} }, { userAgent: MOBILE_UA }, "no"),
    api.detectWalletEnv({ freighterApi: {} }, { userAgent: DESKTOP_UA }, "yes"),
    api.detectWalletEnv({}, { userAgent: DESKTOP_UA }, "no"),
  ];
  for (const env of envs) {
    const opts = api.buildPickerOptions(env, true);
    assert.equal(opts.map((o: any) => o.id).join(","), SIMPLE_IDS.join(","));
    assert.equal(opts[0].name, "WalletConnect");
    assert.match(opts[0].desc, /Varial, Lobstr, xBull and other Stellar wallet apps/);
    assert.equal(opts[1].name, "Browser wallet");
    assert.ok(opts.every((o: any) => !/connect in this browser|Approve in/i.test(o.name + o.desc)));
  }
});

test("browser wallet shows DETECTED only when a provider actually answered", () => {
  const detected = api.buildPickerOptions(
    api.detectWalletEnv({ freighterApi: {} }, { userAgent: DESKTOP_UA }, "yes"), true);
  assert.equal(detected[1].status, "DETECTED");
  const beaconOnly = api.buildPickerOptions(
    api.detectWalletEnv({ stellar: { provider: "freighter", platform: "mobile", version: "1" } }, { userAgent: VARIAL_UA }, "no"), true);
  assert.equal(beaconOnly[1].status, ""); // beacon has no signing methods
});

test("injected provider: connect + sign via provider (browser wallet path)", async () => {
  const calls: string[] = [];
  const provider = {
    provider: "freighter", platform: "mobile", version: "2",
    requestAccess: async () => { calls.push("access"); return { address: "GABC" }; },
    getNetwork: async () => ({ network: "TESTNET", networkPassphrase: "Test SDF Network ; September 2015" }),
    signTransaction: async (xdr: string) => { calls.push("sign:" + xdr); return { signedTxXdr: "SIGNED" }; },
  };
  const env = api.detectWalletEnv({ stellar: provider, freighterApi: {} }, { userAgent: VARIAL_UA }, "no");
  assert.equal(env.providerMethods, true);
  const got = await api.requestInjectedAccess(provider);
  assert.equal(got.address, "GABC");
  assert.equal(await api.signWithInjected(provider, "XDR1", "GABC", got.passphrase), "SIGNED");
  assert.equal(calls.join(","), "access,sign:XDR1");
});

test("deep links: Open wallet app / Open Lobstr, app schemes, never bare wc:", () => {
  const uri = "wc:abc@2?relay-protocol=irn&symKey=deadbeef";
  const links = api.wcDeepLinks(uri);
  assert.equal(links[0].label, "Open wallet app");
  assert.equal(links[0].href, "freighterwallet://wc-redirect?uri=" + encodeURIComponent(uri));
  assert.equal(links[1].label, "Open Lobstr");
  assert.equal(links[1].href, "lobstr://wc?uri=" + encodeURIComponent(uri));
  assert.ok(links.every((l: any) => !l.href.startsWith("wc:")));
});

test("page: one Connect Wallet label, no special Varial option, no visible diagnostics", () => {
  assert.ok(!html.includes("Connect Varial Wallet"));
  assert.ok(!html.includes("Approve in Varial"));
  assert.ok(!html.includes("connect in this browser"));
  assert.ok(!html.includes("pickerDiag"), "diagnostics must not render to users");
  assert.ok(html.includes("console.debug"), "diagnostics go to console only");
  assert.ok(!html.includes("deposits need the Varial Wallet desktop extension"));
  assert.ok(html.includes(">Connect Wallet</button>"));
  assert.ok(html.includes("warmWalletConnect"), "sign-client preloaded on page load");
  assert.ok(html.includes("restoreWalletConnectSession"), "session restored on reload");
});

test("sign result UX: approve toast dismissed on settle, result announced in view", () => {
  // signWithWallet wraps signing and always hides the approve toast.
  assert.match(html, /async function signWithWallet\(xdr\)[\s\S]*?finally \{\s*hideToast\(\);/);
  assert.ok(html.includes("function hideToast()"));
  // Success/error: fixed toast (auto-dismiss ~6s ok / 9s err) + inline
  // record scrolled into view, so nothing hides below the fold.
  assert.match(html, /function announceResult\(html, toastText, kind\) \{[\s\S]*?toast\(toastText, kind, kind === "err" \? 9000 : 6000\);[\s\S]*?scrollIntoView/);
  for (const path of ["Deposited ", "Deposit failed: ", "Agent ", "Pause failed: ", "Your vault is live: ", "Create vault failed: "]) {
    assert.ok(html.includes('announceResult(') && html.includes(path), path);
  }
  assert.ok(!html.includes('walletMsg("✅ Deposited'), "deposit success must announce, not sit below fold");
  assert.match(html, /\.toast\{position:fixed/);
});

test("connected state copy: headings/intro switch, no connect prompt when connected", () => {
  for (const id of ["walletSectionTitle", "walletIntro", "walletCardTitle", "heroNote"]) {
    assert.ok(html.includes('id="' + id + '"'), id);
  }
  assert.match(html, /walletCardTitle"\)\.textContent = wallet\.viewOnly \? "View-only address" : "Wallet connected"/);
  assert.match(html, /walletSectionTitle"\)\.textContent = wallet\.viewOnly \? "Viewing a testnet address" : "Wallet connected"/);
  assert.ok(html.includes("Your wallet is connected on <strong>Stellar testnet</strong>"));
  assert.ok(html.includes("Signing stays in your wallet — LossBook never sees your keys."));
  // disconnected resets copy
  assert.match(html, /if \(!connected\) \{[\s\S]*?walletCardTitle"\)\.textContent = "Connect wallet";/);
});

test("nav UX: hamburger menu, no agent pill, hero clean, refresh to top", () => {
  assert.ok(html.includes('id="menuBtn"') && html.includes('aria-expanded="false"') && html.includes('id="siteMenu"'));
  for (const item of ["Try it", "How it works", "Proof", "Agent log", "Wallet", "Simulator", "Contract ↗", "GitHub ↗", "Download tax CSV"]) assert.ok(html.includes(item), item);
  assert.ok(!html.includes("Agent live · Stellar testnet"));
  assert.ok(!html.includes(">View contract ↗</a>"));
  assert.ok(html.includes("history.scrollRestoration='manual'"));
  assert.ok(html.includes("if(!location.hash)"));
  assert.match(html, /document\.addEventListener\("click"[\s\S]*?setMenu\(false\)/);
});

test("refresh stays at top: session restore never scrolls or toasts", () => {
  assert.ok(html.includes('setConnected(address, "WalletConnect", { restored: true })'));
  assert.match(html, /if \(restored\) \{[\s\S]*?stayAtTopAfterRestore\(\);[\s\S]*?return;/);
  assert.ok(html.includes("function stayAtTopAfterRestore()"));
  assert.match(html, /if \(location\.hash \|\| userInteracted\) return;/);
  // load-time browser-wallet probe must not overwrite connected hint copy
  assert.match(html, /if \(!wallet\.address\) \$\("walletHint"\)\.textContent = "WalletConnect for wallet apps/);
});

test("back-to-top: appears after scroll, accessible, layered under toast/modal", () => {
  assert.ok(html.includes('id="backTop"') && html.includes('aria-label="Back to top"'));
  assert.match(html, /window\.scrollY > 600/);
  assert.match(html, /addEventListener\("scroll", updateBackTop, \{ passive: true \}\)/);
  assert.match(html, /scrollTo\(\{ top: 0, behavior: reduce \? "auto" : "smooth" \}\)/);
  assert.ok(html.includes("env(safe-area-inset-bottom)") && html.includes("env(safe-area-inset-right)"));
  // z-index 90 sits below modal backdrop (95) and toast (200), so it never covers them
  assert.match(html, /\.back-top\{[^}]*z-index:90/);
  assert.match(html, /\.back-top\{[^}]*visibility:hidden;pointer-events:none/);
});

test("hamburger menu actually opens on phone: not hidden by mobile nav rule", () => {
  // root cause 2026-12-26: @media<=980px `.nav nav{display:none}` hid the
  // menu <nav class="site-menu"> itself, so taps toggled hidden with no visual
  assert.ok(!html.includes(".nav nav{display:none}"), "mobile rule must exempt .site-menu");
  assert.ok(html.includes(".nav nav:not(.site-menu){display:none}"));
  // explicit block beats .nav nav{display:flex} (menu would be a row on desktop)
  assert.match(html, /\.nav-actions \.site-menu\{display:block;position:absolute/);
  assert.ok(html.includes("[hidden]{display:none!important}"), "hidden still wins when closed");
  // tap target hardening + stacking below modal(95)/toast(200)
  assert.match(html, /\.menu-btn\{[^}]*pointer-events:auto;touch-action:manipulation/);
  assert.match(html, /\.menu-btn span\{pointer-events:none/);
  assert.match(html, /header\{position:sticky;top:0;z-index:94/);
  // handler lives in its own script right after </header>, before main script
  const headerEnd = html.indexOf("</header>");
  const handler = html.indexOf('menuBtn.addEventListener("click"');
  const mainScript = html.indexOf('src="/freighter-api.js"');
  assert.ok(headerEnd > -1 && handler > headerEnd && handler < mainScript, "menu handler isolated from main script");
});

test("withdraw own deposit: per-depositor ledger UI, no trapped funds", () => {
  assert.ok(html.includes('id="yourDeposit"') && html.includes("Your deposit in vault"));
  assert.ok(html.includes('id="withdrawForm"') && html.includes('id="withdrawBtn"'));
  assert.ok(html.includes('fetch("/api/withdraw/build"'));
  assert.ok(html.includes("withdraw your own deposit yourself anytime") || html.includes("Withdraw my deposit"));
  assert.ok(!html.includes("withdraw is owner-only"), "trapped-funds warning must be gone");
  assert.ok(html.includes("CDBDXILPWFFBL4KBQND6NONN7AYIAVDAGBMDOK5CVPCPHSDMSZMPNVH5"), "v3 vault linked");
});
