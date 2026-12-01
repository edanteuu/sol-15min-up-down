// Shared pm-AMM constants + read helpers for the SOL 15-Minute Up/Down app.
// Devnet only. The same program ID also runs on mainnet with real USDC —
// this app always passes the devnet mUSDC mint and a devnet RPC.
import { Connection, PublicKey } from '@solana/web3.js';
import { PmAmmClient } from '@pm-amm/sdk';

export const PROGRAM_ID = new PublicKey('GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y');
export const USDC_MINT = new PublicKey('3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ');
export const RPC_URL = 'https://api.devnet.solana.com';
export const FAUCET_URL = 'https://pm-amm-devnet.vercel.app/api/faucet';

export interface MarketRecord {
  marketId: number;
  marketPda: string;
  createSignature: string;
  name: string;
  strike: number;
  strikeSource: string;
  strikePrice: number;
  durationSecs: number;
  seedUsdc: number;
  createdAt: string;
  endTs: number;
  endUtc: string;
  status: 'live' | 'resolved';
  outcome: 'yes' | 'no' | null;
  resolvePrice: number | null;
  resolveSignature: string | null;
  resolvedAt?: string;
  claimSignature?: string;
  trades?: { side: 'yes' | 'no'; amountUsdc: number; signature: string }[];
  tradeCount?: number;
  volumeUsdc?: number;
  feesUsdc?: number;
}

export function readOnlyClient() {
  return PmAmmClient.readOnly(new Connection(RPC_URL, 'confirmed'), PROGRAM_ID, USDC_MINT);
}

/** Display-only YES price from reserves (constant-product approximation).
 *  On-chain trades do NOT use this number for slippage — the trade button
 *  sets minOut conservatively (see trade()). */
export function displayYesPrice(reserveYes: number, reserveNo: number): number {
  const total = reserveYes + reserveNo;
  if (total <= 0) return 0.5;
  return reserveNo / total;
}

export async function fetchSolPriceUsd(): Promise<{ price: number; source: string }> {
  try {
    const res = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd');
    const data = await res.json();
    if (data?.solana?.usd) return { price: data.solana.usd, source: 'CoinGecko' };
  } catch { /* fall through */ }
  return { price: NaN, source: 'unavailable' };
}

export async function fetchMarketState(client: ReturnType<typeof readOnlyClient>, marketPda: string) {
  const m = await client.fetchMarket(new PublicKey(marketPda));
  if (!m) return null;
  const reserveYes = Number(m.reserveYes) / 1e6;
  const reserveNo = Number(m.reserveNo) / 1e6;
  return {
    resolved: m.resolved,
    winningSide: m.winningSide, // 0 unresolved, 1 YES, 2 NO
    endTs: Number(m.endTs),
    reserveYes,
    reserveNo,
    yesPrice: displayYesPrice(reserveYes, reserveNo),
    totalYesDistributed: Number(m.totalYesDistributed) / 1e6,
    totalNoDistributed: Number(m.totalNoDistributed) / 1e6,
  };
}
