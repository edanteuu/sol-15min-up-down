// Burner wallet kit (our own implementation, devnet only).
// Each visitor gets a fresh Keypair stored in localStorage, funded via the
// pm-AMM devnet faucet (1,000 mUSDC + 0.2 SOL), so they can trade in one tap
// with no wallet install. Markets are NEVER created from burner wallets —
// only the keeper's builder wallet creates markets.
// WARNING: the key lives in localStorage. Devnet only; never use this on mainnet.
import { Connection, Keypair, PublicKey } from '@solana/web3.js';
import { AnchorProvider, Wallet } from '@anchor-lang/core';
import { PmAmmClient } from '@pm-amm/sdk';
import bs58 from 'bs58';
import { FAUCET_URL, PROGRAM_ID, RPC_URL, USDC_MINT } from './pm';

const STORAGE_KEY = 'sol15-burner-v1';

export interface Burner {
  keypair: Keypair;
  client: PmAmmClient;
  connection: Connection;
  funded: boolean;
}

export function loadOrCreateBurner(): Keypair {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return Keypair.fromSecretKey(bs58.decode(raw));
  } catch { /* corrupted entry — create a fresh one */ }
  const kp = Keypair.generate();
  localStorage.setItem(STORAGE_KEY, bs58.encode(kp.secretKey));
  return kp;
}

export async function fundBurner(pubkey: PublicKey): Promise<boolean> {
  try {
    const res = await fetch(FAUCET_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ wallet: pubkey.toBase58() }),
    });
    if (!res.ok) return false;
    const body = await res.json().catch(() => ({}));
    return body?.ok === true;
  } catch {
    return false;
  }
}

export async function getBurner(): Promise<Burner> {
  const keypair = loadOrCreateBurner();
  const connection = new Connection(RPC_URL, 'confirmed');
  const provider = new AnchorProvider(connection, new Wallet(keypair), { commitment: 'confirmed' });
  const client = PmAmmClient.fromProvider(provider, PROGRAM_ID, USDC_MINT);
  const solBal = await connection.getBalance(keypair.publicKey).catch(() => 0);
  let funded = solBal > 0;
  if (!funded) {
    funded = await fundBurner(keypair.publicKey);
    if (funded) await new Promise((r) => setTimeout(r, 5000));
  }
  return { keypair, client, connection, funded };
}
