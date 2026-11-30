# SOL 15-Minute Up/Down — submission draft (Solana Perps & Prediction Markets)

> DRAFT — 30 Nov 2026 20:07 WIB. Do NOT submit as-is: repo URL, live demo URL, and
> devnet test signatures are still TBD (test blocked on ~0.007 SOL shortfall;
> repo slot opens ~20:35 WIB). Fill those in only from verified results.

## Product (one line)
A new SOL price market every 15 minutes — "Will SOL be above $X at HH:MM UTC?" —
built on the PREDICT pm-AMM, with one-tap burner-wallet trading and a public
on-chain numbers page.

## Track
- Main track ($100,000 pool)
- Bounty: Best use of the pm-AMM by PREDICT Spark ($1,000)

## How it works
1. A keeper creates a binary pm-AMM market every 15 minutes. Strike = SOL/USD
   price at open, duration 900s, initial price 50%.
2. Anyone trades YES/NO in one tap with a burner wallet (no signup, no wallet
   install needed to try it).
3. At expiry the keeper resolves from the SOL/USD price (Pyth preferred;
   CoinGecko fallback recorded in the settlement log) and winners claim 1 USDC
   per winning token.
4. A public Numbers page shows users, trades, volume and fees on-chain.

## Target user
Crypto-curious Solana users who want a 15-minute, low-stakes way to trade a
view on SOL — and friends betting each other on the next 15 minutes, not
professional perps traders.

## Revenue model
- 2% swap fee on the pm-AMM, split 50% to the market creator / 50% to the
  protocol — the product earns from every trade, not from users' losses.
- Future: sponsored markets and a small fee on bet-vault (friend vs friend)
  markets.

## Why the pm-AMM (bounty criteria)
- **Traction:** markets repeat every 15 minutes, so usage compounds daily;
  numbers page is public and on-chain. (Honest status: devnet test pending —
  no traction numbers yet, none invented.)
- **Why this AMM:** SOL price vs a strike is a random walk, exactly the case
  the pm-AMM paper is built for; its liquidity decay √(T−t) fits a 15-minute
  market.
- **Depth of integration:** the pm-AMM is the core, not a side feature —
  market creation, swaps and claims all go through it.
- **Product today:** working frontend + keeper on devnet (see BRIEF.md).

## Honest limitations
- Resolution is manual (keeper resolves from the price feed) — centralised,
  no oracle on-chain yet.
- No audit; single-key upgrade authority on the pm-AMM program.
- Price feed: Pyth Hermes preferred, CoinGecko fallback in the sandbox
  (Hermes returned 401 there); the source used is always recorded in the
  settlement log so every resolution is re-checkable.

## Links (fill in only after verification)
- GitHub repo: TBD (create after 20:35 WIB pacing slot, verify commit via API)
- Live demo (devnet): TBD
- Pitch video (≤3 min): TBD
- Devnet test signatures: TBD (test-cycle run logs in test-evidence/)
