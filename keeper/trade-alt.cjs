// Stand-in for the in-browser burner trade, which the sandbox blocks
// (headless Chromium cannot reach any external HTTPS host here:
// ERR_TUNNEL_CONNECTION_FAILED via proxy, ERR_SSL_PROTOCOL_ERROR direct).
// Executes the IDENTICAL SDK call the app's "Buy YES" button makes
// (burner.client.send.swap(market, 'usdcToYes', 5_000_000, 3_000_000))
// from Node, using the alt test wallet (devnet-wallet2.json, FuHcP...),
// funded with 0.05 devnet SOL from the keeper for fees. Devnet only.
// Usage: node keeper/trade-alt.cjs <marketPda>
const fs = require('fs');
const path = require('path');
const { Connection, Keypair, PublicKey, SystemProgram, Transaction } = require('@solana/web3.js');
const { AnchorProvider, Wallet } = require('@anchor-lang/core');
const { PmAmmClient } = require('@pm-amm/sdk');
const keeper = require('./keeper.cjs');

const PROGRAM_ID = keeper.PROGRAM_ID;
const USDC_MINT = keeper.USDC_MINT;
const RPC_URL = keeper.RPC_URL;
const MARKET = process.argv[2];
if (!MARKET) throw new Error('Usage: node keeper/trade-alt.cjs <marketPda>');

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function log(...a) { console.log(`[${new Date().toISOString()}]`, ...a); }

async function pollSig(connection, sig, label) {
  const start = Date.now();
  while (Date.now() - start < 120000) {
    const res = await connection.getSignatureStatuses([sig], { searchTransactionHistory: true });
    const s = res.value[0];
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) {
      if (s.err) throw new Error(`${label} tx ${sig} failed on-chain: ${JSON.stringify(s.err)}`);
      log(`${label} confirmed (${s.confirmationStatus}):`, sig);
      return sig;
    }
    await sleep(2000);
  }
  throw new Error(`${label} polling timed out for ${sig}`);
}

async function main() {
  const altPath = path.join(__dirname, 'devnet-wallet2.json');
  const alt = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(altPath, 'utf8'))));
  const keeperKp = keeper.loadOrCreateWallet();
  const connection = new Connection(RPC_URL, 'confirmed');
  log('alt wallet:', alt.publicKey.toBase58());
  log('keeper wallet:', keeperKp.publicKey.toBase58());

  // mUSDC balance of alt wallet
  const atas = await connection.getParsedTokenAccountsByOwner(alt.publicKey, { mint: USDC_MINT });
  const musdc = atas.value.reduce((a, t) => a + Number(t.account.data.parsed.info.tokenAmount.amount), 0);
  log('alt mUSDC balance (raw 6dp):', musdc);

  // SOL for fees: alt has 0; fund 0.05 from keeper.
  let altSol = await connection.getBalance(alt.publicKey);
  log('alt SOL before:', altSol);
  if (altSol < 20_000_000) {
    const { blockhash } = await connection.getLatestBlockhash('confirmed');
    const tx = new Transaction().add(SystemProgram.transfer({
      fromPubkey: keeperKp.publicKey, toPubkey: alt.publicKey, lamports: 50_000_000,
    }));
    tx.feePayer = keeperKp.publicKey; tx.recentBlockhash = blockhash;
    tx.sign(keeperKp);
    const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    await pollSig(connection, sig, 'keeper->alt SOL fund');
    altSol = await connection.getBalance(alt.publicKey);
    log('alt SOL after funding:', altSol);
  }

  // Client with HTTP-polling confirmation (sandbox websocket is broken).
  const provider = new AnchorProvider(connection, new Wallet(alt), { commitment: 'confirmed' });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
  provider.sendAndConfirm = async (tx, signers = []) => {
    if (!tx.feePayer) tx.feePayer = alt.publicKey;
    const { blockhash } = await connection.getLatestBlockhash('confirmed');
    tx.recentBlockhash = blockhash;
    await provider.wallet.signTransaction(tx);
    if (signers.length) tx.partialSign(...signers);
    const sig = await connection.sendRawTransaction(tx.serialize(), { skipPreflight: false });
    log('sent, polling (HTTP):', sig);
    return pollSig(connection, sig, 'swap');
  };

  const marketPda = new PublicKey(MARKET);
  const before = await client.fetchMarket(marketPda);
  if (!before) throw new Error('Market not found: ' + MARKET);
  log('market before:', { endTs: Number(before.endTs), resolved: before.resolved, totalYes: before.totalYesDistributed.toString(), totalNo: before.totalNoDistributed.toString() });

  const sig = await client.send.swap(marketPda, 'usdcToYes', 5_000_000, 3_000_000);
  log('SWAP YES 5 mUSDC signature:', sig);

  const after = await client.fetchMarket(marketPda);
  log('market after:', { totalYes: after.totalYesDistributed.toString(), totalNo: after.totalNoDistributed.toString() });

  const evidence = {
    at: new Date().toISOString(), network: 'devnet', marketPda: MARKET,
    wallet: alt.publicKey.toBase58(), side: 'yes', amountUsdc: 5,
    signature: sig, explorer: `https://solscan.io/tx/${sig}?cluster=devnet`,
    totalYesBefore: before.totalYesDistributed.toString(), totalYesAfter: after.totalYesDistributed.toString(),
    totalNoBefore: before.totalNoDistributed.toString(), totalNoAfter: after.totalNoDistributed.toString(),
    note: 'Same SDK call as the app Buy YES button; executed from Node because headless Chromium cannot reach external HTTPS in this sandbox.',
  };
  const outDir = path.join(__dirname, '..', 'test-evidence');
  fs.mkdirSync(outDir, { recursive: true });
  const outFile = path.join(outDir, `frontend-trade-alt-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}Z.json`);
  fs.writeFileSync(outFile, JSON.stringify(evidence, null, 2));
  log('EVIDENCE WRITTEN:', outFile);
  console.log(JSON.stringify(evidence, null, 2));
}

if (require.main === module) {
  main().catch((e) => { console.error('TRADE-ALT FAILED:', e); process.exit(1); });
}
