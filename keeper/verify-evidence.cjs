// Verify a test-cycle evidence JSON: check every signature on-chain via
// getSignatureStatuses (searchTransactionHistory) and print a compact summary.
// Usage: node keeper/verify-evidence.cjs test-evidence/test-cycle-<ts>.json
const fs = require('fs');
const { Connection } = require('@solana/web3.js');

async function main() {
  const file = process.argv[2];
  const ev = JSON.parse(fs.readFileSync(file, 'utf8'));
  const sigs = [];
  let create = null, resolve = null, claimSig = null, mid = null, fin = null;
  for (const s of ev.steps) {
    if (s.createSignature) { create = s; sigs.push(['create', s.createSignature]); }
    if (s.name === 'trade-buy-yes-5musdc' && s.signature) sigs.push(['buy-yes', s.signature]);
    if (s.name === 'trade-buy-no-2musdc' && s.signature) sigs.push(['buy-no', s.signature]);
    if (s.name === 'resolve' && s.resolveSignature) { resolve = s; sigs.push(['resolve', s.resolveSignature]); }
    if ((s.name === 'claim-winnings' || s.name === 'claim-winnings-no-side') && s.signature) { claimSig = s.signature; sigs.push(['claim', s.signature]); }
    if (s.name === 'market-mid-state') mid = s;
    if (s.name === 'market-final-state') fin = s;
  }
  const c = new Connection('https://api.devnet.solana.com', 'confirmed');
  const res = await c.getSignatureStatuses(sigs.map((x) => x[1]), { searchTransactionHistory: true });
  let allOk = true;
  const checks = sigs.map(([name, sig], i) => {
    const st = res.value[i];
    const ok = !!st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') && !st.err;
    if (!ok) allOk = false;
    return { name, signature: sig, status: st ? st.confirmationStatus : 'NOT FOUND', err: st ? st.err : null, ok };
  });
  const summary = {
    file,
    marketPda: ev.marketPda,
    marketName: create ? create.name : null,
    strike: create ? create.strike : null,
    strikeSource: create ? create.strikeSource : null,
    close: resolve ? resolve.resolvePrice : null,
    closeSource: resolve ? resolve.resolveSource : null,
    outcome: ev.outcome,
    result: ev.result,
    seedUsdc: create ? create.seedUsdc : null,
    midState: mid ? { totalYesDistributed: mid.totalYesDistributed, totalNoDistributed: mid.totalNoDistributed } : null,
    finalState: fin ? { resolved: fin.resolved, winningSide: fin.winningSide } : null,
    claimSignature: claimSig,
    checks,
    allSignaturesOk: allOk,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!allOk) process.exit(2);
}

main().catch((e) => { console.error('VERIFY ERROR:', e); process.exit(1); });
