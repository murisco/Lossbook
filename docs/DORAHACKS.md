# DoraHacks submission draft — Stellar Hacks: Full Orbit

> Draft only. Do not submit until Opeyemi approves the exact submission.
> Proof numbers refreshed from live `/api/state` on 2026-12-23 evening;
> refresh again at submission time.
> Deadline: 29 December 2026, 21:00 WAT.

## Title

LossBook — book the loss, keep the coin

## One-liner

An AI agent on Stellar that books your crypto losses for tax while you keep
the coin: one capped permission, FIFO lot checks every 30 minutes, a swap to
USDC and straight back when a loss is worth booking, and public proof of
every run.

## Description

Most holders sit on unrealised losses that could offset their taxable gains,
but booking them means watching prices, doing FIFO lot maths, and swapping
out and back by hand — so nobody does it. LossBook does that one job
autonomously on Stellar.

**How it works**

1. You deposit into a Soroban vault and sign one capped permission: allowed
   asset, max amount per harvest, minimum loss threshold, expiry, and an
   owner kill switch (pause/withdraw anytime). The agent can never exceed
   the cap — the vault enforces it on-chain.
2. Every 30 minutes the agent compares your FIFO purchase lots with the
   current price (every number shows its source: CoinGecko, Soroswap, or a
   disclosed demo price).
3. When a lot is down beyond your threshold and the estimated tax benefit
   beats estimated fees + slippage, the agent swaps the asset to USDC and
   straight back via Soroswap. You keep the coin; the loss is realised and a
   new cost basis is recorded.
4. Every run — harvest or skip — is published in a proof log with price
   source, decision reason and Stellar transaction hash. Booked losses
   export to a tax-ready CSV.

**Why Stellar / why now**

- Soroban policy vault = a capped, revocable agent permission enforced
  on-chain, not a blank-cheque API key.
- Fast, cheap Stellar swaps make small, frequent harvests economical.
- Global country modes: Nigeria / United States / Other use instant
  sell + buyback; United Kingdom / Canada / Australia use 31-day delayed
  buyback with a scheduled rebuy record. Nigeria mode models FIFO with
  losses ring-fenced against digital-asset gains. The CSV carries method,
  country, rebuy mode, price source and proof tx per row. Not tax advice.

**Try it (no real money, no keys)**

```bash
npm install
npm run demo   # seeds a $120 loss on 1,000 XLM, agent harvests, proof anchored on testnet
npm start      # dashboard + public proof page
npm test       # 60 agent tests
npm run agent  # 30-minute scheduler loop with missed-run detection
```

## Judge test procedure — try it in 2 minutes (wallet connect)

Live site: https://lossbook-production.up.railway.app — testnet only, no real money.

1. **Install Varial Wallet (formerly Freighter), switch to Testnet.** Freighter is now **Varial Wallet** — same wallet, new name. On a computer, install the [Varial Wallet extension](https://www.freighter.app/), create a wallet, then Varial → Settings → Network → **Testnet**. LossBook refuses mainnet. **On a phone:** install the Varial Wallet app, create a wallet, switch it to **Testnet**, then tap Connect Wallet → WalletConnect → Open wallet app and approve. View-only address paste is only a fallback.
2. **Connect.** On the live site tap **Connect Wallet** and pick your preference — WalletConnect (wallet app), Browser wallet, Albedo, or view-only fallback — then approve in your wallet. You should see your address with a green **TESTNET** badge next to the live vault balance. Signing never leaves your wallet.
3. **Fund free test XLM.** Tap **"Fund with test XLM (Friendbot)"** in the wallet panel. Friendbot sends free testnet XLM to your address and your balance refreshes (already-funded accounts are detected and not re-funded).
4. **Add a purchase lot.** Enter e.g. **100 XLM bought at $0.42** in "Add a purchase lot". LossBook previews your unrealised loss at the disclosed demo price and whether the agent would HARVEST or SKIP.
5. **Deposit a small amount.** Deposit e.g. **1–10 test XLM**, sign in your wallet, and you get a transaction hash with a Stellar Expert link; the vault balance updates live.
6. **Check the proof.** The agent run log shows `live-testnet` sell + rebuy hashes, the on-chain section links the vault contract, and booked losses export to the tax-ready CSV (`data/tax-export.csv`).

Honest notes: shared demo vault v2 on Stellar testnet — every deposit is credited to the depositor on-chain and withdrawable by that depositor themselves anytime (even while paused); owner cannot take another depositor's credit. Testnet only, never real funds. The book uses a disclosed demo XLM price; live Soroswap testnet swaps are capped at 10 XLM per harvest. Estimates only — not tax advice.

## Proof

| Item | Value |
|---|---|
| Live demo URL | https://lossbook-production.up.railway.app — live, agent running every 30 min |
| GitHub repo | https://github.com/murisco/Lossbook |
| Soroban vault contract (testnet) | [`CDBDXILPWFFBL4KBQND6NONN7AYIAVDAGBMDOK5CVPCPHSDMSZMPNVH5`](https://stellar.expert/explorer/testnet/contract/CDBDXILPWFFBL4KBQND6NONN7AYIAVDAGBMDOK5CVPCPHSDMSZMPNVH5) — v3 deployed 2026-12-26, WASM hash `1030c827…2dedf`, per-depositor ledger + withdraw_own + harvest_swap direct-from-vault; v2 `CAZEX3YV…M7ESI` superseded same day; v1 `CBUURFXO…JCFOF` historical, emptied in migration, user 10 test XLM returned tx `66087991…` |
| Direct vault swap | Direct-from-vault proof (2026-12-26): vault `CDBDXILP…MPNVH5` sold 10 XLM → 1.1548714 USDC → 9.9400911 XLM back in ONE transaction [`bc484ddc…`](https://stellar.expert/explorer/testnet/tx/bc484ddcd8b13c7ce89d20a40d4ccedcd8268ab59ab3a911a20124397b200572); vault balance 100 → 99.9400911 XLM, depositor credit dropped only by the 0.0599089 XLM spread. No agent-account float. |
| Vault deploy txs (testnet) | upload [`dd417a7d…7d6ee`](https://stellar.expert/explorer/testnet/tx/dd417a7de4443953aa42096388ea160716d83c8a1ce3b23e2917202a7d77d6ee) · create [`dbb5f243…16287`](https://stellar.expert/explorer/testnet/tx/dbb5f243ead2069738d0314e50fe964da42b5b6ae054fe01cdb31e6685816287) · initialize [`3ec1e941…8b210`](https://stellar.expert/explorer/testnet/tx/3ec1e94155cd9290251ca7da701e3861adda2fbebce2d51e43280c2cc068b210) · deposit 100 XLM [`20a95403…079a0`](https://stellar.expert/explorer/testnet/tx/20a9540380f069d3a3deb549eccaf30d793b28fda7a7c0b26502f240499079a0) |
| On-chain harvest receipt | record_harvest [`19e68863…fcdae`](https://stellar.expert/explorer/testnet/tx/19e68863e1a058edfeb69ff4966aba1beee03c7a6ecd28b07c78693bd05fcdae) — receipt #0, verified by simulation: balance 100 XLM, harvest_count 1, total_loss_booked 120000000 (`data/deployment-testnet.json`) |
| Demo harvest (simulated swap, disclosed) | $120.00 loss booked on 1,000 XLM, position kept (`data/run-log.json`, `data/tax-export.csv`) |
| Proof-anchor tx (testnet) | Generated by `npm run demo` (throwaway testnet account, run-log hash in tx memo); live proof is the run log + swap hashes below |
| Soroswap testnet sell / rebuy tx | ✅ Live 2026-12-23: 10 XLM → 1.1290183 USDC [sell](https://stellar.expert/explorer/testnet/tx/09fbf71ed3ab356c9e1d9e6ade2d593d2a08e33fb9fad6bdd7833f1adb9ba672) → 9.9400916 XLM [rebuy](https://stellar.expert/explorer/testnet/tx/dc18972b7cb2152a6454d81c0fb6ed7dc07c87ea250b4020bd52e691cdacac5d), both SUCCESS |
| Agent runs / missed runs | 156 checks, 4 harvests, $220 losses booked, 0 missed as of 2026-12-26 11:38 WAT (live `/api/state`); refresh at submission |
| Tests | Agent 60/60 (`npm test`); contract 7/7 (`cargo test`, soroban-sdk 25) |
| Testnet owner account | `GDOQR27Q3H7AQ46PWCBPMIFA7ULWFPXWC55KBQV3RX6OT2NZMO2RNZJP` |
| Testnet agent account | `GDH2636GEZKFSOU6MRDLTVE6DY3DE5NOMCGQT4X7OREZ5AS3YESQMRJF` |

**Wallet connect (any preference):** one Connect button → picker with
WalletConnect (Varial/Lobstr/xBull and other Stellar wallet apps — **enabled on the live site**; `docs/WALLETCONNECT.md`), Browser wallet, Albedo, and labelled view-only fallback.
Unified signing for deposit/pause/create-vault. Phone-proven 2026-12-26: connected inside the Varial app browser (WalletConnect `wc-redirect` deep link) and deposited 10 test XLM, SUCCESS (tx `96fd6a306bb7…`); success toast now pops up in view and the approve toast dismisses on settle. Also: auto-read holdings, per-user vault with agent monitoring (register deposit+lot, 30-min checks, Check my vault now, capped swap + vault receipt)
creation from the same WASM, no-wallet sample simulator, checks chart, and
rules-based decision explanations with safety checks.

## Honest limitations

- **Testnet submission.** Mainnet is not launched; gated roadmap code is default-off (`docs/MAINNET.md`) and the live site/agent run testnet only. No real funds have moved.
- **Swap execution:** Soroswap quote → build → sign → send is live on
  testnet (see Proof: manual round-trip plus unattended Railway harvests
  on 2026-12-23), hard-capped at 10 XLM per harvest and 4 live harvests
  per day, with a kill switch and fail-closed SKIP if config is missing.
  The dashboard book still uses a disclosed demo price, so booked-loss
  amounts are demo-priced while the swap transactions are real testnet.
- **Vault:** deployed on Stellar testnet (see Proof) with capped policy,
  100 XLM deposit and agent harvest receipt #0 verified on-chain. The vault
  enforces policy and records receipts;
  the swap itself is executed by the agent via Soroswap (cross-contract
  router call from inside the vault is the next hardening step).
- **Demo data:** seeded lots and the disclosed demo price ($0.30 initially,
  later $0.26 to simulate a further drop) are disclosed.
- **Tax:** LossBook records and estimates; it is not tax advice. Whether a
  booked loss is usable depends on jurisdiction, wash-sale/cooldown rules
  and the user's gains. Country modes are simplified models (instant vs
  31-day rebuy), not rulings.
- **Price/cost-basis trust:** lots are user-entered in this build; exchange
  import and on-chain cost-basis attestation are roadmap items.

## Inspiration / originality

The product pattern — capped permission, autonomous periodic checks, public
proof of every run — is inspired by Harvo (Solana), winner of the CoinGecko
Long Tail AI Agents track. LossBook is fresh code built during this
hackathon for Stellar/Soroban with global country modes. No Harvo
code was used.

## Roadmap

Mainnet gated launch (~66 XLM budget, 10 XLM/swap + 1/day caps, real price, docs/MAINNET.md) → CoinGecko/exchange cost import → custom smart account (no-deposit feel) → atomic round-trip → more assets/countries → notifications → audit → fee model (% of booked loss, success only).

- First **unattended** live Railway harvest 2026-12-23 14:45 UTC: agent harvested at disclosed demo price $0.26, capped slice 10 XLM sold ([sell tx](https://stellar.expert/explorer/testnet/tx/5429bb96a8eed7dce73082adf590e46db5d06961e2b7fe44b2790eb38bfca7f3)) and 9.9400907 XLM rebought ([rebuy tx](https://stellar.expert/explorer/testnet/tx/51b2821c54b5589bf3e10bb3c7b76a7df23410c5877d0a2752343ec933c95ade)), both SUCCESS; $40 loss booked on the 1,000 XLM lot, position kept.


> **On a phone?** Tap Connect Wallet → WalletConnect and approve in Varial/Lobstr/xBull (Testnet). WalletConnect is enabled on the live site; Browser wallet, Albedo and view-only also work.
