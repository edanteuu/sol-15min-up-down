# SOL 15-Minute Up/Down — submission draft (Solana Perps & Prediction Markets)

> DRAFT — 30 Nov 2026 20:07 WIB, updated 20:36 WIB. Do NOT submit as-is: live demo URL and
> pitch video are still TBD. Repo URL and devnet test signatures are now filled in from verified results.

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
- GitHub repo: https://github.com/edanteuu/sol-15min-up-down (public, main, HEAD `526cb7e1c936aebc835253f85d91dda982d6a8fd` — verified via GitHub API 30 Nov 2026 ~20:35 WIB; README SHA-256 matches local)
- Live demo (devnet): TBD
- Pitch video (≤3 min): TBD
- Devnet test signatures (run 6 PASS, 30 Nov 2026 20:29 WIB): create `2ZE4VuMvdzBMPf5cAo8f8MSuuLDN1yQmynHhm9VKkHhoXbUjtEAi8bQMkJieuDfbfkMaXxQSc6cmaRMJqTfWGNS5`, buy YES `4WtkbwPjfY2pwCCg47uxtKg3fbxnntRNqrjgxDChictr9enMFMYjyunrjjfngCoje1BxkjtjEpEEF5APcpB61jUn`, buy NO `2Ptf1WP15MCHB1aGQNr8ShA3SjHR6tFkEPMbr3TJ6WDYVj5HyAn6WKmJsj8zDfa97TbZ45SvbTXrhNuo729KC2ST`, resolve YES `3HtX2xVYaeHviDeHc7ws4XmDBFS6iBGEcfhHhov59qUNsA8XWQQfzUuXDXzmV3sxMZ85kLpgL4yLJXF5A8UwZn1z`, claim `1W3HaZGFiQnmHanBwaaioK7bHNApE5oMKENBCtQTfPd7rXakLiGZCPfsFJwPJHicwXVzpZ8EpZQNsMArYwTggfw` — evidence in test-evidence/test-cycle-run6-continue-2026-11-30T13-29-22Z.json
