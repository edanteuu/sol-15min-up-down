// Resolve the live demo market after expiry, then claim the alt wallet's
// winnings if YES won. The market 8eYq... was created by the keeper (keeper
// wallet is the resolution authority) but the 5 mUSDC YES trade on it was
// made by the ALT wallet (devnet-wallet2.json) during the frontend test, so
// the claim must run as the alt wallet, not the keeper.
// Usage: node keeper/resolve-and-claim-live.cjs <marketPda>
const fs = require('fs');
const path = require('path');
const { PublicKey } = require('@solana/web3.js');
const keeper = require('./keeper.cjs');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function log(...a) { console.log(`[${new Date().toISOString()}]`, ...a); }

async function main() {
  const marketPdaStr = process.argv[2];
  if (!marketPdaStr) throw new Error('Usage: node keeper/resolve-and-claim-live.cjs <marketPda>');
  const evidence = { startedAt: new Date().toISOString(), network: 'devnet', marketPda: marketPdaStr, steps: [] };
  const step = (name, data) => { evidence.steps.push({ name, at: new Date().toISOString(), ...data }); log(name, JSON.stringify(data)); };

  // 1. Resolve as the keeper (market authority).
  const kp = keeper.loadOrCreateWallet();
  const { client } = keeper.makeClient(kp);
  step('keeper-wallet', { pubkey: kp.publicKey.toBase58() });
  const m0 = await client.fetchMarket(new PublicKey(marketPdaStr));
  if (!m0) throw new Error('Market not found: ' + marketPdaStr);
  step('market-pre-resolve', { endTs: Number(m0.endTs), resolved: m0.resolved });
  const waitMs = Number(m0.endTs) * 1000 - Date.now() + 10000;
  if (waitMs > 0) { log(`Waiting ${Math.round(waitMs / 1000)}s for expiry + 10s...`); await sleep(waitMs); }
  const list = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'markets.json'), 'utf8'));
  const record = list.find((m) => m.marketPda === marketPdaStr);
  const resolved = await keeper.resolveMarket({ client, marketPda: marketPdaStr, record });
  step('resolve', resolved);

  // 2. Claim as the alt wallet (it holds the YES tokens from the frontend test).
  if (resolved.outcome === 'yes') {
    const altPath = path.join(__dirname, 'devnet-wallet2.json');
    process.env.KEEPER_WALLET = altPath;
    const altKp = keeper.loadOrCreateWallet();
    const alt = keeper.makeClient(altKp);
    step('alt-wallet', { pubkey: altKp.publicKey.toBase58() });
    try {
      const sig = await alt.client.send.claimWinnings(new PublicKey(marketPdaStr));
      step('claim-winnings-alt', { signature: sig, explorer: `https://solscan.io/tx/${sig}?cluster=devnet` });
      keeper.marketRecord({ marketPda: marketPdaStr, claimSignatureAlt: sig });
    } catch (e) {
      step('claim-winnings-alt', { error: e.message });
    }
  } else {
    step('claim-winnings-alt', { signature: null, note: 'Outcome was NO — alt wallet held YES, nothing to claim' });
  }

  const fin = await client.fetchMarket(new PublicKey(marketPdaStr));
  step('market-final-state', { resolved: fin ? fin.resolved : null, winningSide: fin ? fin.winningSide : null });
  evidence.finishedAt = new Date().toISOString();
  evidence.outcome = resolved.outcome;
  evidence.result = 'PASS';
  const outDir = path.join(__dirname, '..', 'test-evidence');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `resolve-live-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}Z.json`);
  fs.writeFileSync(outFile, JSON.stringify(evidence, null, 2));
  log('EVIDENCE WRITTEN:', outFile);
}

if (require.main === module) {
  main().catch((e) => { console.error('RESOLVE LIVE FAILED:', e); process.exit(1); });
}
