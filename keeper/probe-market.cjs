const { PublicKey } = require('@solana/web3.js');
const keeper = require('./keeper.cjs');
(async () => {
  const kp = keeper.loadOrCreateWallet();
  const { client } = keeper.makeClient(kp);
  const cands = [
    '6bLpa4j8bT4TXuvGkFr7AYfTfXk23AWPiN58SiBUm7Kf',
    '6sjxTGm3Z1JcJQy8ugE1ZcHQfXp8VjNNdoBEkFQoL335',
    '6UjuVwTQu9vTDxiZJTKpL4PJ2Q6xH6tbbdCMtYi4YVhs',
    '8nL6W9X1rCnF3QGW2otJU9Rxt7ABoo1W3pcBXwB7ho5N',
    'D5g6B151i4mqGopDC2338oEGt3AULprrrSBzQXXDAUA9',
    'FNr2iyScdc76iw4KraPCaycv5LbyuHXVciqNtP9fL87d',
    'G9N495pSyWXXn2w1LhKTDHJNhRFoyE9SaGJ82PmDmMz2',
  ];
  for (const c of cands) {
    try {
      const m = await client.fetchMarket(new PublicKey(c));
      console.log(c, m ? `MARKET name=${m.name} endTs=${m.endTs} resolved=${m.resolved}` : 'null');
    } catch (e) { console.log(c, 'ERR', e.message); }
  }
  process.exit(0);
})();
