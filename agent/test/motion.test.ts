import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const html = readFileSync(new URL("../../dashboard/index.html", import.meta.url), "utf8");

test("motion UI: animated hero flow, reveal, count-up, tickers, steps", () => {
  // Hero: staggered rise, vault ring, particles, pulsing XLM->USDC->XLM nodes.
  assert.match(html, /class="vault rise"/);
  assert.match(html, /class="vault-ring"/);
  assert.match(html, /class="particles"/);
  assert.match(html, /@keyframes nodePulse/);
  assert.match(html, /@keyframes arrowDot/);
  // Scroll reveal + numbered section labels, JS-added so content never hides without JS.
  assert.match(html, /IntersectionObserver/);
  assert.match(html, /counter\(lbsec,decimal-leading-zero\)/);
  // Count-up proof stats + simulator total.
  assert.match(html, /function countUp\(/);
  assert.match(html, /countUp\(\$\("proofRuns"\)/);
  assert.match(html, /countUp\(\$\("simTotal"\)/);
  // Proof marquee + live ledger ticker + next-check countdown.
  assert.match(html, /id="proofTicker"/);
  assert.match(html, /@keyframes marqueeMove/);
  assert.match(html, /horizon-testnet\.stellar\.org\/ledgers/);
  assert.match(html, /id="ledgerTicker"/);
  assert.match(html, /id="menuLedger"/);
  assert.match(html, /Next agent check in/);
  // Animated check -> sell -> buy back -> record for demo + simulator.
  assert.match(html, /id="demoSteps"/);
  assert.match(html, /id="simSteps"/);
  assert.match(html, /function animateSteps\(/);
  // Button shine / micro-interactions.
  assert.match(html, /\.btn::after/);
});

test("motion UI: reduced-motion respected, no preloader, core UI intact", () => {
  assert.match(html, /prefers-reduced-motion:reduce\)\{\s*\n?\s*\.rise/);
  assert.match(html, /const reduceMotion = window\.matchMedia/);
  assert.ok(!/preloader/i.test(html));
  // Wallet / menu / refresh-to-top / run log must not regress.
  assert.match(html, /id="connectBtn"/);
  assert.match(html, /id="menuBtn"/);
  assert.match(html, /scrollRestoration='manual'/);
  assert.match(html, /const RUNS_PAGE = 5/);
  assert.match(html, /id="backTop"/);
  // Ledger fetch failure is graceful, never blocks the page.
  assert.match(html, /unavailable right now/);
});
