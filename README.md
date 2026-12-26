# LossBook — book the loss, keep the coin

**An AI agent on Stellar that books your crypto losses for tax while you keep the coin.**

🌐 **Live:** https://lossbook-production.up.railway.app · 📦 **Repo:** https://github.com/murisco/Lossbook · ⛓️ **Stellar testnet** · Built for **Stellar Hacks: Full Orbit** (Dec 2026)

You sign one capped permission. Every 30 minutes LossBook compares what you paid for each purchase lot (FIFO) with today's price. When a coin is down far enough that booking the loss beats the swap cost, the agent swaps it to USDC and straight back, records the realised loss and new cost basis, and publishes the proof. Not tax advice.

## Proof first

| Item | Value |
|---|---|
| Agent proof (live) | **157 checks, 4 harvests, $220 losses booked, 0 missed** as of 2026-12-26 12:04 WAT — verify at [`/api/state`](https://lossbook-production.up.railway.app/api/state); refresh at submission |
| Soroban vault v3 (testnet, current) | [`CDBDXILPWFFBL4KBQND6NONN7AYIAVDAGBMDOK5CVPCPHSDMSZMPNVH5`](https://stellar.expert/explorer/testnet/contract/CDBDXILPWFFBL4KBQND6NONN7AYIAVDAGBMDOK5CVPCPHSDMSZMPNVH5) — deployed 2026-12-26, WASM `1030c827…2dedf`; **per-depositor ledger + withdraw your own deposit anytime + **harvest swaps directly from the vault** via Soroswap router, atomically** |
| Direct vault swap | Direct-from-vault proof (2026-12-26): vault `CDBDXILP…MPNVH5` sold 10 XLM → 1.1548714 USDC → 9.9400911 XLM back in ONE transaction [`bc484ddc…`](https://stellar.expert/explorer/testnet/tx/bc484ddcd8b13c7ce89d20a40d4ccedcd8268ab59ab3a911a20124397b200572); vault balance 100 → 99.9400911 XLM, depositor credit dropped only by the 0.0599089 XLM spread. No agent-account float. |
| Vault v1 (historical) | [`CBUURFXOXQDRN5TMCSCYN3RY53DDBGQXXB6MOGSQXSEWXQCKAFPJCFOF`](https://stellar.expert/explorer/testnet/contract/CBUURFXOXQDRN5TMCSCYN3RY53DDBGQXXB6MOGSQXSEWXQCKAFPJCFOF) — 2026-12-23, owner-only withdraw flaw found in user testing, emptied in migration (see below) |
| Vault v2 deploy txs | upload [`b72d7c3d…`](https://stellar.expert/explorer/testnet/tx/b72d7c3d39017278fd57e6bd79689559e5b396a3ccc8bb018f4fc07ea4b74820) · create [`aa064e7d…`](https://stellar.expert/explorer/testnet/tx/aa064e7dc5ba61cce8aa29dcaed45063b1b010100f3d82c7af44d5cda4e235ed) · initialize [`c82a4a8d…`](https://stellar.expert/explorer/testnet/tx/c82a4a8d5854e29b66e9617b501998502938904888f235ab31f60d5d1d510e2c) · deposit 100 XLM [`5a302751…`](https://stellar.expert/explorer/testnet/tx/5a3027512abe3f9375771255a747e001c575bc989553e33c8445c1b5d1b133c5) |
| V1→v2 migration | Old vault emptied [`a29f119f…`](https://stellar.expert/explorer/testnet/tx/a29f119f981ebd0a7380446ec3dc53dab51cddd7f3d740836c3c178bad9d509d); user 10 test XLM returned to depositor wallet [`66087991…`](https://stellar.expert/explorer/testnet/tx/66087991052cc2122977448da87d3bae056a7da11b0b51cbbba284ccbc636e5a) |
| On-chain harvest receipt | `record_harvest` v2 [`d2cafbcb…`](https://stellar.expert/explorer/testnet/tx/d2cafbcb9ef00d674fee30885c610a6b92997b6244b865f2a13dc32e367af473) — receipt #0, harvest_count 1 (v1 receipt [`19e68863…`](https://stellar.expert/explorer/testnet/tx/19e68863e1a058edfeb69ff4966aba1beee03c7a6ecd28b07c78693bd05fcdae) historical) |
| Live Soroswap round-trip | 10 XLM → 1.1290183 USDC ([sell](https://stellar.expert/explorer/testnet/tx/09fbf71ed3ab356c9e1d9e6ade2d593d2a08e33fb9fad6bdd7833f1adb9ba672)) → 9.9400916 XLM ([rebuy](https://stellar.expert/explorer/testnet/tx/dc18972b7cb2152a6454d81c0fb6ed7dc07c87ea250b4020bd52e691cdacac5d)), both SUCCESS |
| First unattended harvest | 2026-12-23 14:45 UTC, agent alone: capped 10 XLM slice sold ([tx](https://stellar.expert/explorer/testnet/tx/5429bb96a8eed7dce73082adf590e46db5d06961e2b7fe44b2790eb38bfca7f3)), 9.9400907 XLM rebought ([tx](https://stellar.expert/explorer/testnet/tx/51b2821c54b5589bf3e10bb3c7b76a7df23410c5877d0a2752343ec933c95ade)); $40 loss booked, position kept |
| Phone-proven wallet flow | 2026-12-26 inside Varial app browser: Connect Wallet → WalletConnect → deposit **10 test XLM SUCCESS** (tx `96fd6a306bb7…`) |
| Tax CSV | Downloadable live: [`/api/tax.csv`](https://lossbook-production.up.railway.app/api/tax.csv) |
| Tests | Agent/dashboard **60/60** (`npm test`) · Contract **7/7** (`cargo test`) |

## Try it in 2 minutes (no real money)

1. Open https://lossbook-production.up.railway.app — try the **no-wallet simulator** first.
2. Install **Varial Wallet** (formerly Freighter), switch to **Testnet**.
3. Tap **Connect Wallet → WalletConnect → Open wallet app**, approve. Green TESTNET badge appears.
4. Tap **Fund with test XLM (Friendbot)** for free test funds.
5. Add a purchase lot (e.g. 100 XLM at $0.42) — see HARVEST/SKIP preview.
6. Deposit **1–10 test XLM**, sign in your wallet, get a tx hash. Check run log + CSV.

Shared demo vault credits every deposit to your address — **withdraw your own deposit yourself anytime** (even while paused); nobody can take your credit. **Create my vault** deploys your own vault where you also own pause.

## The problem

Crypto holders sitting on unrealised losses pay more tax than they need to. Booking a loss means selling — but they don't want to exit the coin, watch prices all day, or keep tax records by hand. Existing tools are manual, exchange-bound, or ignore country rules (wash-sale / 31-day matching).

## How it works

1. **Deposit + one capped permission.** Funds sit in a Soroban vault; policy caps asset, max per harvest, minimum loss threshold, expiry, owner pause; each depositor withdraws only their own credited balance anytime.
2. **FIFO lots + country modes.** Nigeria / US / Other: instant sell + buyback. UK / Canada / Australia: 31-day delayed buyback. Nigeria losses modelled ring-fenced to digital-asset gains.
3. **Agent checks every 30 minutes**, price source shown for every number.
4. **Harvest only when worth it** — estimated benefit must beat fees + slippage and clear threshold.
5. **Swap out, buy back** per country mode; position kept, new cost basis recorded.
6. **Public proof** — every run logged with reason, price source, tx hash; tax-ready CSV exports booked losses.

## Features

- **Soroban vault guard** — on-chain cap/pause/expiry/agent-only harvest receipts; agent can never exceed signed policy
- **FIFO decision engine** — benefit-vs-cost gate, idempotency guard (never harvest same lots twice), missed-run detection
- **30-minute autonomous agent** — unattended live testnet harvests via Soroswap, hard caps (10 XLM/swap, 4/day, kill switch, fail-closed)
- **Global country modes** — instant vs 31-day rebuy, per-country CSV notes
- **Any-wallet connect** — WalletConnect apps (Varial/Lobstr/xBull), browser extension, Albedo, labelled view-only fallback; phone + desktop
- **Per-depositor ledger + withdraw own** — deposit credited to your address; withdraw yourself anytime, owner cannot touch your credit
- **Create my vault + agent monitoring** — per-user vault from same WASM, you own pause; deposit + add purchase lot registers vault/owner/lot/country with the server (persisted), agent checks every 30 minutes and **Check my vault now** tests instantly. Shared-vault deposits register the same way. On a ≥10% loss where benefit beats cost and policy is not paused, capped live testnet swap (≤10 XLM) **directly from your vault** via the Soroswap router in one atomic transaction, receipt written by the vault itself, lot basis updated, run-log/CSV proof
- **No-wallet simulator, checks chart, decision explanation** with safety checks
- **Holdings auto-read** from Horizon, Friendbot funding, live vault state
- **Tax-ready CSV download** + public run log with explorer links

## Architecture

```
Wallet (Varial/Lobstr/xBull/Albedo)
   │ sign deposit / pause / create-vault
   ▼
Dashboard (Railway) ── /api/state /api/vault /api/tax.csv ──► Judge / user
   │
Agent (30-min scheduler) ── FIFO lots ── price (CoinGecko/Soroswap/demo, labelled)
   │ harvest decision (benefit > cost, threshold, caps)
   ├──► Soroswap: asset → USDC → asset (capped slice, testnet)
   └──► Soroban vault: policy enforcement + harvest receipt on-chain
Run log + tax CSV persisted (Railway volume)
```

## Safety model

- Signing never leaves your wallet; LossBook never sees keys
- Vault contract enforces cap, threshold, expiry, pause — even if agent key leaks, policy bounds damage
- Kill switch, daily cap, agent reserve, fail-closed skips
- Every number labelled: real / testnet / demo price / simulated

## Honest limitations

- **Testnet submission, no real funds.** Mainnet not launched (gated roadmap below)
- **Disclosed demo price** ($0.26) drives seeded lots; live swaps are real testnet transactions
- **Shared demo vault** is testnet demo book; deposits are self-withdrawable, per-user vault is the product path
- Swap executes **directly from the user's vault** (v3 `harvest_swap`, atomic sell+buyback, slippage floors from on-chain router quotes); older v2 vaults fall back to the disclosed capped agent-account slice + receipt
- Lots user-entered; exchange/CoinGecko cost import is roadmap
- Records and estimates only — **not tax advice**; usability depends on jurisdiction

## Run locally

```bash
npm install
npm run demo:dry   # offline demo harvest
npm start          # dashboard at http://localhost:4173
npm run agent      # 30-minute scheduler
npm test           # 60 tests
```

Env vars (names only, see `.env.example`): `STELLAR_NETWORK`, `STELLAR_HORIZON_URL`, `STELLAR_RPC_URL`, `LOSSBOOK_VAULT_CONTRACT_ID`, `LOSSBOOK_AGENT_PUBLIC`, `LOSSBOOK_AGENT_SECRET`, `SOROSWAP_API_KEY`, `SOROSWAP_ASSET_IN/OUT`, `LOSSBOOK_LIVE_SWAP`, `LOSSBOOK_MAX_SWAP_XLM`, `LOSSBOOK_MAX_LIVE_HARVESTS_PER_DAY`, `LOSSBOOK_COUNTRY`, `REOWN_PROJECT_ID`, `LOSSBOOK_DATA_DIR`, `PORT`. Never commit values.

Docs: [`docs/DORAHACKS.md`](docs/DORAHACKS.md) · [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) · [`docs/SOROSWAP.md`](docs/SOROSWAP.md) · [`docs/WALLETCONNECT.md`](docs/WALLETCONNECT.md) · [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md) · [`docs/MAINNET.md`](docs/MAINNET.md)

## Roadmap — next upgrades

**Next (post-hackathon beta)**
- **Mainnet gated launch** — plan ready in `docs/MAINNET.md`: ~66 XLM budget (~$7.60), caps clamped 10 XLM/swap + 1/day, real CoinGecko price, no demo lots near real funds
- **Real cost-basis import** — CoinGecko/exchange history auto-read, on-chain attestation

**Then**
- **Custom smart account** — no-deposit feel: capped permission inside your own account contract, Harvo-style UX with Soroban guard Harvo lacks
- **Atomic round-trip** — sell + buyback in one transaction where routing allows
- **More assets + countries** — tokenized/RWA assets on Stellar, more tax modes with local review
- **Notifications** — harvest alerts, weekly tax summary, revoke reminders

**Later**
- Independent **security audit**, bug bounty, mainnet caps raised gradually
- **Fee model** — small % of booked loss value, only when harvest succeeds; free simulator forever
- Accountant export integrations, multi-wallet household view

## Inspiration

Product pattern — capped permission, autonomous checks, public proof — inspired by Harvo (Solana), CoinGecko Long Tail AI Agents winner. LossBook is fresh Stellar/Soroban code with an on-chain vault guard and global country modes. No Harvo code used.

## Licence

MIT
