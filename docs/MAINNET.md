# LossBook mainnet launch plan (prepared 2026-12-26, NOT launched)

No mainnet deploy, signing, or spend has happened. This is the gated plan.

## Verified read-only facts (2026-12-26)
- CoinGecko XLM: **$0.115** (24h −5.1%).
- Soroswap mainnet quote (existing API key, read-only): **10 XLM → 1.148259 USDC**
  via SDEX, price impact 0.00%. Protocols: soroswap, aqua, sushi, comet, curve, sdex.
- Mainnet SACs: XLM `CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA`,
  USDC `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75`
  (issuer `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN`).
- Soroban mainnet RPC healthy. **WASM upload simulation: resource fee
  356,066,702 stroops ≈ 35.61 XLM** (23 KB code rent) — the big cost.
- Base fee 100 stroops; Soroban invoke fees are small (<0.1 XLM each expected).

## Code gate (done, tests 46/46, default OFF)
`agent/src/network.ts`: mainnet requires `LOSSBOOK_NETWORK=mainnet` +
`LOSSBOOK_MAINNET=1` + separate `LOSSBOOK_DATA_DIR` containing "mainnet" +
no demo price. Caps clamp to **10 XLM/swap, 1 harvest/day** whatever env says.
Mainnet seed book is **empty** (no demo lots), policy max 10 XLM, threshold 2%.
Soroswap/price/live-swap paths are network-aware; kill switch unchanged
(`LOSSBOOK_LIVE_SWAP=1`).

## Honest-loss rule (non-negotiable)
Never fabricate a cost basis. Two honest routes:
1. **Opeyemi's existing XLM** bought above today's price: lot cost = his actual
   purchase price/date (receipt/exchange record). Transfer 10 XLM to the agent
   account + deposit 10 XLM into his own mainnet vault. Agent harvests only
   because the real lot is really down.
2. **Buy now** at ~$0.115: harvest only if price later drops ≥2% (threshold).
   XLM moved −5% in 24h, so plausible before deadline, not guaranteed.
   Loss on 10 XLM at −2% ≈ $0.02 — tiny but real, with real mainnet hashes.

## Budget (XLM ≈ $0.115)
| Item | XLM | Recoverable? |
|---|---:|---|
| WASM upload rent | ~35.6 | No (rent) |
| Create + initialize own vault, fees/rent buffer | ~5 | Partly |
| Vault deposit (Opeyemi's own vault) | 10 | Yes, withdraw |
| Agent account: swap float | 10 | Yes, minus ~0.02–0.1 spread/fees |
| Agent USDC trustline reserve | 0.5 | Yes, on trustline removal |
| Agent reserve + fees buffer | ~5 | Yes |
| **Total to fund** | **~66 XLM (~$7.60)** | Sunk ≈ 41 XLM (~$4.70) |

Fund: deployer/owner account ~51 XLM, agent account ~15.5 XLM. Accounts are
created fresh for mainnet (never reuse testnet keys); secrets go only into
Railway variables / secure storage, never chat or git.

## Remaining work before launch (in order)
1. Opeyemi approves budget + route 1 or 2 above; funds the two addresses
   (addresses generated and shown first, he sends from his wallet/exchange).
2. Parameterize dashboard/wallet for mainnet behind the same gate:
   `stellar:pubnet` WalletConnect, PUBLIC passphrase, mainnet Horizon/RPC,
   explorer links, no Friendbot, deposit cap 10 XLM, clear REAL MONEY warnings.
   Create-my-vault then works on mainnet once WASM is uploaded.
3. Agent account USDC trustline (one signed changeTrust, 0.5 XLM reserve).
4. Deploy: upload WASM → Opeyemi creates+initializes his vault in Varial
   (mainnet) → deposit 10 → record real lot → enable agent with caps.
5. Watch first runs; kill switch = `LOSSBOOK_LIVE_SWAP=0` + vault pause.
6. Update site/README/submission: mainnet proof hashes + testnet history,
   honest limits (testnet swap directly from vault proven 2026-12-26; mainnet not launched; not tax advice).

## Risks
- Real money, small but real: spread/fees, price moves between legs, agent
  key on Railway (cap + pause + tiny float bound the loss).
- Rent/TTL: contract code/instance expire if not extended (~months scale).
- Tax: a booked loss only helps if his jurisdiction/gains allow; records only.
- Timeline: code prep ~half day, deploy+fund same day once approved.
  Deadline 29 Dec 21:00 WAT is feasible; demo video + submission still needed.
