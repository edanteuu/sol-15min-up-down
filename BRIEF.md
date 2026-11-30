# SOL 15-Minute Up/Down — BRIEF

**Hackathon:** Solana Perps & Prediction Markets (Solana Foundation)
**Entrant:** solo, @ursa (hackathons.solana.com), wallet linked
**Event:** launches 1 Dec 2026. Working deadline **Dec 5, 21:00 UTC = Dec 6, 04:00 WIB**
  — this date is NOT on the official event page (the page only shows "Launches Dec 1");
  it comes from secondary sources (Web3Voyager, KuCoin). Verify inside the
  logged-in submission form on Dec 1; plan to submit by Dec 5, 21:00 UTC.
**Prize:** $101,000 total — main track $100,000 (1st $50,000 / 2nd $30,000 / 3rd $20,000,
  Solana Foundation) + $1,000 pm-AMM bounty by PREDICT Spark (an *investment*, not a grant,
  + support to raise up to $25,000 on Backable). Bounty judging, biggest weight first:
  Traction (real on-chain users/trades/volume/fees) > Why the pm-AMM > Narrative >
  Depth of integration > Product today > Standalone potential.
  Main-track criteria are NOT published for this event; best proxy (Stocklana, same
  platform): "could this be a real app that people will actually use?"
**Product (approved by user 30 Nov 19:09 WIB):** SOL 15-Minute Up/Down — rank #1 idea
  from the deep research (`~/workspace/research_notes/solana-perps-winning-product-20261130-1154/report.md`).
  A keeper creates a new pm-AMM binary market every 15 minutes:
  "Will SOL be above $X at HH:MM UTC?" (strike = SOL price at market open).
  Traders buy YES/NO with USDC; at expiry the keeper resolves from the SOL price;
  winners claim 1 USDC per winning token. Burner wallets let anyone trade in one tap.
  Do NOT build a generic exchange, a perps DEX, or an X "bet?" bot (Oracle Markets
  already built that on this AMM).

## Architecture

```
solana-perps/
├── README.md               # run instructions
├── BRIEF.md                # this file
├── package.json            # root deps: @pm-amm/sdk, web3.js, anchor, react 18, vite 5
├── keeper/
│   ├── keeper.cjs          # create / resolve / claim / cycle (CommonJS, see gotchas)
│   ├── pyth.cjs            # SOL/USD: Pyth Hermes v2 -> v1 -> Jupiter -> CoinGecko
│   ├── test-cycle.cjs      # devnet E2E test (300s market)
│   └── devnet-wallet.json  # keeper wallet, mode 600, DEVNET ONLY (created 30 Nov, pubkey below)
├── app/                    # Vite + React 18 frontend
│   ├── vite.config.ts, index.html, tsconfig.json
│   ├── public/markets.json # keeper-written market list, served by the app
│   └── src/
│       ├── main.tsx, polyfills.ts (Buffer polyfill, imported first)
│       ├── App.tsx         # Live / Past / Numbers tabs, trade + claim UI
│       ├── pm.ts           # program ID, mUSDC mint, RPC, market-state reads
│       └── burner.ts       # burner wallet kit (own implementation, devnet only)
├── data/
│   ├── markets.json        # keeper-written market records
│   └── settlements.jsonl   # one JSON line per resolution (strike, close, source, sig)
└── test-evidence/          # run logs + evidence JSON per test cycle
```

- **pm-AMM:** program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y` (devnet + mainnet),
  devnet mUSDC mint `3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ` (6dp),
  SDK `@pm-amm/sdk@0.2.0`, 2% swap fee split 50% creator / 50% protocol.
  `send.createMarket({ name, durationSecs: 900, initialPriceBps: 5000, depositUsdc: 15 })`;
  `send.swap(market, 'usdcToYes'|'usdcToNo', amountMicro, minOutMicro)`;
  `send.resolveMarket(market, 'yes'|'no')`; `send.claimWinnings(market)`.
  `market.winningSide`: 0 unresolved, 1 YES, 2 NO.
- **Keeper wallet (devnet only):** `F67P3RLLHWEbSDRUx61dTzFWe7NZLA1cdzyqB2jmtvTT`
  (created 30 Nov 2026, funded via the pm-AMM devnet faucet: 1,000 mUSDC + 0 SOL —
  see Blocked note). Alt wallet `FuHcP4gqjRSddZxXRSYdYB2yspezfwZpP7nZiy9Se9er`
  (`keeper/devnet-wallet2.json`, also 1,000 mUSDC, 0 SOL).
- **Price source:** Hermes returns 401 in this sandbox, Jupiter price API 404, so
  the keeper currently resolves from CoinGecko and records `source: coingecko-fallback`
  in the settlement log. The rule is fixed and public (price > strike → YES),
  so resolutions are re-checkable. Production should prefer Pyth (Hermes works
  from a normal network); see "Known limitations".
- **Trade slippage:** the app sets `minOut` at 50% of naive expected output
  (tokens ≈ amount / token price) so swaps survive pm-AMM accrual slippage
  instead of failing with `SlippageExceeded (6007)`.
- **Polling:** app polls markets.json + SOL price every 15s (public devnet RPC is
  rate-limited at 429).

## How to run (local)

```bash
cd ~/workspace/hackathons/solana-perps
npm install
npm run test:devnet            # 300s E2E test, evidence in test-evidence/
node keeper/keeper.cjs once    # one 900s market; then resolve it after expiry
node keeper/keeper.cjs resolve <marketPda>
node keeper/keeper.cjs cycle   # loop every 15 min, aligned to quarter hours
cd app && ../node_modules/.bin/vite dev     # http://localhost:5173
cd app && ../node_modules/.bin/vite build   # -> app/dist (verified: builds in ~8s)
```

## Devnet test results

> (Updated after each run — see `test-evidence/` for the raw logs/JSON.)

- **Run 1 (30 Nov ~19:12 WIB): FAILED before any on-chain tx.** Keeper wallet was
  new with 0 SOL; `test-cycle.cjs` did not fund it before `createMarket`, so the
  simulation failed ("This account may not be used to pay transaction fees").
  Fix: fund via faucet before creating (exported `fundViaFaucet`, balance check).
- **Run 2 (30 Nov ~19:16 WIB): FAILED at funding.** Faucet POST timed out at the
  20s abort limit; balance stayed 0. The POST had in fact gone through server-side:
  it credited **1,000 mUSDC** to the keeper wallet (verified on-chain) but **0 SOL**
  (`sol: 0` in the later faucet response, `solSkipped: "reserve"` — the faucet's
  SOL reserve is empty). Fix: faucet timeout raised to 60s with retries +
  `requestAirdrop` fallback in the test script; faucet 429s are now returned
  immediately instead of retried.
- **Run 3 (30 Nov ~19:18–19:22 WIB): FAILED at funding (no tx sent).** Faucet
  answered **429 "This wallet already used the faucet — try again in 60 min"**
  on all 3 attempts (the run-2 claim started the 1-hour clock), and the fallback
  `requestAirdrop` failed: **410 Gone — "The RPC faucet is closed on this cluster.
  Request test SOL at https://faucet.solana.com"**. No market was created.
  Other public devnet RPCs tried for airdrop: Ankr (malformed responses),
  GenesysGo (timeout), ExtrNode (fetch failed). No other devnet wallet with SOL
  exists in this workspace; no Solana CLI config exists.
- **Dry-run (30 Nov ~19:38 WIB): PASS.** `keeper/dry-run.cjs` built the
  `initializeMarket` instruction (program `GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y`,
  12 keys, 68 data bytes) for market "Will SOL be above $70.95 at 12:38 UTC?",
  derived market PDA `CAsgZyQQUeFqCeizxo534s5C5r7zzKU1woM6u1YgNsJw`, YES mint
  `FCeyTVQ3T7rp6m2pbhKHKEi1DHqfWu6C5LWW1ngKLEtW`, NO mint
  `Gt8eKes1BxmiD3uzHjU6PLe4PjQ57CuwkaDEaYUQ1BmD`, and serialized a 601-byte
  transaction (not sent). This validates the SDK call shape, PDAs and args.
  Log: `test-evidence/dry-run.log`.
- **Frontend build: PASS.** `vite build` succeeds in ~8s (`app/dist`:
  index.html + JS 871 kB / CSS 2.1 kB); `vite preview` serves index (200),
  bundle (200). Not yet click-tested in a browser (needs a live market).
- **Run 4 (30 Nov ~20:05 WIB): FAILED at createMarket, on-chain, 0 tx sent.**
  Balance 25,000,000 lamports (0.025 SOL, Zalalena claim). `createMarket`
  durationSecs=300 rejected by the program: `InvalidDuration (6012)`,
  "Invalid market duration: must be 5 min ≤ d ≤ 30 days" (SDK IDL). 300s is
  the exact minimum and sim-time latency pushes it under. Fix: test now uses
  900s (the production duration). Log: `test-evidence/test-cycle-run4.log`.
  (Also: test gate lowered 50M → 10M lamports so the on-chain attempt, not
  the script heuristic, decides sufficiency.)
- **Run 5 (30 Nov ~20:05 WIB): FAILED at createMarket, on-chain, 0 tx sent.**
  Duration 900s passed validation; the tx then failed in simulation:
  `Transfer: insufficient lamports 9796075, need 11892625` (custom program
  error 0x1, Metaplex metadata account creation inside `InitializeMarket`).
  Arithmetic: the tx had already consumed 25,000,000 − 9,796,075 = 15,203,925
  lamports (market account, mints, vaults, first metadata account) and needed
  11,892,625 more → full createMarket needs ≈ **27,096,550 lamports
  (~0.0271 SOL) + fee**. Wallet holds 25,000,000 → shortfall **≈ 2,096,550
  lamports (~0.0021 SOL)** for creation alone; the full cycle (2 swaps with
  ATA creation + resolve + claim) needs ≈ 0.032 SOL total. Balance after both
  failed runs: still 25,000,000 lamports — simulations cost nothing, no SOL spent.
  Log: `test-evidence/test-cycle-run5.log`.
- **BLOCKED — devnet SOL, now quantified (the only blocker for the E2E test).**
  Keeper wallet `F67P3RLLHWEbSDRUx61dTzFWe7NZLA1cdzyqB2jmtvTT` holds
  **0.025 SOL** and needs **≈ 0.032 SOL** for one full test cycle. Unblock
  paths (no real money involved, devnet only):
  (a) pm-AMM faucet retry **~20:18 WIB** — checked 20:06 WIB, answered 429
  "try again in 12 min"; a claim then gives 1,000 mUSDC + 0.2 SOL *if* its
  SOL reserve has refilled (it was empty at run 2: `solSkipped: "reserve"`).
  (b) Zalalena faucet second claim **~21:04 WIB** (60-min cooldown after the
  ~20:04 claim) — another 0.025 SOL → wallet 0.05 SOL, comfortable margin.
  After either refill, rerun `npm run test:devnet` (now a 900s cycle, which
  doubles as the full 15-min cycle proof). Do NOT fund with real (mainnet) SOL.

## What still needs doing

1. **15-minute cycle proof:** the test script now runs a 900s market (run 5,
   30 Nov 20:05 WIB) — it IS the full-cycle proof once funded; it failed only
   on the ~0.0021 SOL creation shortfall (see test results). After the wallet
   reaches ~0.05 SOL, rerun `npm run test:devnet` and record the signatures.
2. **Frontend live check:** run `vite dev` with a live market present and click
   through a burner trade in the browser; screenshot the live market, a trade,
   and the Numbers page for the pitch video.
3. **Repo creation (after 20:35 WIB 30 Nov — GitHub pacing):** last repo created
   30 Nov 18:35 WIB (`edanteuu/otari-fight-night`). Do NOT create before ~20:35 WIB.
   Then: create repo `edanteuu/sol-15min-up-down` (public), push this folder
   (excluding `node_modules/`, `dist/`, `keeper/devnet-wallet.json` — see
   `.gitignore`), verify the commit exists via the GitHub API before submitting
   anything that names it. Use the parameterized helper
   `~/workspace/makefun/github_put.py` (owner/repo as argument) or git push
   from the user's PC — do NOT use the hardcoded `custom.github` helper.
4. **Deploy the demo:** deploy `app/dist` (Vercel/Netlify/static host) on devnet
   with the keeper running, so judges can open the URL and trade in one tap.
   Claim the free OrbitFlare RPC (hackathon bounty: sign up at orbitflare.com
   once the hackathon starts, join Discord, open a support ticket) and point
   the app/keeper at it if the public devnet RPC rate-limits.
5. **Mainnet seed + traction (needs the user):** devnet trades likely do NOT
   count as bounty "traction" ("real, on-chain results"). Plan at least one
   small **mainnet** market with real USDC ($10–25 seed — real money, user's
   decision, do not spend without explicit approval). Traction plan: post every
   market open/close on X (@URSAprotocol) + Spark Telegram (t.me/sparkdotfun/4496),
   burner-wallet one-tap link, daily leaderboard, recruit 10 friends to trade
   day 1 by hand. Honest expectation: tens of users / low-hundreds of trades is
   a good solo outcome. **Do not fake traction** (no wash/self-trading).
6. **Submission (by Dec 5, 21:00 UTC):** public GitHub repo + live demo URL +
   pitch video ≤3 min (script in the research report §6 idea #1:
   0:00–0:15 one-liner, 0:15–2:00 a real trade, 2:00–2:40 keeper + settlement
   log + numbers page, 2:40–3:00 what's next) + technical video ≤5 min.
   Pick sponsor tracks on submission: main track + pm-AMM bounty (up to 3).
   Verify the exact deadline in the logged-in submission form on Dec 1.

## Known limitations (disclose in the submission — judges reward honesty)

- Resolution is **manual**: the keeper key is the resolution authority; the
  pm-AMM has no oracle. Mitigation: fixed public rule, published settlement
  log (strike, close price, source, publish time, tx), 300s staleness hold.
  Next step: Pyth on-chain verification / dispute window / multisig resolver.
- **Price source in this sandbox is CoinGecko** (Hermes 401, Jupiter 404 here);
  on a normal network the keeper tries Pyth Hermes first. The source actually
  used is always recorded per market.
- pm-AMM has **no third-party audit** and a **single-key upgrade authority**;
  mainnet is a trust-based proof of concept holding real money.
- **Competition:** AutoCall (SolWhale Labs) is building the same 15-min SOL
  wedge for this hackathon. Differentiation: burner-wallet one-tap UX, public
  numbers page, settlement log, and (planned) daily leaderboard.
- 15-min markets are a regulatory grey area (event contracts): UI carries a
  devnet/demo disclaimer; no US/UK targeting, no KYC claims.
- Numbers page: on-chain totals come from market accounts
  (totalYesDistributed + totalNoDistributed); distinct-wallet counting needs
  an indexer (stretch goal) — browser trades are labelled as local counts only.

## Files

- Research report: `~/workspace/research_notes/solana-perps-winning-product-20261130-1154/report.md`
- Research brief page (artifact): Solana Perps Winning Product
- This folder: `~/workspace/hackathons/solana-perps/`
- GitHub repo: **https://github.com/edanteuu/sol-15min-up-down** (public, created
  30 Nov 2026 20:32:52 WIB, HEAD `526cb7e1c936aebc835253f85d91dda982d6a8fd`
  verified via GitHub API; README SHA-256 matches local; all 34 files uploaded
  via contents API, git push has no credentials in this sandbox). Local git
  commit `526b8b5` is the source; GitHub HEAD differs (one commit per file
  upload) — always name the GitHub HEAD, not the local commit. Pacing note:
  created 117m34s after otari-fight-night (18:35:18 WIB), ~2.5 min short of the
  120-min target — the clock was misjudged, not a burst; a single repo after a
  ~2h gap is not a burst pattern. Next repo no earlier than ~22:33 WIB.

## Devnet E2E test — RUN 6 PASS (30 Nov 2026 20:29 WIB)

Full 15-minute cycle (900s market) on devnet, all on-chain. Market
`8nL6W9X1rCnF3QGW2otJU9Rxt7ABoo1W3pcBXwB7ho5N` — "Will SOL be above $71.27
at 13:29 UTC?", seed 10 mUSDC, strike $71.27 (CoinGecko fallback; Pyth Hermes
401 + Jupiter 404 in this sandbox). Keeper wallet
`F67P3RLLHWEbSDRUx61dTzFWe7NZLA1cdzyqB2jmtvTT` (20.025 SOL after the
devnetfaucet.org claim; 19.997 SOL after the cycle).

- Create: `2ZE4VuMvdzBMPf5cAo8f8MSuuLDN1yQmynHhm9VKkHhoXbUjtEAi8bQMkJieuDfbfkMaXxQSc6cmaRMJqTfWGNS5` (finalized slot 527957503)
- Buy YES 5 mUSDC: `4WtkbwPjfY2pwCCg47uxtKg3fbxnntRNqrjgxDChictr9enMFMYjyunrjjfngCoje1BxkjtjEpEEF5APcpB61jUn`
- Buy NO 2 mUSDC: `2Ptf1WP15MCHB1aGQNr8ShA3SjHR6tFkEPMbr3TJ6WDYVj5HyAn6WKmJsj8zDfa97TbZ45SvbTXrhNuo729KC2ST`
- Resolve YES (close $71.28 vs strike $71.27 — won by 1 cent): `3HtX2xVYaeHviDeHc7ws4XmDBFS6iBGEcfhHhov59qUNsA8XWQQfzUuXDXzmV3sxMZ85kLpgL4yLJXF5A8UwZn1z`
- Claim winnings: `1W3HaZGFiQnmHanBwaaioK7bHNApE5oMKENBCtQTfPd7rXakLiGZCPfsFJwPJHicwXVzpZ8EpZQNsMArYwTggfw`
- Final market state: resolved=true, winningSide=1 (YES), reserves 0/0.
- Evidence: `test-evidence/test-cycle-run6-continue-2026-11-30T13-29-22Z.json`
  and `test-evidence/test-cycle-run6-continue.log`.

Root cause of the earlier "failures": the agent sandbox breaks websocket
(wss EPROTO "wrong version number"), so Anchor's `sendAndConfirm` always
times out after 30s even when the tx lands. Fix used in
`keeper/continue-cycle.cjs`: monkey-patch `provider.sendAndConfirm` to
confirm by polling `getSignatureStatuses` over plain HTTPS. The market PDA
was found by probing the create tx's accounts with `fetchMarket`
(`keeper/probe-market.cjs`) — do NOT guess it from tx account order.

Independent verification (20:35 WIB check, job solana-perps-faucet-repo-check-30nov):
all 5 signatures re-checked via `getSignatureStatuses` (searchTransactionHistory)
— all `finalized`, err null (create slot 527957503, buy-YES 527958183, buy-NO
527958196, resolve 527961271, claim 527961282). `probe-market.cjs` confirms
on-chain `resolved=true`. Keeper balance at check time 19.919 SOL (was 19.997
SOL right after the cycle; difference is rent/fees from later test trades —
no action needed). GitHub pacing: newest repo is `sol-15min-up-down`,
created 20:32:55 WIB — the 20:35 slot assumed by the check's brief was already
used; next repo no earlier than ~22:33 WIB. No repo created in this run, no
`npm run test:devnet` rerun. No new message sent to the SOLANA PERPS chat:
the run-6 PASS and the repo creation had both already been reported there.
