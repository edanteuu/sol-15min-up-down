// Batch runner v2: run test-cycle.cjs sequentially until TARGET markets are
// created AND resolved. Loads/continues test-evidence/batch-summary.json so a
// restarted run resumes where the last one stopped. Recovers half-finished
// markets (resolve + claim, with retries) and sweeps for orphaned live
// markets before each attempt, so no created market is left unresolved.
// Verifies every signature on-chain via getSignatureStatuses.
// Usage: node keeper/run-batch.cjs [targetTotal]
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL } = require('@solana/web3.js');
const keeper = require('./keeper.cjs');

const ROOT = path.join(__dirname, '..');
const EV_DIR = path.join(ROOT, 'test-evidence');
const SUMMARY_FILE = path.join(EV_DIR, 'batch-summary.json');
const TARGET = Number(process.argv[2] || 8);
const MAX_ATTEMPTS = 20;
const ALT_WALLET = 'FuHcP4gqjRSddZxXRSYdYB2yspezfwZpP7nZiy9Se9er';

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function nowIso() { return new Date().toISOString(); }
function plog(...a) {
  const line = `[${nowIso()}] ${a.join(' ')}`;
  console.log(line);
  fs.appendFileSync(path.join(EV_DIR, 'batch-progress.log'), line + '\n');
}

function runNode(script, args, logFile) {
  return new Promise((resolve) => {
    const out = fs.createWriteStream(logFile, { flags: 'a' });
    const child = spawn('node', [script, ...args], { cwd: ROOT });
    child.stdout.pipe(out);
    child.stderr.pipe(out);
    child.on('error', (e) => { out.end(); resolve({ code: -1, error: e.message }); });
    child.on('close', (code) => { out.end(); resolve({ code }); });
  });
}

async function verifySigs(connection, sigs) {
  const clean = sigs.filter((x) => x[1]);
  const res = await connection.getSignatureStatuses(clean.map((x) => x[1]), { searchTransactionHistory: true });
  return clean.map(([name, sig], i) => {
    const st = res.value[i];
    const ok = !!st && (st.confirmationStatus === 'confirmed' || st.confirmationStatus === 'finalized') && !st.err;
    return { name, signature: sig, status: st ? st.confirmationStatus : 'NOT FOUND', err: st ? st.err : null, ok };
  });
}

function parseEvidence(ev) {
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
  return { sigs, create, resolve, claimSig, mid, fin };
}

function newestEvidenceSince(tsMs) {
  const files = fs.readdirSync(EV_DIR)
    .filter((f) => /^test-cycle-2026.*\.json$/.test(f))
    .map((f) => ({ f, mtime: fs.statSync(path.join(EV_DIR, f)).mtimeMs }))
    .filter((x) => x.mtime >= tsMs - 5000)
    .sort((a, b) => b.mtime - a.mtime);
  return files.length ? path.join(EV_DIR, files[0].f) : null;
}

function parseAttemptLog(logFile) {
  const text = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8') : '';
  const pdaMatch = text.match(/Market created: ([1-9A-HJ-NP-Za-km-z]{32,44}) sig: ([1-9A-HJ-NP-Za-km-z]{64,88})/);
  const endMatch = text.match(/"endTs":(\d+)/);
  const yesMatch = text.match(/trade-buy-yes-5musdc \{"signature":"([^"]+)"/);
  const noMatch = text.match(/trade-buy-no-2musdc \{"signature":"([^"]+)"/);
  const strikeMatch = text.match(/"strike":([\d.]+)/);
  return {
    marketPda: pdaMatch ? pdaMatch[1] : null,
    createSignature: pdaMatch ? pdaMatch[2] : null,
    endTs: endMatch ? Number(endMatch[1]) : null,
    buyYesSignature: yesMatch ? yesMatch[1] : null,
    buyNoSignature: noMatch ? noMatch[1] : null,
    strike: strikeMatch ? Number(strikeMatch[1]) : null,
  };
}

function tradeSigsFromLogs(marketPda) {
  const files = fs.readdirSync(EV_DIR).filter((f) => /^batch-attempt-\d+\.log$/.test(f) || /^batch-cycle-\d+\.log$/.test(f));
  for (const f of files) {
    const text = fs.readFileSync(path.join(EV_DIR, f), 'utf8');
    if (!text.includes(marketPda)) continue;
    const yes = text.match(/trade-buy-yes-5musdc \{"signature":"([^"]+)"/);
    const no = text.match(/trade-buy-no-2musdc \{"signature":"([^"]+)"/);
    const create = text.match(/Market created: [1-9A-HJ-NP-Za-km-z]+ sig: ([1-9A-HJ-NP-Za-km-z]+)/);
    return { createSignature: create ? create[1] : null, buyYesSignature: yes ? yes[1] : null, buyNoSignature: no ? no[1] : null };
  }
  return { createSignature: null, buyYesSignature: null, buyNoSignature: null };
}

function settlementFor(marketPda) {
  const f = path.join(ROOT, 'data', 'settlements.jsonl');
  if (!fs.existsSync(f)) return null;
  const lines = fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { const e = JSON.parse(lines[i]); if (e.marketPda === marketPda) return e; } catch {}
  }
  return null;
}

function marketRecordFor(marketPda) {
  const f = path.join(ROOT, 'data', 'markets.json');
  if (!fs.existsSync(f)) return null;
  const list = JSON.parse(fs.readFileSync(f, 'utf8'));
  return list.find((m) => m.marketPda === marketPda) || null;
}

async function resolveWithRetries(client, marketPda, logFile) {
  for (let i = 1; i <= 6; i++) {
    const market = await client.fetchMarket(new PublicKey(marketPda)).catch(() => null);
    if (market && market.resolved) return true;
    const r = await runNode('keeper/keeper.cjs', ['resolve', marketPda], logFile);
    plog(`Resolve attempt ${i} for ${marketPda}: exit ${r.code}`);
    const after = await client.fetchMarket(new PublicKey(marketPda)).catch(() => null);
    if (after && after.resolved) return true;
    if (i < 6) { plog('Resolve not landed yet — waiting 60s before retry'); await sleep(60000); }
  }
  return false;
}

async function finishMarket(connection, client, marketPda, logFile) {
  // Resolve (with retries) + claim + verify. Returns a cycle record or null.
  const rec0 = marketRecordFor(marketPda);
  const endTs = rec0 ? rec0.endTs : null;
  let market = await client.fetchMarket(new PublicKey(marketPda)).catch(() => null);
  if (!market) { plog(`finishMarket: ${marketPda} not found on-chain`); return null; }
  if (!market.resolved) {
    const waitMs = endTs ? endTs * 1000 - Date.now() + 10000 : 0;
    if (waitMs > 0) { plog(`finishMarket: waiting ${Math.round(waitMs / 1000)}s for expiry of ${marketPda}`); await sleep(waitMs); }
    const ok = await resolveWithRetries(client, marketPda, logFile);
    if (!ok) { plog(`finishMarket: could not resolve ${marketPda}`); return null; }
    market = await client.fetchMarket(new PublicKey(marketPda));
  }
  const settle = settlementFor(marketPda);
  const outcome = settle ? settle.outcome : (Number(market.winningSide) === 1 ? 'yes' : 'no');
  let claimSig = null;
  const rec1 = marketRecordFor(marketPda);
  if (rec1 && rec1.claimSignature) claimSig = rec1.claimSignature;
  if (!claimSig) {
    await runNode('keeper/claim.cjs', [marketPda], logFile);
    const text = fs.readFileSync(logFile, 'utf8');
    const m = text.match(/CLAIM_SIGNATURE: ([1-9A-HJ-NP-Za-km-z]{64,88})/g);
    if (m) claimSig = m[m.length - 1].split(': ')[1];
    const rec2 = marketRecordFor(marketPda);
    if (!claimSig && rec2 && rec2.claimSignature) claimSig = rec2.claimSignature;
  }
  const trades = tradeSigsFromLogs(marketPda);
  const sigs = [
    ['create', (rec1 && rec1.createSignature) || trades.createSignature],
    ['buy-yes', trades.buyYesSignature],
    ['buy-no', trades.buyNoSignature],
    ['resolve', settle ? settle.resolveSignature : null],
    ['claim', claimSig],
  ];
  const checks = await verifySigs(connection, sigs);
  return {
    recovered: true, marketPda,
    strike: settle ? settle.strike : (rec0 ? rec0.strike : null),
    close: settle ? settle.resolvePrice : null,
    closeSource: settle ? settle.resolveSource : null,
    outcome, claimSignature: claimSig, checks,
    allSignaturesOk: checks.every((c) => c.ok),
  };
}

async function sweepOrphans(connection, client, summary, countedPdas) {
  const f = path.join(ROOT, 'data', 'markets.json');
  if (!fs.existsSync(f)) return;
  const list = JSON.parse(fs.readFileSync(f, 'utf8'));
  const nowSec = Math.floor(Date.now() / 1000);
  for (const m of list) {
    if (m.status !== 'live' || countedPdas.has(m.marketPda)) continue;
    if (m.endTs && m.endTs > nowSec) continue; // not expired yet
    plog(`Sweep: finishing orphaned market ${m.marketPda}`);
    const rec = await finishMarket(connection, client, m.marketPda, path.join(EV_DIR, 'batch-sweep.log'));
    if (rec && rec.allSignaturesOk) {
      countedPdas.add(m.marketPda);
      summary.cycles.push({ attempt: 'sweep', ...rec });
      summary.completed = countedPdas.size;
      plog(`Sweep: ${m.marketPda} resolved+verified (${summary.completed}/${TARGET}) outcome=${rec.outcome}`);
      saveSummary(summary);
    } else {
      plog(`Sweep: ${m.marketPda} still incomplete`);
    }
  }
}

async function maybeTopUpAlt(connection, keeperKeypair) {
  const altPk = new PublicKey(ALT_WALLET);
  const bal = await connection.getBalance(altPk);
  plog(`Alt wallet SOL balance: ${bal / LAMPORTS_PER_SOL}`);
  if (bal >= 10_000_000) return null;
  plog('Alt SOL below 0.01 — topping up 0.05 SOL from keeper.');
  const { blockhash } = await connection.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: keeperKeypair.publicKey, recentBlockhash: blockhash })
    .add(SystemProgram.transfer({ fromPubkey: keeperKeypair.publicKey, toPubkey: altPk, lamports: 50_000_000 }));
  tx.sign(keeperKeypair);
  const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
  for (let i = 0; i < 60; i++) {
    const res = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true });
    const s = res.value[0];
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) {
      if (s.err) throw new Error('Top-up failed on-chain: ' + JSON.stringify(s.err));
      plog('Alt top-up confirmed:', sig);
      return sig;
    }
    await sleep(2000);
  }
  throw new Error('Alt top-up confirmation timed out: ' + sig);
}

function saveSummary(summary) {
  summary.updatedAt = nowIso();
  fs.writeFileSync(SUMMARY_FILE, JSON.stringify(summary, null, 2));
}

async function main() {
  fs.mkdirSync(EV_DIR, { recursive: true });
  const keeperKeypair = keeper.loadOrCreateWallet();
  const { connection, client } = keeper.makeClient(keeperKeypair);

  let summary;
  if (fs.existsSync(SUMMARY_FILE)) {
    summary = JSON.parse(fs.readFileSync(SUMMARY_FILE, 'utf8'));
    plog(`Resuming batch summary: completed=${summary.completed}, attempts so far=${summary.attempts.length}`);
  } else {
    summary = { startedAt: nowIso(), target: TARGET, cycles: [], attempts: [], completed: 0 };
  }
  summary.target = TARGET;
  const countedPdas = new Set(summary.cycles.filter((c) => c.marketPda && c.allSignaturesOk).map((c) => c.marketPda));
  // Cycle 1 (pre-batch) is counted via summary.completed seed; keep countedPdas in sync:
  if (summary.completed > countedPdas.size) {
    // Seed PDAs recorded in summary.seedPdas (set when resuming manually).
    for (const p of summary.seedPdas || []) countedPdas.add(p);
  }
  summary.completed = Math.max(summary.completed, countedPdas.size);
  plog(`Batch (re)start: target=${TARGET}, completed=${summary.completed}, countedPdas=${[...countedPdas].join(',')}`);

  await sweepOrphans(connection, client, summary, countedPdas);

  let attempt = summary.attempts.length;
  while (summary.completed < TARGET && attempt < MAX_ATTEMPTS) {
    attempt++;
    const attemptStart = Date.now();
    const logFile = path.join(EV_DIR, `batch-attempt-${attempt}.log`);
    plog(`Attempt ${attempt}: starting test-cycle (completed ${summary.completed}/${TARGET})`);
    const { code } = await runNode('keeper/test-cycle.cjs', [], logFile);
    plog(`Attempt ${attempt}: test-cycle exit code ${code}`);
    summary.attempts.push({ attempt, exitCode: code, logFile: path.basename(logFile), at: nowIso() });

    const evFile = newestEvidenceSince(attemptStart);
    let cycleRec = null;
    if (code === 0 && evFile) {
      const ev = JSON.parse(fs.readFileSync(evFile, 'utf8'));
      const { sigs, create, resolve, claimSig, mid, fin } = parseEvidence(ev);
      const checks = await verifySigs(connection, sigs);
      cycleRec = {
        attempt, evidenceFile: path.basename(evFile), marketPda: ev.marketPda,
        marketName: create ? create.name : null, strike: create ? create.strike : null,
        strikeSource: create ? create.strikeSource : null,
        close: resolve ? resolve.resolvePrice : null, closeSource: resolve ? resolve.resolveSource : null,
        outcome: ev.outcome, result: ev.result, seedUsdc: create ? create.seedUsdc : null,
        midState: mid ? { totalYesDistributed: mid.totalYesDistributed, totalNoDistributed: mid.totalNoDistributed } : null,
        finalState: fin ? { resolved: fin.resolved, winningSide: fin.winningSide } : null,
        claimSignature: claimSig, checks, allSignaturesOk: checks.every((c) => c.ok),
      };
      if (ev.result === 'PASS' && cycleRec.allSignaturesOk && fin && fin.resolved) {
        countedPdas.add(ev.marketPda);
        summary.completed = countedPdas.size;
        plog(`Attempt ${attempt}: PASS verified (${summary.completed}/${TARGET}) market=${ev.marketPda} outcome=${ev.outcome}`);
      } else {
        plog(`Attempt ${attempt}: evidence present but not fully verified — falling through to finishMarket`);
        cycleRec = null;
      }
    }
    if (!cycleRec) {
      const parsed = parseAttemptLog(logFile);
      if (parsed.marketPda) {
        try {
          const rec = await finishMarket(connection, client, parsed.marketPda, logFile);
          if (rec && rec.allSignaturesOk) {
            countedPdas.add(parsed.marketPda);
            summary.completed = countedPdas.size;
            cycleRec = { attempt, ...rec };
            plog(`Attempt ${attempt}: recovered + verified (${summary.completed}/${TARGET}) market=${parsed.marketPda} outcome=${rec.outcome}`);
          } else {
            plog(`Attempt ${attempt}: recovery incomplete for ${parsed.marketPda} (will sweep later)`);
            cycleRec = { attempt, marketPda: parsed.marketPda, recovered: false, note: 'recovery incomplete' };
          }
        } catch (e) {
          plog(`Attempt ${attempt}: recovery error: ${e.message}`);
          cycleRec = { attempt, marketPda: parsed.marketPda, recovered: false, note: e.message };
        }
      } else {
        plog(`Attempt ${attempt}: no market created (create never landed) — moving on`);
        cycleRec = { attempt, marketPda: null, note: 'create never landed' };
      }
    }
    summary.cycles.push(cycleRec);
    saveSummary(summary);
    try { await maybeTopUpAlt(connection, keeperKeypair); } catch (e) { plog('Alt top-up check error:', e.message); }
    await sweepOrphans(connection, client, summary, countedPdas);
    if (summary.completed < TARGET) await sleep(5000);
  }

  await sweepOrphans(connection, client, summary, countedPdas);
  summary.finishedAt = nowIso();
  saveSummary(summary);
  plog(`Batch finished: completed=${summary.completed}/${TARGET}`);
  console.log(JSON.stringify(summary, null, 2));
  if (summary.completed < TARGET) process.exit(3);
}

main().catch((e) => { plog('BATCH ERROR:', e.message); console.error(e); process.exit(1); });
