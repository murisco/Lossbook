# LossBook judge demo (2 minutes)

No real money. No keys to provide. Stellar testnet only.

```bash
npm install
npm run demo
npm start
# open http://localhost:4173
```

## What happens

1. The book is seeded with two FIFO XLM lots: 1,000 @ $0.42 and 500 @ $0.38.
2. The demo price is a disclosed $0.30 (first lot down ~29%).
3. The agent checks the capped policy (max 1,000/harvest, threshold 10%),
   decides **HARVEST**, books a $120.00 realised loss, and keeps the position
   via a rebuy lot at the new $0.30 cost basis.
4. The run record's hash is anchored in a real Stellar testnet transaction;
   the demo prints the explorer link.
5. `data/run-log.json` holds the public proof log; `data/tax-export.csv`
   holds the tax-ready row (FIFO, price source, proof tx).

## What is mocked / disclosed

- Demo price ($0.30) and seeded lots are disclosed demo data.
- Swap execution is simulated in this pass; Soroswap quote/swap wiring is next.
- Proof anchoring is real testnet. Vault contract is source + unit tests in
  this pass; testnet deployment is next.
- Tax figures are estimates for decision-making, not tax advice.
