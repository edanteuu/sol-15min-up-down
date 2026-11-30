// SOL 15-Minute Up/Down — keeper (devnet).
// CommonJS (.cjs) on purpose: @anchor-lang/core is CJS and raw Node ESM fails on BN.
// One run = one market cycle: create -> (trades happen via the app) -> resolve.
// Usage:
//   node keeper/keeper.cjs once [--duration 900] [--seed 15]
//   node keeper/keeper.cjs cycle   (create, wait, resolve, claim, loop forever every 15 min)
//   node keeper/keeper.cjs resolve <marketPda>  (resolve one existing market from Pyth)
// Env: KEEPER_WALLET (default keeper/devnet-wallet.json), RPC_URL, SEED_USDC, DURATION_SECS.
const fs = require('fs');
const path = require('path');
const { Connection, Keypair, PublicKey } = require('@solana/web3.js');
const { AnchorProvider, Wallet } = require('@anchor-lang/core');
const { PmAmmClient } = require('@pm-amm/sdk');
const { getSolPrice } = require('./pyth.cjs');

const PROGRAM_ID = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
const USDC_MINT = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
const RPC_URL = process.env.RPC_URL || 'https://api.devnet.solana.com';
const ROOT = path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const APP_PUBLIC = path.join(ROOT, 'app', 'public');
const WALLET_PATH = process.env.KEEPER_WALLET || path.join(__dirname, 'devnet-wallet.json');
const FAUCET_URL = 'https://pm-amm-devnet.vercel.app/api/faucet';
const MAX_PYTH_AGE_SECS = 300; // do not resolve on stale Pyth data (AutoCall rule)

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function nowIso() { return new Date().toISOString(); }
function log(...a) { console.log(`[${nowIso()}]`, ...a); }

function loadOrCreateWallet() {
  if (fs.existsSync(WALLET_PATH)) {
    const secret = JSON.parse(fs.readFileSync(WALLET_PATH, 'utf8'));
    return Keypair.fromSecretKey(Uint8Array.from(secret));
  }
  const kp = Keypair.generate();
  fs.mkdirSync(path.dirname(WALLET_PATH), { recursive: true });
  fs.writeFileSync(WALLET_PATH, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  log('Created new devnet keeper wallet:', kp.publicKey.toBase58(), '(devnet only, no real value)');
  return kp;
}

async function fundViaFaucet(pubkey) {
  // The faucet can be slow (>20s) in this environment — allow 60s and retry.
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(FAUCET_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ wallet: pubkey.toBase58() }),
        signal: AbortSignal.timeout(60000),
      });
      const body = await res.json().catch(() => ({}));
      log(`Faucet response (attempt ${attempt}):`, res.status, JSON.stringify(body));
      if (res.ok) return body;
      if (res.status === 429) {
        // 1 claim/wallet/hour — retrying within the hour is pointless.
        log('Faucet rate-limited (1 claim/wallet/hour) — not retrying; use a fresh wallet or wait');
        return { rateLimited: true, ...body };
      }
    } catch (e) {
      log(`Faucet attempt ${attempt} failed:`, e.message);
      if (attempt < 3) await sleep(10000);
    }
  }
  return null;
}

function makeClient(keypair) {
  const connection = new Connection(RPC_URL, 'confirmed');
  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: 'confirmed' });
  // Sandbox fix (30 Nov 2026, verified in run 6): the proxy breaks websocket
  // (wss EPROTO "wrong version number"), so Anchor's sendAndConfirm ALWAYS
  // times out after 30s even when the tx lands on-chain. Confirm by polling
  // getSignatureStatuses over plain HTTPS instead of the websocket.
  provider.sendAndConfirm = async (tx, signers = []) => {
    if (!tx.feePayer) tx.feePayer = keypair.publicKey;
    const { blockhash } = await connection.getLatestBlockhash('confirmed');
    tx.recentBlockhash = blockhash;
    await provider.wallet.signTransaction(tx);
    if (signers.length) tx.partialSign(...signers);
    const raw = tx.serialize();
    const sig = await connection.sendRawTransaction(raw, { skipPreflight: false });
    log('sent, polling (HTTP) for confirmation:', sig);
    const start = Date.now();
    while (Date.now() - start < 120000) {
      const res = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true });
      const s = res.value[0];
      if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) {
        if (s.err) throw new Error(`Transaction ${sig} failed on-chain: ${JSON.stringify(s.err)}`);
        return sig;
      }
      await sleep(2000);
    }
    const res = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true });
    const s = res.value[0];
    if (s && s.confirmationStatus) {
      if (s.err) throw new Error(`Transaction ${sig} failed on-chain: ${JSON.stringify(s.err)}`);
      return sig;
    }
    throw new Error(`Confirmation polling timed out for ${sig} — check explorer; tx may still have landed`);
  };
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
  return { connection, client };
}

function marketRecord(entry) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(APP_PUBLIC, { recursive: true });
  const file = path.join(DATA_DIR, 'markets.json');
  let list = [];
  if (fs.existsSync(file)) { try { list = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { list = []; } }
  const i = list.findIndex((m) => m.marketPda === entry.marketPda);
  if (i >= 0) list[i] = { ...list[i], ...entry }; else list.push(entry);
  fs.writeFileSync(file, JSON.stringify(list, null, 2));
  fs.writeFileSync(path.join(APP_PUBLIC, 'markets.json'), JSON.stringify(list, null, 2));
  return list;
}

function appendSettlement(entry) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.appendFileSync(path.join(DATA_DIR, 'settlements.jsonl'), JSON.stringify(entry) + '\n');
  fs.mkdirSync(path.join(ROOT, 'test-evidence'), { recursive: true });
}

function nextQuarterHour(date = new Date()) {
  const d = new Date(date);
  d.setUTCMinutes(Math.ceil((d.getUTCMinutes() + 1) / 15) * 15, 0, 0);
  if (d <= date) d.setUTCMinutes(d.getUTCMinutes() + 15);
  return d;
}

async function createMarket({ client, durationSecs, seedUsdc }) {
  const open = await getSolPrice();
  const strike = Math.round(open.price * 100) / 100;
  const end = new Date(Date.now() + durationSecs * 1000);
  const endLabel = end.toISOString().slice(11, 16); // HH:MM UTC
  const name = `Will SOL be above $${strike} at ${endLabel} UTC?`;
  if (Buffer.byteLength(name) > 64) throw new Error('Market name exceeds 64 bytes: ' + name);
  log(`Creating market: "${name}" duration=${durationSecs}s seed=${seedUsdc} mUSDC strike from ${open.source} price=${open.price} publish_age=${open.ageSec}s`);
  const { marketId, marketPda, signature } = await client.send.createMarket({
    name, durationSecs, initialPriceBps: 5000, depositUsdc: seedUsdc,
  });
  const rec = {
    marketId, marketPda: String(marketPda), createSignature: signature,
    name, strike, strikeSource: open.source, strikePrice: open.price,
    strikePublishTime: open.publishTime, strikeAgeSec: open.ageSec,
    durationSecs, seedUsdc, createdAt: nowIso(),
    endTs: Math.floor(end.getTime() / 1000), endUtc: end.toISOString(),
    status: 'live', outcome: null, resolvePrice: null, resolveSignature: null,
  };
  marketRecord(rec);
  log('Market created:', rec.marketPda, 'sig:', signature, 'explorer: https://solscan.io/tx/' + signature + '?cluster=devnet');
  return rec;
}

async function resolveMarket({ client, marketPda, record }) {
  const market = await client.fetchMarket(new PublicKey(marketPda));
  if (!market) throw new Error('Market not found on chain: ' + marketPda);
  if (market.resolved) {
    log('Market already resolved, winningSide=', market.winningSide);
    return { alreadyResolved: true, winningSide: market.winningSide };
  }
  const nowSec = Math.floor(Date.now() / 1000);
  const endTs = Number(market.endTs);
  if (nowSec < endTs) throw new Error(`Market not expired yet (endTs=${endTs}, now=${nowSec})`);
  const close = await getSolPrice();
  if (close.ageSec > MAX_PYTH_AGE_SECS) {
    throw new Error(`Pyth data too stale to resolve (age ${close.ageSec}s > ${MAX_PYTH_AGE_SECS}s) — holding market, will retry`);
  }
  const strike = record ? record.strike : null;
  if (strike === null) throw new Error('No strike in record — cannot resolve objectively');
  const side = close.price > strike ? 'yes' : 'no';
  log(`Resolving ${marketPda}: strike=$${strike} close=$${close.price} (${close.source}, publish ${close.publishTime}, age ${close.ageSec}s) -> ${side.toUpperCase()}`);
  const signature = await client.send.resolveMarket(new PublicKey(marketPda), side);
  const entry = {
    marketPda, strike, resolvePrice: close.price, resolveSource: close.source,
    resolvePublishTime: close.publishTime, resolveAgeSec: close.ageSec,
    outcome: side, resolveSignature: signature, resolvedAt: nowIso(),
  };
  appendSettlement(entry);
  marketRecord({ marketPda, status: 'resolved', outcome: side, resolvePrice: close.price, resolveSignature: signature, resolvedAt: entry.resolvedAt });
  log('Resolved:', side, 'sig:', signature);
  return entry;
}

async function claimIfWinner({ client, marketPda, outcome }) {
  // Keeper bought YES in the test cycle; claim only when YES won.
  if (outcome !== 'yes') { log('Keeper held YES and YES lost — nothing to claim.'); return null; }
  try {
    const sig = await client.send.claimWinnings(new PublicKey(marketPda));
    log('Claimed winnings, sig:', sig);
    marketRecord({ marketPda, claimSignature: sig });
    return sig;
  } catch (e) {
    log('claimWinnings failed (may hold no winning tokens):', e.message);
    return null;
  }
}

async function main() {
  const mode = process.argv[2] || 'once';
  const durationSecs = Number(process.env.DURATION_SECS || 900);
  const seedUsdc = Number(process.env.SEED_USDC || 15);
  const keypair = loadOrCreateWallet();
  log('Keeper wallet:', keypair.publicKey.toBase58());
  const { connection, client } = makeClient(keypair);
  const bal = await connection.getBalance(keypair.publicKey).catch(() => null);
  log('Devnet SOL balance (lamports):', bal);
  if (bal !== null && bal < 50_000_000) await fundViaFaucet(keypair.publicKey);

  if (mode === 'resolve') {
    const marketPda = process.argv[3];
    if (!marketPda) throw new Error('Usage: node keeper/keeper.cjs resolve <marketPda>');
    const list = fs.existsSync(path.join(DATA_DIR, 'markets.json'))
      ? JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'markets.json'), 'utf8')) : [];
    const record = list.find((m) => m.marketPda === marketPda);
    const r = await resolveMarket({ client, marketPda, record });
    if (r.outcome) await claimIfWinner({ client, marketPda, outcome: r.outcome });
    return;
  }

  if (mode === 'once') {
    const rec = await createMarket({ client, durationSecs, seedUsdc });
    log('Market live until', rec.endUtc, '. Run `node keeper/keeper.cjs resolve ' + rec.marketPda + '` after expiry.');
    return rec;
  }

  if (mode === 'cycle') {
    for (;;) {
      const rec = await createMarket({ client, durationSecs, seedUsdc });
      const waitMs = rec.endTs * 1000 - Date.now() + 5000;
      log(`Waiting ${Math.round(waitMs / 1000)}s until expiry...`);
      await sleep(Math.max(waitMs, 0));
      try {
        const r = await resolveMarket({ client, marketPda: rec.marketPda, record: rec });
        if (r.outcome) await claimIfWinner({ client, marketPda: rec.marketPda, outcome: r.outcome });
      } catch (e) {
        log('Resolve failed:', e.message, '— market left live; next cycle continues.');
      }
      // Align next market to the next 15-minute boundary when duration is 900s.
      if (durationSecs === 900) {
        const next = nextQuarterHour();
        const ms = next - Date.now();
        log(`Next market at ${next.toISOString()} (sleep ${Math.round(ms / 1000)}s)`);
        if (ms > 0) await sleep(ms);
      } else {
        await sleep(5000);
      }
    }
  }
  throw new Error('Unknown mode: ' + mode + ' (use once | cycle | resolve)');
}

if (require.main === module) {
  main().catch((e) => { console.error('KEEPER ERROR:', e); process.exit(1); });
}

module.exports = { createMarket, resolveMarket, claimIfWinner, makeClient, loadOrCreateWallet, fundViaFaucet, marketRecord, PROGRAM_ID, USDC_MINT, RPC_URL };
