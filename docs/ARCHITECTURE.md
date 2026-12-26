# LossBook architecture

## Components

1. **Soroban vault** (`contracts/lossbook-vault`)
   - Depositors fund the asset token (SAC); each deposit is credited to its sender in a per-depositor ledger (`depositor_balance` / `withdraw_own`, works while paused, cannot exceed own credit).
   - Policy = one capped permission: agent address, max amount per harvest,
     minimum loss threshold (bps), expiry. Owner can pause and withdraw only own credit plus unallocated funds — never another depositor's credit.
   - `harvest_swap` (v3) is agent-only, enforces pause/expiry/cap/depositor-credit on-chain, and swaps directly from the vault through the Soroswap router atomically (sell+buyback, slippage floors, exact-transfer authorization); `record_harvest` remains for older vaults,
     stores a receipt, and emits an event. Swap execution is performed by the
     agent through a venue adapter (Soroswap); the vault is the enforcement and
     receipt layer. Wiring the swap as a cross-contract router call from inside
     the vault is the next hardening step.
2. **Agent worker** (`agent/src`)
   - `fifo.ts` — pure FIFO decision engine (tested). Books only when loss clears
     threshold and estimated benefit beats estimated fees + slippage.
   - `price.ts` — price-source abstraction with fallback (disclosed demo
     price → CoinGecko → Soroswap `GET /price`), fail-closed: no valid
     price, no harvest. Every quote carries its source.
   - `soroswap.ts` — Soroswap Aggregator API adapter: quote → build → sign
     → send on testnet, dry-run by default, live only with
     `LOSSBOOK_LIVE_SWAP=1` + API key + agent secret in env. Mainnet is
     refused in code. See `docs/SOROSWAP.md`.
   - `scheduler.ts` — `npm run agent`: 30-minute loop, run-log append,
     missed-run detection, overlap guard. `run-once.ts` adds an
     idempotency key per harvested lot set so retries/restarts can never
     double-harvest, and never books a loss whose swap failed.
   - `stellar.ts` — anchors each run's SHA-256 hash in a Stellar testnet
     transaction memo from a throwaway Friendbot account (demo proof).
   - `store.ts` — run log JSON + tax-ready CSV export.
   - `npm run agent` runs the 30-minute loop locally; Railway cron is the
     production home (pending owner approval). `npm run agent:once` runs a
     single check.
3. **Dashboard** (`dashboard/`) — static page + tiny Node server. Shows lots,
   unrealised PnL, booked losses, every agent run with reason and proof link,
   and a demo-run button.

## Global country modes

- FIFO is the default cost-matching method.
- Digital-asset losses are ring-fenced: they offset digital-asset gains only.
- Swaps count as disposals, which is exactly what a harvest books.
- CSV carries method, price source and proof tx per row.
- LossBook records and estimates; it does not give tax advice. Users confirm
  their position with a tax professional.

## Security boundaries

- Testnet only in this build; no mainnet spend.
- Agent key can only call the capped harvest function; owner pause, depositor self-withdraw
  always available. Agent secret lives in env/secret store, never in git.
- Demo keys are generated in memory, Friendbot-funded, never printed/committed.
- Price failures fail closed: no valid price, no action.
