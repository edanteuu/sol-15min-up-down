# SOL 15-Minute Up/Down

A prediction market on Solana **devnet**, priced by the pm-AMM (Paradigm).
A new market opens every 15 minutes: **"Will SOL be above $X at HH:MM UTC?"**
— $X is the SOL price at market open. Trade YES / NO with test mUSDC.
At expiry the keeper resolves from the SOL price and winners claim
1 mUSDC per winning token.

Built for the **Solana Perps & Prediction Markets** hackathon
(hackathons.solana.com). Solo, no capital — devnet only, test money,
no real value.

## How it works

- **Keeper** (`keeper/keeper.cjs`, Node, CommonJS): creates a pm-AMM binary
  market every 15 minutes (`durationSecs: 900`, `initialPriceBps: 5000`,
  seed 15 mUSDC), then resolves it after expiry from the SOL price
  (Pyth Hermes first, Jupiter, then CoinGecko — the source actually used
  is written to the settlement log). Resolution is manual by design in
  the pm-AMM: the market creator is the resolution authority. The keeper
  uses a fixed rule (price > strike → YES) and publishes price +
  publish-time + signature, so anyone can re-check. Automated, not trustless.
- **App** (`app/`, Vite + React 18): live market with countdown and YES/NO
  prices, one-tap burner wallet (auto-funded 1,000 mUSDC + 0.2 SOL on
  devnet), past/resolved markets with Solscan links, and a public Numbers
  page (markets created/resolved, seed, on-chain tokens distributed).
- **pm-AMM**: program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`
  (same on devnet + mainnet), devnet mUSDC mint
  `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ`, 2% swap fee split
  50% market creator / 50% protocol. SDK `@pm-amm/sdk@0.2.0`.

## Run locally

```bash
cd ~/workspace/hackathons/solana-perps
npm install

# 1. Devnet end-to-end test (300s market): create -> trade -> resolve -> claim
npm run test:devnet

# 2. Keeper: one 15-min market, then resolve it
node keeper/keeper.cjs once
# ... after expiry:
node keeper/keeper.cjs resolve <marketPda>
# Or loop forever, aligned to quarter hours:
node keeper/keeper.cjs cycle

# 3. Frontend
cd app
../node_modules/.bin/vite dev        # http://localhost:5173
../node_modules/.bin/vite build      # production build -> app/dist
../node_modules/.bin/vite preview --port 4173
```

The keeper writes market state to `data/markets.json` (and a copy to
`app/public/markets.json`, served by the app) and settlements to
`data/settlements.jsonl`. The keeper wallet is `keeper/devnet-wallet.json`
(devnet only — never fund it with real SOL, never paste a mainnet key).

## Gotchas baked in (from the pm-AMM kit)

- Node + ESM: `@anchor-lang/core` is CJS, so the keeper is `.cjs` with `require()`.
- `send.*` takes USDC in **human** units, except `send.swap` / `send.redeemPair`
  which take **raw** 6dp units. `ix.*` always raw.
- Quotes: the app sets `minOutput` at 50% of the naive expected output so
  swaps survive pm-AMM accrual slippage (`SlippageExceeded 6007`).
- Public devnet RPC is rate-limited (429): the app polls every ≥15s.
- Markets last ≥300s; a full create → trade → resolve → claim cycle is ~5 min.
- The keeper refuses to resolve on Pyth data older than 300s (holds the market).

## Submission (planned)

Public GitHub repo (create only after the 120-min pacing gap — earliest
~20:35 WIB 30 Nov) + deployed live demo (devnet) + ≤3-min pitch video.
See `BRIEF.md` for the exact next steps, the traction plan, and the
known limitations.
