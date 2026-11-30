// SOL/USD price for the keeper (off-chain, keeper-side only).
// Order: Pyth Hermes (v2 updates, then v1) -> Jupiter price API -> CoinGecko.
// In this sandbox Hermes returns 401, so the live fallback is CoinGecko;
// the source actually used is always recorded in the settlement log, and
// the rule is fixed (price > strike at expiry, from that named source),
// so anyone can re-check the resolution. Production should prefer Pyth;
// see BRIEF.md "Known limitations".
const SOL_USD_FEED = '0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed03b6fb7804e12cbe47aee';
const SOL_MINT = 'So11111111111111111111111111111111111111112';

async function fetchHermesV2() {
  const url = `https://hermes.pyth.network/v2/updates/price/latest?ids%5B%5D=${SOL_USD_FEED.slice(2)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Hermes v2 HTTP ${res.status}`);
  const data = await res.json();
  const feed = data.parsed && data.parsed[0];
  if (!feed || !feed.price) throw new Error('Hermes v2: no SOL/USD feed in response');
  const price = Number(feed.price.price) * Math.pow(10, feed.price.expo);
  return { source: 'pyth-hermes-v2', price, publishTime: feed.price.publish_time, ageSec: Math.floor(Date.now() / 1000) - feed.price.publish_time };
}

async function fetchHermesV1() {
  const url = `https://hermes.pyth.network/api/latest_price_feeds?ids%5B%5D=${SOL_USD_FEED.slice(2)}`;
  const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Hermes v1 HTTP ${res.status}`);
  const data = await res.json();
  const feed = Array.isArray(data) ? data[0] : null;
  if (!feed || !feed.price) throw new Error('Hermes v1: no SOL/USD feed in response');
  const price = Number(feed.price.price) * Math.pow(10, feed.price.expo);
  return { source: 'pyth-hermes-v1', price, publishTime: feed.price.publish_time, ageSec: Math.floor(Date.now() / 1000) - feed.price.publish_time };
}

async function fetchJupiter() {
  const res = await fetch(`https://api.jup.ag/price/v2?ids=${SOL_MINT}`, { signal: AbortSignal.timeout(10000) });
  if (!res.ok) throw new Error(`Jupiter HTTP ${res.status}`);
  const data = await res.json();
  const entry = data.data && data.data[SOL_MINT];
  if (!entry || typeof entry.price !== 'number') throw new Error('Jupiter: no SOL price');
  return { source: 'jupiter-price-api', price: entry.price, publishTime: Math.floor(Date.now() / 1000), ageSec: 0 };
}

async function fetchCoinGecko() {
  const res = await fetch(
    'https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd',
    { signal: AbortSignal.timeout(10000) }
  );
  if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`);
  const data = await res.json();
  if (!data.solana || typeof data.solana.usd !== 'number') throw new Error('CoinGecko: no SOL price');
  return { source: 'coingecko-fallback', price: data.solana.usd, publishTime: Math.floor(Date.now() / 1000), ageSec: 0 };
}

async function getSolPrice() {
  const attempts = [fetchHermesV2, fetchHermesV1, fetchJupiter, fetchCoinGecko];
  let lastErr = null;
  for (const fn of attempts) {
    try {
      const r = await fn();
      if (typeof r.price === 'number' && r.price > 0) return r;
    } catch (e) { lastErr = e; console.warn('[price] source failed:', e.message); }
  }
  throw lastErr || new Error('All SOL price sources failed');
}

module.exports = { getSolPrice, SOL_USD_FEED };
