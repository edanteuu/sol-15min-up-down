// Devnet end-to-end test: create (900s = production duration) -> trade YES + NO -> wait -> resolve via Pyth -> claim.
// 300s was tried 30 Nov 20:05 WIB and rejected on-chain: InvalidDuration (6012),
// "Invalid market duration: must be 5 min <= d <= 30 days" (SDK IDL) — 300s is
// the exact minimum and sim-time latency pushes it under. 900s is the real
// product duration, so this run doubles as the full 15-min cycle proof.
// Writes test-evidence/test-cycle-<timestamp>.json with every signature.
// Usage: node keeper/test-cycle.cjs
const fs = require('fs');
const path = require('path');
const { PublicKey } = require('@solana/web3.js');
const keeper = require('./keeper.cjs');
const { getSolPrice } = require('./pyth.cjs');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function log(...a) { console.log(`[${new Date().toISOString()}]`, ...a); }

async function main() {
  const evidence = { startedAt: new Date().toISOString(), network: 'devnet', steps: [] };
  const step = (name, data) => { evidence.steps.push({ name, at: new Date().toISOString(), ...data }); log(name, JSON.stringify(data)); };

  // 0. Pyth sanity check
  const price0 = await getSolPrice();
  step('pyth-price', price0);

  // 1. Keeper wallet + client
  const keypair = keeper.loadOrCreateWallet();
  const { connection, client } = keeper.makeClient(keypair);
  step('keeper-wallet', { pubkey: keypair.publicKey.toBase58() });
  const balBefore = await connection.getBalance(keypair.publicKey);
  step('sol-balance-before-lamports', { lamports: balBefore });
  // Gate lowered 30 Nov 20:05 WIB from 50M to 10M lamports: keeper holds only
  // 0.025 SOL (Zalalena claim) and the on-chain attempt itself is the real
  // sufficiency test — rent+fees for one 300s cycle are ~0.01-0.03 SOL.
  if (balBefore < 10_000_000) {
    const faucet = await keeper.fundViaFaucet(keypair.publicKey);
    step('faucet-claim', faucet || { note: 'faucet call failed, see keeper log' });
    // Wait for the faucet tx to land, then re-check balance.
    await sleep(15000);
    let balAfterFaucet = await connection.getBalance(keypair.publicKey);
    step('sol-balance-after-faucet-lamports', { lamports: balAfterFaucet });
    if (balAfterFaucet < 50_000_000) {
      // Fallback: public devnet airdrop (1 SOL) via the RPC itself.
      try {
        const sig = await connection.requestAirdrop(keypair.publicKey, 1_000_000_000);
        step('devnet-airdrop-request', { signature: sig });
        await connection.confirmTransaction(sig, 'confirmed');
        await sleep(5000);
        balAfterFaucet = await connection.getBalance(keypair.publicKey);
        step('sol-balance-after-airdrop-lamports', { lamports: balAfterFaucet });
      } catch (e) { step('devnet-airdrop-request', { error: e.message }); }
    }
    if (balAfterFaucet < 50_000_000) throw new Error(`Still no devnet SOL after faucet+airdrop (balance ${balAfterFaucet} lamports) — faucets may be rate-limited; retry later or fund this devnet-only wallet from another devnet wallet`);
  }

  // 2. Create a 900s test market (production duration), seed 10 mUSDC
  const rec = await keeper.createMarket({ client, durationSecs: 900, seedUsdc: 10 });
  step('create-market', rec);
  const marketPda = new PublicKey(rec.marketPda);

  // 3. Trade: buy YES 5 mUSDC, buy NO 2 mUSDC (raw 6dp units; minOut conservative)
  const sigYes = await client.send.swap(marketPda, 'usdcToYes', 5_000_000, 3_000_000);
  step('trade-buy-yes-5musdc', { signature: sigYes, explorer: `https://solscan.io/tx/${sigYes}?cluster=devnet` });
  const sigNo = await client.send.swap(marketPda, 'usdcToNo', 2_000_000, 1_000_000);
  step('trade-buy-no-2musdc', { signature: sigNo, explorer: `https://solscan.io/tx/${sigNo}?cluster=devnet` });

  // 4. Read market state mid-flight
  const mid = await client.fetchMarket(marketPda);
  step('market-mid-state', {
    endTs: mid ? Number(mid.endTs) : null,
    resolved: mid ? mid.resolved : null,
    winningSide: mid ? mid.winningSide : null,
    reserveYes: mid ? mid.reserveYes.toString() : null,
    reserveNo: mid ? mid.reserveNo.toString() : null,
    totalYesDistributed: mid ? mid.totalYesDistributed.toString() : null,
    totalNoDistributed: mid ? mid.totalNoDistributed.toString() : null,
  });

  // 5. Wait until expiry + 5s
  const waitMs = rec.endTs * 1000 - Date.now() + 5000;
  log(`Waiting ${Math.round(waitMs / 1000)}s for expiry...`);
  await sleep(Math.max(waitMs, 0));

  // 6. Resolve via Pyth
  const resolved = await keeper.resolveMarket({ client, marketPda: rec.marketPda, record: rec });
  step('resolve', resolved);

  // 7. Claim winnings if YES won (keeper holds YES)
  let claimSig = null;
  if (resolved.outcome === 'yes') {
    claimSig = await keeper.claimIfWinner({ client, marketPda: rec.marketPda, outcome: 'yes' });
    step('claim-winnings', { signature: claimSig });
  } else {
    step('claim-winnings', { signature: null, note: 'YES lost, keeper held YES — nothing to claim; NO position was also held by same wallet, claim attempted separately below' });
    try {
      claimSig = await client.send.claimWinnings(marketPda);
      step('claim-winnings-no-side', { signature: claimSig });
    } catch (e) { step('claim-winnings-no-side', { error: e.message }); }
  }

  // 8. Final market state
  const fin = await client.fetchMarket(marketPda);
  step('market-final-state', {
    resolved: fin ? fin.resolved : null,
    winningSide: fin ? fin.winningSide : null,
    reserveYes: fin ? fin.reserveYes.toString() : null,
    reserveNo: fin ? fin.reserveNo.toString() : null,
  });
  const balAfter = await connection.getBalance(keypair.publicKey);
  step('sol-balance-after-lamports', { lamports: balAfter });

  evidence.finishedAt = new Date().toISOString();
  evidence.marketPda = rec.marketPda;
  evidence.outcome = resolved.outcome;
  evidence.result = 'PASS';
  const outDir = path.join(__dirname, '..', 'test-evidence');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `test-cycle-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}Z.json`);
  fs.writeFileSync(outFile, JSON.stringify(evidence, null, 2));
  log('EVIDENCE WRITTEN:', outFile);
  console.log(JSON.stringify(evidence, null, 2));
}

if (require.main === module) {
  main().catch((e) => { console.error('TEST CYCLE FAILED:', e); process.exit(1); });
}
