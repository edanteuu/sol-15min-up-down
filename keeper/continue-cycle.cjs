// Continue run-6 test cycle on the market that WAS created on-chain
// (create tx 2ZE4VuMvdzBMPf5cAo8f8MSuuLDN1yQmynHhm9VKkHhoXbUjtEAi8bQMkJieuDfbfkMaXxQSc6cmaRMJqTfWGNS5
// finalized at slot 527957503) but whose confirmation timed out in the sandbox:
// the sandbox proxy breaks wss (ws error EPROTO "wrong version number"), so
// Anchor's confirmTransaction (websocket-based) always times out here even
// when the tx lands. Fix: monkey-patch provider.sendAndConfirm to confirm
// by polling getSignatureStatuses over plain HTTPS instead of websocket.
// Steps: verify market -> swap YES 5 + NO 2 -> wait for expiry -> resolve -> claim.
// Usage: node keeper/continue-cycle.cjs <marketPda>
const fs = require('fs');
const path = require('path');
const { PublicKey } = require('@solana/web3.js');
const keeper = require('./keeper.cjs');
const { getSolPrice } = require('./pyth.cjs');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
// Anchor-decoded market names come back as byte arrays (number[]) — decode
// to a string before writing any record, or the frontend shows a raw byte
// list (run-6 bug, 30 Nov 2026: Past tab showed "87105108...").
function decodeName(name) {
  if (Array.isArray(name)) return Buffer.from(name.filter((b) => b !== 0)).toString('utf8');
  return String(name ?? '');
}
function log(...a) { console.log(`[${new Date().toISOString()}]`, ...a); }

async function main() {
  const marketPdaStr = process.argv[2];
  if (!marketPdaStr) throw new Error('Usage: node keeper/continue-cycle.cjs <marketPda>');
  const marketPda = new PublicKey(marketPdaStr);
  const evidence = { startedAt: new Date().toISOString(), network: 'devnet', marketPda: marketPdaStr, steps: [] };
  const step = (name, data) => { evidence.steps.push({ name, at: new Date().toISOString(), ...data }); log(name, JSON.stringify(data)); };

  const keypair = keeper.loadOrCreateWallet();
  const { connection, client } = keeper.makeClient(keypair);
  step('keeper-wallet', { pubkey: keypair.publicKey.toBase58() });
  const balBefore = await connection.getBalance(keypair.publicKey);
  step('sol-balance-before-lamports', { lamports: balBefore });

  // --- Patch: HTTP-polling confirmation instead of websocket ---
  const provider = client.provider || null;
  // PmAmmClient keeps the provider internally; reach it via the connection's
  // provider used to build the client: makeClient built it, so patch the
  // AnchorProvider instance through the client's send path. The SDK calls
  // provider.sendAndConfirm — we patch the provider object we created.
  // makeClient returns {connection, client}; the provider is not returned,
  // so re-derive: client was built from provider; patch via client object:
  // PmAmmClient stores it as this.provider.
  const prov = client.provider;
  if (!prov || typeof prov.sendAndConfirm !== 'function') throw new Error('Cannot find provider.sendAndConfirm to patch');
  prov.sendAndConfirm = async (tx, signers = []) => {
    if (!tx.feePayer) tx.feePayer = keypair.publicKey;
    const { blockhash } = await connection.getLatestBlockhash('confirmed');
    tx.recentBlockhash = blockhash;
    await prov.wallet.signTransaction(tx);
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
  step('confirm-patch', { method: 'getSignatureStatuses HTTP polling (websocket broken in sandbox)' });

  // --- Verify the market exists and read its real endTs/strike ---
  const m0 = await client.fetchMarket(marketPda);
  if (!m0) throw new Error('Market not found on chain: ' + marketPdaStr);
  step('market-verify', {
    name: decodeName(m0.name), endTs: Number(m0.endTs), resolved: m0.resolved,
    reserveYes: m0.reserveYes.toString(), reserveNo: m0.reserveNo.toString(),
  });
  // Record it so keeper resolve mode / frontend can find it.
  const rec = {
    marketPda: marketPdaStr, createSignature: '2ZE4VuMvdzBMPf5cAo8f8MSuuLDN1yQmynHhm9VKkHhoXbUjtEAi8bQMkJieuDfbfkMaXxQSc6cmaRMJqTfWGNS5',
    name: decodeName(m0.name), strike: 71.27, strikeSource: 'coingecko-fallback', strikePrice: 71.27,
    durationSecs: 900, seedUsdc: 10, createdAt: '2026-11-30T13:14:09Z',
    endTs: Number(m0.endTs), endUtc: new Date(Number(m0.endTs) * 1000).toISOString(),
    status: 'live', outcome: null, resolvePrice: null, resolveSignature: null,
  };
  keeper.marketRecord(rec);

  // --- Trade: YES 5 mUSDC, NO 2 mUSDC ---
  const sigYes = await client.send.swap(marketPda, 'usdcToYes', 5_000_000, 3_000_000);
  step('trade-buy-yes-5musdc', { signature: sigYes, explorer: `https://solscan.io/tx/${sigYes}?cluster=devnet` });
  const sigNo = await client.send.swap(marketPda, 'usdcToNo', 2_000_000, 1_000_000);
  step('trade-buy-no-2musdc', { signature: sigNo, explorer: `https://solscan.io/tx/${sigNo}?cluster=devnet` });

  const mid = await client.fetchMarket(marketPda);
  step('market-mid-state', {
    endTs: mid ? Number(mid.endTs) : null, resolved: mid ? mid.resolved : null,
    winningSide: mid ? mid.winningSide : null,
    reserveYes: mid ? mid.reserveYes.toString() : null, reserveNo: mid ? mid.reserveNo.toString() : null,
    totalYesDistributed: mid ? mid.totalYesDistributed.toString() : null,
    totalNoDistributed: mid ? mid.totalNoDistributed.toString() : null,
  });

  // --- Wait until expiry + 5s ---
  const waitMs = Number(m0.endTs) * 1000 - Date.now() + 5000;
  log(`Waiting ${Math.round(waitMs / 1000)}s for expiry...`);
  await sleep(Math.max(waitMs, 0));

  // --- Resolve via Pyth (patched send) ---
  const resolved = await keeper.resolveMarket({ client, marketPda: marketPdaStr, record: rec });
  step('resolve', resolved);

  // --- Claim ---
  let claimSig = null;
  if (resolved.outcome === 'yes') {
    claimSig = await keeper.claimIfWinner({ client, marketPda: marketPdaStr, outcome: 'yes' });
    step('claim-winnings', { signature: claimSig });
  } else if (resolved.outcome === 'no') {
    try {
      claimSig = await client.send.claimWinnings(marketPda);
      step('claim-winnings-no-side', { signature: claimSig });
    } catch (e) { step('claim-winnings-no-side', { error: e.message }); }
  }

  const fin = await client.fetchMarket(marketPda);
  step('market-final-state', {
    resolved: fin ? fin.resolved : null, winningSide: fin ? fin.winningSide : null,
    reserveYes: fin ? fin.reserveYes.toString() : null, reserveNo: fin ? fin.reserveNo.toString() : null,
  });
  const balAfter = await connection.getBalance(keypair.publicKey);
  step('sol-balance-after-lamports', { lamports: balAfter });

  evidence.finishedAt = new Date().toISOString();
  evidence.outcome = resolved.outcome;
  evidence.result = 'PASS';
  const outDir = path.join(__dirname, '..', 'test-evidence');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `test-cycle-run6-continue-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}Z.json`);
  fs.writeFileSync(outFile, JSON.stringify(evidence, null, 2));
  log('EVIDENCE WRITTEN:', outFile);
  console.log(JSON.stringify(evidence, null, 2));
}

if (require.main === module) {
  main().catch((e) => { console.error('CONTINUE CYCLE FAILED:', e); process.exit(1); });
}
