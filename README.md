# LossBook — Stellar

**An AI agent on Stellar that books your crypto losses for tax while you keep the coin.**

You sign one capped permission. Every 30 minutes LossBook compares what you paid for each purchase lot (FIFO) with today's price. When a coin is down far enough that booking the loss is worth more than the swap costs, the agent swaps it to USDC and straight back, records the realised loss and new cost basis, and publishes the proof.

Built for **Stellar Hacks: Full Orbit** (DoraHacks, Dec 2026). Testnet only in this build. Not tax advice.

## Proof first

| Item | Value |
|---|---|
| GitHub repo | https://github.com/murisco/Lossbook |
| Live demo | https://lossbook-production.up.railway.app — live, agent running every 30 min |
| Soroban vault contract (testnet) | [`CBUURFXOXQDRN5TMCSCYN3RY53DDBGQXXB6MOGSQXSEWXQCKAFPJCFOF`](https://stellar.expert/explorer/testnet/contract/CBUURFXOXQDRN5TMCSCYN3RY53DDBGQXXB6MOGSQXSEWXQCKAFPJCFOF) — deployed 2026-12-23, WASM hash `3c0ae53c…188e7` |
| Vault deploy txs (testnet) | upload [`dd417a7d…7d6ee`](https://stellar.expert/explorer/testnet/tx/dd417a7de4443953aa42096388ea160716d83c8a1ce3b23e2917202a7d77d6ee) · create [`dbb5f243…16287`](https://stellar.expert/explorer/testnet/tx/dbb5f243ead2069738d0314e50fe964da42b5b6ae054fe01cdb31e6685816287) · initialize [`3ec1e941…8b210`](https://stellar.expert/explorer/testnet/tx/3ec1e94155cd9290251ca7da701e3861adda2fbebce2d51e43280c2cc068b210) · deposit 100 XLM [`20a95403…079a0`](https://stellar.expert/explorer/testnet/tx/20a9540380f069d3a3deb549eccaf30d793b28fda7a7c0b26502f240499079a0) |
| On-chain harvest receipt | record_harvest [`19e68863…fcdae`](https://stellar.expert/explorer/testnet/tx/19e68863e1a058edfeb69ff4966aba1beee03c7a6ecd28b07c78693bd05fcdae) — receipt #0, verified by simulation: balance 100 XLM, harvest_count 1, total_loss_booked 120000000 (`data/deployment-testnet.json`) |
| Testnet owner account | `GDOQR27Q3H7AQ46PWCBPMIFA7ULWFPXWC55KBQV3RX6OT2NZMO2RNZJP` (Friendbot tx `6d89fdd2…a0685`) |
| Testnet agent account | `GDH2636GEZKFSOU6MRDLTVE6DY3DE5NOMCGQT4X7OREZ5AS3YESQMRJF` (Friendbot tx `58389701…741cc`) |
| Demo run | HARVEST decision, $120.00 loss booked on 1,000 XLM, position kept (`data/run-log.json`, `data/tax-export.csv`) |
| Tests | Agent: 45/45 pass (`npm test`, incl. mocked Soroswap, scheduler, wallet + Friendbot). Contract: 3/3 pass (`cargo test`, soroban-sdk 25) |
| Soroswap testnet swap | ✅ **Live-verified 2026-12-23**: 10 XLM → 1.1290183 USDC ([sell tx](https://stellar.expert/explorer/testnet/tx/09fbf71ed3ab356c9e1d9e6ade2d593d2a08e33fb9fad6bdd7833f1adb9ba672)) → 9.9400916 XLM ([rebuy tx](https://stellar.expert/explorer/testnet/tx/dc18972b7cb2152a6454d81c0fb6ed7dc07c87ea250b4020bd52e691cdacac5d)), both SUCCESS (`data/live-swap-proof.json`). First **unattended** live run on Railway 2026-12-23 14:45 UTC: agent harvested at disclosed demo price $0.26, capped slice 10 XLM sold ([sell tx](https://stellar.expert/explorer/testnet/tx/5429bb96a8eed7dce73082adf590e46db5d06961e2b7fe44b2790eb38bfca7f3)) and 9.9400907 XLM rebought ([rebuy tx](https://stellar.expert/explorer/testnet/tx/51b2821c54b5589bf3e10bb3c7b76a7df23410c5877d0a2752343ec933c95ade)), both SUCCESS; $40 loss booked on the 1,000 XLM lot, position kept. |
| Agent scheduler | `npm run agent` — 30-min loop, missed-run detection, idempotency guard; 156 checks, 4 harvests, $220 losses booked, 0 missed as of 2026-12-26 11:38 WAT (live `/api/state`); refresh at submission |

## How it works

1. **Deposit + one capped permission.** Funds sit in a Soroban vault. The policy caps what the agent can touch: allowed asset, max amount per harvest, minimum loss threshold (bps), expiry, and an owner kill switch (pause/withdraw anytime).
2. **FIFO lots + global country modes.** Purchase lots are matched first-in, first-out. Pick where you pay tax: Nigeria / United States / Other use instant sell + buyback; United Kingdom / Canada / Australia use 31-day delayed buyback (sell to USDC now, agent schedules the rebuy). Nigeria mode additionally models losses as ring-fenced to digital-asset gains. Simplified model, not tax advice.
3. **Agent checks every 30 minutes.** Price source is shown for every number (CoinGecko public API, Soroswap quote, or disclosed demo price).
4. **Harvest only when worth it.** Estimated tax benefit must beat estimated fees + slippage, and the loss must clear the policy threshold.
5. **Swap out, buy back per country mode.** Instant mode: asset → USDC → asset straight away, position kept, new cost basis recorded. 31-day mode: asset → USDC now, scheduled buyback recorded and executed when due.
6. **Public proof.** Every run — harvest or no harvest — is logged with price source, decision reason and Stellar transaction hash. A tax-ready CSV exports every booked loss.

## Try it (no real money, no keys)

```bash
npm install
npm run demo     # seeds a loss, runs the decision engine, anchors proof on Stellar testnet
npm run demo:dry # same, without proof anchoring (offline)
npm start        # dashboard + public proof page at http://localhost:4173
npm run agent    # 30-minute scheduler loop (run log + missed-run detection)
npm test         # 41 tests: FIFO + country modes, simulator, Soroswap adapter (mocked), scheduler, wallet validation
```

The demo generates a throwaway Stellar **testnet** account, funds it with Friendbot, and anchors the run-log hash in a testnet transaction memo. No secret is printed or committed.

## Judge test procedure — try it in 2 minutes (wallet connect)

Live site: https://lossbook-production.up.railway.app — testnet only, no real money.

1. **Install Varial Wallet (formerly Freighter), switch to Testnet.** Freighter is now **Varial Wallet** — same wallet, new name. On a computer, install the [Varial Wallet extension](https://www.freighter.app/), create a wallet, then Varial → Settings → Network → **Testnet**. LossBook refuses mainnet. **On a phone:** install the Varial Wallet app, create a wallet, switch it to **Testnet**, then tap Connect Wallet → WalletConnect → Open wallet app and approve.
2. **Connect.** On the live site tap **Connect Wallet**, choose **WalletConnect** (wallet app) or **Browser wallet**, and approve in your wallet. You should see your address with a green **TESTNET** badge next to the live vault balance. Signing never leaves your wallet.
3. **Fund free test XLM.** Tap **"Fund with test XLM (Friendbot)"** in the wallet panel. Friendbot sends free testnet XLM to your address and your balance refreshes (already-funded accounts are detected and not re-funded).
4. **Add a purchase lot.** Enter e.g. **100 XLM bought at $0.42** in "Add a purchase lot". LossBook previews your unrealised loss at the disclosed demo price and whether the agent would HARVEST or SKIP.
5. **Deposit a small amount.** Deposit e.g. **1–10 test XLM**, sign in your wallet, and you get a transaction hash with a Stellar Expert link; the vault balance updates live.
6. **Check the proof.** The agent run log shows `live-testnet` sell + rebuy hashes, the on-chain section links the vault contract, and booked losses export to the tax-ready CSV (`data/tax-export.csv`).

Honest notes: shared demo vault on Stellar testnet — deposits are real testnet transactions but withdraw is owner-only by contract design, so deposit small test amounts only, never real funds. The book uses a disclosed demo XLM price; live Soroswap testnet swaps are capped at 10 XLM per harvest. Estimates only — not tax advice.

## Wallet connect — app, desktop, anything

One **Connect Wallet** button opens a picker (device-ordered: phones see app
signing first, desktops see extensions first):

- **WalletConnect:** Varial, Lobstr, xBull and other Stellar wallet apps — Open wallet app on phone, QR on desktop; signs via `stellar_signXDR` on `stellar:testnet`. **Enabled on the live site** (setup doc: `docs/WALLETCONNECT.md`).
- **Browser wallet:** extension/injected wallet detected in the browser (Varial/Freighter, xBull, Lobstr).
- **Web wallet:** Albedo popup (no extension).
- **Fallback:** view-only address paste — balance, Friendbot, previews; clearly labelled, cannot sign.

Deposit and pause signing go through one unified `signTransaction`
abstraction, so whichever wallet connected signs. Holdings auto-read from
Horizon (XLM + trustlines) and prefill the lot form. **Create my vault**
deploys your own vault from the same WASM hash (you sign create +
initialize; capped policy, you are owner with pause control) — deposits and
pause then target your vault instead of the shared demo vault.

Also on the site: **no-wallet sample simulator** (3 public sample wallets,
would-book totals, simulated nothing sent), **checks chart** (one bar per
30-minute check, click for numbers), and a **rules-based decision
explanation** with safety checks (threshold, benefit>cost, caps, daily
budget, price source, country mode).

## Honest status

- ✅ FIFO decision engine with tests, run log, tax CSV
- ✅ Dashboard with lots, unrealised loss, runs, harvests, proof links
- ✅ Soroban vault contract source with unit tests (owner/agent/policy/receipts)
- ✅ Real Stellar testnet proof anchoring in the demo
- ✅ Soroswap swap adapter: quote → build → sign → send behind env config, **dry-run by default**, mocked unit tests (`docs/SOROSWAP.md`)
- ✅ 30-minute agent scheduler with missed-run detection, price-source fallback (demo → CoinGecko → Soroswap, fail-closed) and an idempotency guard so the same lots are never harvested twice
- ✅ Live Soroswap testnet round-trip verified (see proof table); unattended live swaps on Railway enabled by owner 2026-12-23 with hard caps (10 XLM/harvest, 4 live harvests/day, 5 XLM agent reserve, kill switch `LOSSBOOK_LIVE_SWAP`, fail-closed SKIP if key/secret missing); run log shows capped swap amount vs lot amount with sell/rebuy hash links
- ✅ Vault deployed to Stellar testnet ([`CBUURFXOXQDRN5TMCSCYN3RY53DDBGQXXB6MOGSQXSEWXQCKAFPJCFOF`](https://stellar.expert/explorer/testnet/contract/CBUURFXOXQDRN5TMCSCYN3RY53DDBGQXXB6MOGSQXSEWXQCKAFPJCFOF)): initialized with capped policy, 100 XLM deposited, agent harvest receipt #0 recorded and verified on-chain (`scripts/deploy-testnet.mjs`, `data/deployment-testnet.json`)
- ✅ Varial Wallet (formerly Freighter) connect (testnet): connect/disconnect states, wrong-network guard, wallet + live vault balances, purchase-lot loss preview, and deposit flow — server builds the unsigned Soroban deposit XDR, Varial signs, server submits and returns the tx hash. Phone-proven 2026-12-26 inside the Varial app browser: WalletConnect connect + 10 test XLM deposit SUCCESS (tx `96fd6a306bb7…`). Signing never leaves the wallet; shared demo vault, withdraw is owner-only, deposit small test amounts only
- ✅ Dashboard reads live vault state (`/api/vault`: balance, policy caps, harvest count from Soroban testnet)
- 🚧 Mainnet: not launched. Gated roadmap code exists default-off (`docs/MAINNET.md`); this submission is testnet, no real funds.

## Submission pack

- `docs/DORAHACKS.md` — submission draft with proof table + honest limitations
- `docs/DEMO_SCRIPT.md` — 60–90s demo video script
- `docs/SOROSWAP.md` — swap wiring, env config, trustline/slippage/API-key notes
- `docs/ARCHITECTURE.md`, `docs/DEMO.md` — design and judge walkthrough

## Inspiration

The product pattern — capped permission, autonomous periodic checks, public proof of every run — is inspired by Harvo (Solana), winner of the CoinGecko Long Tail AI Agents track. LossBook is fresh code built for Stellar/Soroban with global country modes (instant vs 31-day rebuy). No Harvo code was used.

## Licence

MIT


> **On a phone?** Tap Connect Wallet → WalletConnect and approve in Varial/Lobstr/xBull (Testnet). WalletConnect is enabled on the live site; Browser wallet, Albedo and view-only also work.
