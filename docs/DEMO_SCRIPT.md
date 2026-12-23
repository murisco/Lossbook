# Demo video script (60–90 seconds)

Format: screen recording, dashboard + terminal. Plain English, no hype
claims, show numbers and proof. Record after live proof placeholders are
filled; bracketed lines swap in real values.

---

**[0:00–0:10 — Hook, dashboard hero]**
> "This is LossBook. An agent on Stellar that books your crypto losses for
> tax — while you keep the coin."

Show: "Book the loss. Keep the coin." + proof cards (runs / harvests /
losses booked / missed runs).

**[0:10–0:25 — The problem + capped permission]**
> "Holders sit on losses that could offset taxable gains, but booking them
> means FIFO maths and swapping out and back by hand. With LossBook you
> sign one capped permission: max amount per harvest, loss threshold,
> expiry, and a kill switch. The Soroban vault enforces it on-chain."

Show: seeded FIFO lots table (1,000 XLM @ $0.42, 500 @ $0.38), policy.

**[0:25–0:45 — Agent run]**
> "Every 30 minutes the agent checks your lots against the price — every
> number shows its source. Watch one check now."

Click **Run demo agent check**. Narrate the decision:
> "First lot is down 29 percent at the disclosed demo price. Estimated
> benefit beats swap cost, so it harvests: swaps to USDC and straight
> back. $120 loss booked, position kept, new cost basis $0.30."

Show: decision banner, updated lots (rebuy lot), proof cards increment.

**[0:45–1:05 — Proof]**
> "Every run — harvest or skip — goes in the public proof log with its
> reason, and the run hash is anchored on Stellar testnet. Here's the
> transaction. And here's the tax-ready CSV: FIFO method, price source,
> proof hash on every row."

Show: run log row → stellar.expert testnet tx [PLACEHOLDER: real hash] →
`data/tax-export.csv`. If live Soroswap legs are done, show sell/rebuy txs
here instead of the simulated-swap note.

**[1:05–1:20 — Honesty + close]**
> "Testnet only, no real money, and this is not tax advice — LossBook
> records the loss; your tax position is yours to confirm. It's built for
> Global country modes: instant buyback (NG/US/Other) vs 31-day delayed buyback (UK/CA/AU), FIFO lots
> gains. Try it yourself: `npm run demo`. Book the loss. Keep the coin."

Show: README proof table + repo URL [PLACEHOLDER].

---

## Recording checklist

- [ ] Fresh demo state (`npm run demo`) so numbers match the script
- [ ] Proof-anchor tx link opens on stellar.expert (testnet)
- [ ] No secrets, API keys or `.env` values on screen
- [ ] Say "simulated swap / disclosed demo price" out loud if live Soroswap
      legs are not yet verified — do not imply a live swap happened
- [ ] Captions on; keep under 90 seconds
