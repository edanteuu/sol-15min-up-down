// Dry-run: build (but do NOT send) the createMarket instruction and verify it
// serializes correctly. Used while devnet SOL is unavailable — proves the SDK
// call shape, PDAs and args are right without spending fees.
// Usage: node keeper/dry-run.cjs
const fs = require('fs');
const { Connection, Keypair, PublicKey, Transaction } = require('@solana/web3.js');
const { AnchorProvider, Wallet } = require('@anchor-lang/core');
const { PmAmmClient, randomU48 } = require('@pm-amm/sdk');
const { getSolPrice } = require('./pyth.cjs');

async function main() {
  const secret = JSON.parse(fs.readFileSync(__dirname + '/devnet-wallet2.json', 'utf8'));
  const keypair = Keypair.fromSecretKey(Uint8Array.from(secret));
  const connection = new Connection('https://api.devnet.solana.com', 'confirmed');
  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: 'confirmed' });
  const PROGRAM_ID = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
  const USDC_MINT = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);

  const price = await getSolPrice();
  const strike = Math.round(price.price * 100) / 100;
  const endTs = Math.floor(Date.now() / 1000) + 900;
  const name = `Will SOL be above $${strike} at ${new Date(endTs * 1000).toISOString().slice(11, 16)} UTC?`;
  const marketId = randomU48();
  console.log('strike:', strike, 'from', price.source, '| name:', name, '| marketId:', marketId.toString());

  const marketPda = client.marketPda(marketId);
  console.log('marketPda:', marketPda.toBase58());
  console.log('yesMint:', client.yesMint(marketPda).toBase58());
  console.log('noMint:', client.noMint(marketPda).toBase58());
  console.log('marketVault:', client.marketVault(marketPda).toBase58());

  const ix = await client.ix.initializeMarket({
    authority: keypair.publicKey, marketId, endTs, name, initialPriceBps: 5000,
  });
  console.log('initializeMarket ix built: program', ix.programId.toBase58(), 'keys:', ix.keys.length, 'data bytes:', ix.data.length);

  const { blockhash } = await connection.getLatestBlockhash('confirmed');
  const tx = new Transaction({ feePayer: keypair.publicKey, recentBlockhash: blockhash }).add(ix);
  const serialized = tx.serialize({ requireAllSignatures: false });
  console.log('DRY-RUN PASS: transaction serializes, bytes:', serialized.length);
  console.log('NOTE: not sent — wallet has 0 devnet SOL (pm-AMM faucet SOL reserve empty; see BRIEF.md).');
}

if (require.main === module) {
  main().catch((e) => { console.error('DRY-RUN FAILED:', e); process.exit(1); });
}
