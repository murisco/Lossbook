# Soroswap testnet swap wiring

Status: **LIVE-VERIFIED on Stellar testnet, 2026-12-23.** Round-trip:
10 XLM → 1.1290183 USDC (sell tx `09fbf71ed3ab356c9e1d9e6ade2d593d2a08e33fb9fad6bdd7833f1adb9ba672`, ledger 6402442, SUCCESS)
→ 9.9400916 XLM (rebuy tx `dc18972b7cb2152a6454d81c0fb6ed7dc07c87ea250b4020bd52e691cdacac5d`, ledger 6402445, SUCCESS).
Testnet USDC resolved at runtime: `CB3TLW74NBIOT3BUWOZ3TUM6RFDF6A4GVIRUQRQZABG5KPOUL4JJOV2F`;
router `CCJUD55AG6W5HAI5LRVNKAE5WDP5XGZBUDS5WNTIVDU7O264UZZE7BRD`.
No trustline was needed (SAC token). Proof: `data/live-swap-proof.json`,
reproduce with `node scripts/live-swap-proof.mjs` (API key via secure
connector bridge, never in env/git). The dashboard demo swap remains a
disclosed simulation until the API key + agent secret are approved for
Railway env for unattended live swaps.

Sources (official, checked 2026-12-23):
- https://docs.soroswap.finance/api/quickstart
- https://docs.soroswap.finance/api/stellar-gotchas
- https://hackathons.soroswap.finance/

## Flow implemented in `agent/src/soroswap.ts`

```
POST https://api.soroswap.finance/quote?network=testnet
  { assetIn, assetOut,            // C... contract addresses, never CODE:ISSUER
    amount: "10000000000",        // integer string, smallest unit (7 dp)
    tradeType: "EXACT_IN",
    protocols: ["soroswap"],      // testnet routes via Soroswap pools only
    slippageBps: 50 }             // default 0.5%; otherAmountThreshold = min out
POST /quote/build?network=testnet { quote: <unchanged quote>, from: "G..." }
  -> { xdr }                      // unsigned, already simulated; valid ~180s
sign envelope XDR as-is           // never re-simulate / prepareTransaction
POST /send?network=testnet        { xdr: <signed xdr> } -> { hash }
```

Harvest = two legs, sequential: asset → USDC, then USDC → asset spending the
actual proceeds. If leg 2 fails, the error says the position is sitting in
USDC; the loss is **not** booked in the run log unless execution succeeded
(dry-run/simulated modes are labelled as such in every run record).

## Config (env names only; values never in git — see `.env.example`)

| Env | Meaning |
|---|---|
| `SOROSWAP_API_KEY` | Bearer key from console.soroswap.finance (`sk_…`, shown once). Free plan ≈1 req/s. Server-side only. |
| `SOROSWAP_ASSET_IN` | Testnet XLM SAC. Default `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC`. |
| `SOROSWAP_ASSET_OUT` | Testnet USDC/test-token `C...` address. **No safe hardcoded default** — testnet resets change addresses. Resolve via `GET /api/tokens` (see `fetchTestnetDirectory`) / faucet.soroswap.finance, then pin here. |
| `SOROSWAP_SLIPPAGE_BPS` | Slippage tolerance, default 50. |
| `LOSSBOOK_AGENT_PUBLIC` / `LOSSBOOK_AGENT_SECRET` | Testnet agent `G...` account that signs. Secret in env/secret store only. |
| `LOSSBOOK_LIVE_SWAP` | `1` executes on testnet. Anything else = **dry-run (default)**: quote both legs, sign/send nothing. |

`SOROSWAP_NETWORK` is pinned: anything but `testnet` throws. Omitting
`?network=` on the API means mainnet, so the adapter always sends it.
Mainnet is disabled in this build.

## Gotchas handled / surfaced

- **API key:** missing/invalid → 401 (403 on `/send`). Adapter fails fast
  with a clear message before any network call if the key is unset.
- **Trustline:** receiving a classic asset needs a trustline on the agent
  account (locks 0.5 XLM reserve). `/quote/build` returns **428
  CREATE_TRUSTLINE** with a `changeTrust` XDR; the adapter surfaces this as a
  typed error (`SoroswapError.needsTrustline`) instead of hiding it. Setup:
  fund agent via Friendbot, mint test tokens at faucet.soroswap.finance,
  add the trustline once, then harvests run unattended.
- **Stale quote:** 409 on build → re-quote (`SoroswapError.staleQuote`).
  Build immediately after quoting; Soroban XDR expires in ~180s.
- **Units:** amounts are integer strings in stroops; conversion uses
  integer arithmetic, never floats (`toStroops`/`fromStroops`, tested).
- **Reserves:** don't swap the account's whole XLM balance — minimum
  reserve + trustlines lock part of it. Size harvests from spendable balance.
- **Testnet ≠ mainnet prices:** testnet quotes come only from Soroswap
  pools, carry no aggregator fee, and don't reflect production liquidity.

## To verify live (once egress + key approved)

1. Create Soroswap API key; put in env (never chat/git).
2. Resolve testnet token/router addresses (`fetchTestnetDirectory` or
   `GET /api/tokens`, `GET /api/testnet/router`); pin `SOROSWAP_ASSET_OUT`.
3. Fund agent account (Friendbot), add USDC trustline, mint test tokens.
4. `LOSSBOOK_LIVE_SWAP=1 npm run agent:once` with a seeded loss; record
   sell/rebuy tx hashes in README proof table and the run log.


## Direct-from-vault harvest swap (vault v3, proven 2026-12-26)

The vault itself calls the Soroswap router: `harvest_swap(agent, depositor,
amount, min_usdc_out, min_xlm_back, deadline, sell_only, loss, price, lot)`.
The router pulls `amount_in` from `to` (= the vault) into the pair, so the
vault first calls `authorize_as_current_contract` authorizing exactly
`token.transfer(vault, pair, amount)` for the pair resolved via
`router_pair_for`. Instant mode does sell + buyback in one atomic
transaction; slippage floors come from `router_get_amounts_out` quotes
minus 1%. Depositor credit drops only by the actual spread. Sell-only mode
parks proceeds as pending USDC in the vault; `harvest_buyback` spends it
back and credits the actual XLM returned.

Direct-from-vault proof (2026-12-26): vault `CDBDXILP…MPNVH5` sold 10 XLM → 1.1548714 USDC → 9.9400911 XLM back in ONE transaction [`bc484ddc…`](https://stellar.expert/explorer/testnet/tx/bc484ddcd8b13c7ce89d20a40d4ccedcd8268ab59ab3a911a20124397b200572); vault balance 100 → 99.9400911 XLM, depositor credit dropped only by the 0.0599089 XLM spread. No agent-account float.
