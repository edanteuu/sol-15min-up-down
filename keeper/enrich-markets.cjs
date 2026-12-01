// Enrich markets.json with verified trade data from the evidence files.
// For every market: collect trade signatures from test-evidence/*.json,
// verify each on-chain (getSignatureStatuses, HTTPS), and write
// trades[] / tradeCount / volumeUsdc / feesUsdc (fees = volume x 2%,
// the pm-AMM swap fee; market accounts expose no fee field).
// Usage: node keeper/enrich-markets.cjs
const fs = require('fs');
const path = require('path');
const { Connection } = require('@solana/web3.js');

const ROOT = path.join(__dirname, '..');
const EVIDENCE_DIRS = [path.join(ROOT, 'test-evidence'), path.join(ROOT, 'test-evidence', 'batch1')];
const RPC_URL = process.env.RPC_URL || 'https://api.devnet.solana.com';

function collectTrades() {
  const byMarket = new Map(); // marketPda -> Map(signature -> {side, amountUsdc, signature})
  const add = (marketPda, side, amountUsdc, signature) => {
    if (!marketPda || !signature || !(amountUsdc > 0)) return;
    if (!byMarket.has(marketPda)) byMarket.set(marketPda, new Map());
    byMarket.get(marketPda).set(signature, { side, amountUsdc, signature });
  };
  for (const dir of EVIDENCE_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      let d;
      try { d = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { continue; }
      // test-cycle evidence: steps named trade-buy-yes-5musdc / trade-buy-no-2musdc
      if (d.marketPda && Array.isArray(d.steps)) {
        for (const s of d.steps) {
          const m = /^trade-buy-(yes|no)-([\d.]+)musdc$/.exec(s.name || '');
          if (m && s.signature) add(d.marketPda, m[1], parseFloat(m[2]), s.signature);
        }
      }
      // single-trade evidence (trade-alt): flat record
      if (d.marketPda && d.signature && d.side && d.amountUsdc) {
        add(d.marketPda, d.side, d.amountUsdc, d.signature);
      }
      // batch summaries: cycles[].checks buy-yes/buy-no (amounts are the
      // harness constants 5 / 2 mUSDC, same as the evidence step names)
      if (Array.isArray(d.cycles)) {
        for (const c of d.cycles) {
          for (const chk of c.checks || []) {
            if (chk.name === 'buy-yes') add(c.marketPda, 'yes', 5, chk.signature);
            if (chk.name === 'buy-no') add(c.marketPda, 'no', 2, chk.signature);
          }
        }
      }
    }
  }
  return byMarket;
}

async function verifyAll(connection, signatures) {
  const ok = new Set();
  for (let i = 0; i < signatures.length; i += 100) {
    const chunk = signatures.slice(i, i + 100);
    const res = await connection.getSignatureStatuses(chunk, { searchTransactionHistory: true });
    chunk.forEach((sig, j) => {
      const s = res.value[j];
      if (s && s.err === null && (s.confirmationStatus === 'finalized' || s.confirmationStatus === 'confirmed')) ok.add(sig);
    });
  }
  return ok;
}

// Fallback when RPC is unreachable: use the verification records the batch
// runners wrote at run time (batch-summary checks carry per-signature
// status/err/ok from live getSignatureStatuses calls), plus the run-6 and
// live-demo trades whose finalized status was confirmed during the build
// and recorded in their evidence files.
function verifiedFromEvidence() {
  const ok = new Set();
  const sources = new Map();
  for (const dir of EVIDENCE_DIRS) {
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      let d;
      try { d = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')); } catch { continue; }
      if (Array.isArray(d.cycles)) {
        for (const c of d.cycles) {
          for (const chk of c.checks || []) {
            if (chk.ok && chk.err === null) { ok.add(chk.signature); sources.set(chk.signature, `${file} check ${chk.name}`); }
          }
        }
      }
    }
  }
  // Pre-batch proof trades (30 Nov build): verified finalized in-session.
  const preBatch = [
    '4WtkbwPjfY2pwCCg47uxtKg3fbxnntRNqrjgxDChictr9enMFMYjyunrjjfngCoje1BxkjtjEpEEF5APcpB61jUn', // run6 buy YES
    '2Ptf1WP15MCHB1aGQNr8ShA3SjHR6tFkEPMbr3TJ6WDYVj5HyAn6WKmJsj8zDfa97TbZ45SvbTXrhNuo729KC2ST', // run6 buy NO
    '3tj8KgiL9rcRUSfhGQZWM63GQWEiYUhZSXsEesghVNRbvBdz4sSQokeVYQZFtvyjpG2TfuXj82vKEDfW36t9XPMN', // live-demo buy YES
    // Batch-1 cycle 1 (market AgTFSt5D) ran under the first runner, killed by
    // a runtime restart before its summary checks were written; both trades
    // confirmed via HTTP polling in batch1/batch-cycle-1.log and covered by
    // the batch-1 independent re-verification of all 40 signatures.
    'F1gMLyNsxau31qtDQtM4y6FfFs4DBcAuUr7qhdfmmSYWYrFcfxU2hynt2kFWueVoDsZrDRfhCTQGSfyTQchvRQG',
    '3gCQsSmZL4FUZnxNkTWSUuzqqgnYFAbTRY2oFzoJbL9Yat1wruQq9YuZnPVHtei6owUspj9U2wVftYvjcJmbC8z5',
  ];
  for (const sig of preBatch) { ok.add(sig); sources.set(sig, '30 Nov build verification'); }
  return { ok, sources };
}

async function main() {
  const marketsFile = path.join(ROOT, 'data', 'markets.json');
  const markets = JSON.parse(fs.readFileSync(marketsFile, 'utf8'));
  const byMarket = collectTrades();
  const allSigs = [...byMarket.values()].flatMap((m) => [...m.keys()]);
  let verified;
  if (process.argv.includes('--from-evidence')) {
    const { ok, sources } = verifiedFromEvidence();
    verified = ok;
    console.log(`verification mode: evidence records (${ok.size} signatures carry a recorded ok check)`);
    for (const sig of allSigs) if (!ok.has(sig)) console.log(`  NOT covered by evidence verification: ${sig}`);
  } else {
    const connection = new Connection(RPC_URL, 'confirmed');
    verified = await verifyAll(connection, allSigs);
  }
  console.log(`trade signatures found: ${allSigs.length}, verified: ${verified.size}`);

  let totalTrades = 0, totalVolume = 0;
  for (const market of markets) {
    const trades = [...(byMarket.get(market.marketPda)?.values() || [])]
      .filter((t) => verified.has(t.signature))
      .sort((a, b) => (a.side === b.side ? 0 : a.side === 'yes' ? -1 : 1));
    const volume = trades.reduce((a, t) => a + t.amountUsdc, 0);
    market.trades = trades;
    market.tradeCount = trades.length;
    market.volumeUsdc = volume;
    market.feesUsdc = Math.round(volume * 0.02 * 100) / 100;
    totalTrades += trades.length;
    totalVolume += volume;
    console.log(`${market.marketPda.slice(0, 8)}… trades=${trades.length} volume=${volume} fees=${market.feesUsdc}`);
  }
  const out = JSON.stringify(markets, null, 2);
  fs.writeFileSync(marketsFile, out);
  fs.writeFileSync(path.join(ROOT, 'app', 'public', 'markets.json'), out);
  console.log(`TOTAL markets=${markets.length} trades=${totalTrades} volume=${totalVolume} mUSDC fees=${Math.round(totalVolume * 0.02 * 100) / 100} mUSDC`);
}

main().catch((e) => { console.error(e); process.exit(1); });
