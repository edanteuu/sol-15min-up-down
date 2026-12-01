// Claim winnings for a resolved market with the keeper wallet (either side).
// Usage: node keeper/claim.cjs <marketPda>
const { PublicKey } = require('@solana/web3.js');
const keeper = require('./keeper.cjs');

async function main() {
  const marketPda = process.argv[2];
  if (!marketPda) throw new Error('Usage: node keeper/claim.cjs <marketPda>');
  const keypair = keeper.loadOrCreateWallet();
  const { client } = keeper.makeClient(keypair);
  const market = await client.fetchMarket(new PublicKey(marketPda));
  if (!market) throw new Error('Market not found: ' + marketPda);
  if (!market.resolved) throw new Error('Market not resolved yet: ' + marketPda);
  console.log('Market resolved, winningSide =', market.winningSide);
  const sig = await client.send.claimWinnings(new PublicKey(marketPda));
  console.log('CLAIM_SIGNATURE:', sig);
  keeper.marketRecord({ marketPda, claimSignature: sig });
}

main().catch((e) => { console.error('CLAIM FAILED:', e.message); process.exit(1); });
