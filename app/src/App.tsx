import { useCallback, useEffect, useMemo, useState } from 'react';
import { Connection, PublicKey } from '@solana/web3.js';
import { WalletProvider, ConnectionProvider, useWallet } from '@solana/wallet-adapter-react';
import { WalletModalProvider, WalletMultiButton } from '@solana/wallet-adapter-react-ui';
import { PhantomWalletAdapter } from '@solana/wallet-adapter-phantom';
import { SolflareWalletAdapter } from '@solana/wallet-adapter-solflare';
import { AnchorProvider, Wallet as AnchorWallet } from '@anchor-lang/core';
import { PmAmmClient } from '@pm-amm/sdk';
import { PROGRAM_ID, RPC_URL, USDC_MINT, fetchMarketState, fetchSolPriceUsd, readOnlyClient, type MarketRecord } from './pm';
import { getBurner, type Burner } from './burner';
import './styles.css';

type Tab = 'live' | 'past' | 'numbers';
type LocalTrade = { marketPda: string; side: 'yes' | 'no'; amountUsdc: number; sig: string; at: string };

function loadTrades(): LocalTrade[] {
  try { return JSON.parse(localStorage.getItem('sol15-trades') || '[]'); } catch { return []; }
}
function saveTrade(t: LocalTrade) {
  const all = loadTrades(); all.push(t);
  localStorage.setItem('sol15-trades', JSON.stringify(all));
}

function fmtUsd(n: number) { return '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 }); }
// Anchor-decoded market names can arrive as byte arrays (number[]) when a
// record was written from a raw on-chain fetch — decode defensively so the
// UI never shows a raw byte list (seen in run 6, 30 Nov 2026).
function displayName(name: unknown): string {
  if (Array.isArray(name)) return String.fromCharCode(...(name as number[]).filter((b) => b !== 0));
  return String(name ?? '');
}
function countdown(endTs: number, now: number) {
  const s = Math.max(0, endTs - Math.floor(now / 1000));
  const m = Math.floor(s / 60); const sec = s % 60;
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function LiveMarket({ burner, onTraded }: { burner: Burner | null; onTraded: () => void }) {
  const [markets, setMarkets] = useState<MarketRecord[]>([]);
  const [state, setState] = useState<any>(null);
  const [solPrice, setSolPrice] = useState<{ price: number; source: string } | null>(null);
  const [now, setNow] = useState(Date.now());
  const [amount, setAmount] = useState(5);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [trades, setTrades] = useState<LocalTrade[]>(loadTrades());

  const live = useMemo(() => {
    const nowSec = Math.floor(now / 1000);
    const liveList = markets.filter((m) => m.status === 'live' && m.endTs > nowSec);
    return liveList[liveList.length - 1] || markets[markets.length - 1] || null;
  }, [markets, now]);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/markets.json', { cache: 'no-store' });
      if (res.ok) setMarkets(await res.json());
    } catch { /* keeper hasn't written markets.json yet */ }
    setSolPrice(await fetchSolPriceUsd());
  }, []);

  useEffect(() => { refresh(); const id = setInterval(refresh, 15000); return () => clearInterval(id); }, [refresh]);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);
  useEffect(() => {
    if (!live) return;
    fetchMarketState(readOnlyClient(), live.marketPda).then(setState).catch(() => setState(null));
  }, [live, now]);

  const yesPrice = state?.yesPrice ?? 0.5;
  const isLive = live && live.status === 'live' && live.endTs > Math.floor(now / 1000);

  async function trade(side: 'yes' | 'no') {
    if (!live || !burner) { setMsg('Burner wallet not ready yet — wait a few seconds and retry.'); return; }
    if (amount < 1 || amount > 100) { setMsg('Trade size must be 1–100 mUSDC.'); return; }
    setBusy(side); setMsg(null);
    try {
      const amountMicro = Math.round(amount * 1_000_000);
      // Expected output tokens ≈ amount / token price; minOut at 50% of that
      // so the tx survives pm-AMM accrual slippage (see BRIEF.md gotchas).
      const tokenPrice = side === 'yes' ? yesPrice : 1 - yesPrice;
      const expectedTokensMicro = Math.round((amount / Math.max(tokenPrice, 0.05)) * 1_000_000);
      const minOut = Math.floor(expectedTokensMicro * 0.5);
      const direction = side === 'yes' ? 'usdcToYes' : 'usdcToNo';
      const sig = await burner.client.send.swap(new PublicKey(live.marketPda), direction as any, amountMicro, minOut);
      const t: LocalTrade = { marketPda: live.marketPda, side, amountUsdc: amount, sig, at: new Date().toISOString() };
      saveTrade(t); setTrades(loadTrades());
      setMsg(`Bought ${side.toUpperCase()} ${fmtUsd(amount)} — tx ${sig.slice(0, 12)}… (Solscan, devnet)`);
      onTraded();
    } catch (e: any) {
      setMsg('Trade failed: ' + (e?.message || String(e)));
    } finally { setBusy(null); }
  }

  async function claim() {
    if (!live || !burner) return;
    setBusy('claim'); setMsg(null);
    try {
      const sig = await burner.client.send.claimWinnings(new PublicKey(live.marketPda));
      setMsg('Claimed winnings — tx ' + sig.slice(0, 12) + '…');
    } catch (e: any) { setMsg('Claim failed: ' + (e?.message || String(e))); }
    finally { setBusy(null); }
  }

  if (!live) {
    return <div className="card"><h2>No market yet</h2><p>The keeper creates a new 15-minute market every quarter hour. The first market appears once the keeper runs — check back in a few minutes, or run <code>node keeper/keeper.cjs once</code> locally.</p></div>;
  }
  const myTrades = trades.filter((t) => t.marketPda === live.marketPda);

  return (
    <div>
      <div className="card live">
        <div className="pill">{isLive ? '● LIVE' : 'RESOLVED'}</div>
        <h2>{displayName(live.name)}</h2>
        <div className="big-price">SOL {solPrice && !isNaN(solPrice.price) ? fmtUsd(solPrice.price) : '—'} <span className="muted">({solPrice?.source || ''})</span></div>
        <div className="meta">Strike <b>{fmtUsd(live.strike)}</b> · Seed {live.seedUsdc} mUSDC · Ends {live.endUtc.slice(11, 16)} UTC · {isLive ? <>closes in <b className="count">{countdown(live.endTs, now)}</b></> : <>resolved: <b>{live.outcome?.toUpperCase()}</b> at {live.resolvePrice ? fmtUsd(live.resolvePrice) : '—'}</>}</div>
        <div className="odds">
          <div className="odd yes">YES <b>{(yesPrice * 100).toFixed(1)}%</b></div>
          <div className="odd no">NO <b>{((1 - yesPrice) * 100).toFixed(1)}%</b></div>
        </div>
        {state && <div className="muted small">On-chain: YES reserve {state.reserveYes.toFixed(2)} · NO reserve {state.reserveNo.toFixed(2)} · YES tokens out {state.totalYesDistributed.toFixed(2)} · NO tokens out {state.totalNoDistributed.toFixed(2)}</div>}
        {isLive ? (
          <div className="trade">
            <label>Amount (mUSDC) <input type="number" min={1} max={100} value={amount} onChange={(e) => setAmount(Number(e.target.value))} /></label>
            <button className="btn yes" disabled={!burner || !!busy} onClick={() => trade('yes')}>{busy === 'yes' ? '…' : `Buy YES ${fmtUsd(amount)}`}</button>
            <button className="btn no" disabled={!burner || !!busy} onClick={() => trade('no')}>{busy === 'no' ? '…' : `Buy NO ${fmtUsd(amount)}`}</button>
            <div className="muted small">{burner ? `One-tap burner wallet ${burner.keypair.publicKey.toBase58().slice(0, 8)}… (devnet only)` : 'Setting up your one-tap burner wallet…'}</div>
          </div>
        ) : (
          <div className="trade">
            <button className="btn" disabled={!burner || !!busy} onClick={claim}>{busy === 'claim' ? '…' : 'Claim winnings (if you won)'}</button>
            <div className="muted small">Winners claim 1 mUSDC per winning token. Resolution is by the keeper from the named price source — see the settlement log on the Numbers tab.</div>
          </div>
        )}
        {msg && <div className="msg">{msg}</div>}
        {myTrades.length > 0 && <div className="muted small">Your trades here: {myTrades.map((t) => `${t.side.toUpperCase()} ${fmtUsd(t.amountUsdc)}`).join(', ')}</div>}
      </div>
      <div className="card">
        <h3>How it works</h3>
        <ol>
          <li>A keeper creates a new market every 15 minutes: “Will SOL be above $X at HH:MM UTC?” — $X is the SOL price at market open.</li>
          <li>You trade YES / NO with test mUSDC on Solana devnet. No wallet install needed — the burner wallet is funded for you.</li>
          <li>At expiry the keeper resolves from the SOL price (source recorded in the settlement log). Winners claim 1 mUSDC per winning token.</li>
          <li>Prices come from the pm-AMM (Paradigm) curve — liquidity decays as √(T−t). 2% swap fee, split 50% market creator / 50% protocol.</li>
        </ol>
        <p className="muted small">Devnet only — test money, no real value. Resolution is by the keeper (manual authority in the pm-AMM); it is automated, not trustless. US/UK users: this is a demo, not a regulated event contract.</p>
      </div>
    </div>
  );
}

function PastMarkets() {
  const [markets, setMarkets] = useState<MarketRecord[]>([]);
  useEffect(() => { fetch('/markets.json', { cache: 'no-store' }).then((r) => r.ok ? r.json() : []).then(setMarkets).catch(() => {}); }, []);
  if (!markets.length) return <div className="card"><p>No markets yet.</p></div>;
  return (
    <div className="card">
      <h2>Past &amp; resolved markets</h2>
      <table><thead><tr><th>Market</th><th>Strike</th><th>Outcome</th><th>Close</th><th>Tx</th></tr></thead>
      <tbody>{[...markets].reverse().map((m) => (
        <tr key={m.marketPda}>
          <td>{displayName(m.name)}<br /><span className="muted small">{m.marketPda.slice(0, 12)}…</span></td>
          <td>{fmtUsd(m.strike)}</td>
          <td>{m.status === 'resolved' ? <b>{m.outcome?.toUpperCase()}</b> : 'live'}</td>
          <td>{m.resolvePrice ? fmtUsd(m.resolvePrice) : '—'}</td>
          <td>{m.resolveSignature ? <a href={`https://solscan.io/tx/${m.resolveSignature}?cluster=devnet`} target="_blank" rel="noreferrer">resolve ↗</a> : m.createSignature ? <a href={`https://solscan.io/tx/${m.createSignature}?cluster=devnet`} target="_blank" rel="noreferrer">create ↗</a> : '—'}
          {(m.trades || []).map((t) => (<span key={t.signature}><br /><a href={`https://solscan.io/tx/${t.signature}?cluster=devnet`} target="_blank" rel="noreferrer">{t.side.toUpperCase()} {t.amountUsdc} ↗</a></span>))}</td>
        </tr>))}
      </tbody></table>
    </div>
  );
}

function Numbers() {
  const [markets, setMarkets] = useState<MarketRecord[]>([]);
  const [onchain, setOnchain] = useState<{ yes: number; no: number } | null>(null);
  useEffect(() => {
    fetch('/markets.json', { cache: 'no-store' }).then((r) => r.ok ? r.json() : []).then(async (list: MarketRecord[]) => {
      setMarkets(list);
      try {
        const client = readOnlyClient();
        let yes = 0, no = 0;
        for (const m of list) {
          const s = await client.fetchMarket(new PublicKey(m.marketPda));
          if (s) { yes += Number(s.totalYesDistributed) / 1e6; no += Number(s.totalNoDistributed) / 1e6; }
        }
        setOnchain({ yes, no });
      } catch { /* devnet RPC may rate-limit */ }
    }).catch(() => {});
  }, []);
  const resolved = markets.filter((m) => m.status === 'resolved').length;
  const seed = markets.reduce((a, m) => a + (m.seedUsdc || 0), 0);
  const totalTrades = markets.reduce((a, m) => a + (m.tradeCount || 0), 0);
  const totalVolume = markets.reduce((a, m) => a + (m.volumeUsdc || 0), 0);
  const totalFees = markets.reduce((a, m) => a + (m.feesUsdc || 0), 0);
  const localTrades = loadTrades();
  const localVolume = localTrades.reduce((a, t) => a + t.amountUsdc, 0);
  return (
    <div className="card">
      <h2>Numbers — public tally</h2>
      <div className="grid">
        <div className="stat"><b>{markets.length}</b><span>markets created</span></div>
        <div className="stat"><b>{resolved}</b><span>resolved</span></div>
        <div className="stat"><b>{totalTrades}</b><span>trades (all wallets)</span></div>
        <div className="stat"><b>{fmtUsd(totalVolume)}</b><span>volume (mUSDC)</span></div>
        <div className="stat"><b>{totalFees.toFixed(2)}</b><span>fees at 2% (mUSDC)</span></div>
        <div className="stat"><b>{seed} mUSDC</b><span>seed liquidity (devnet)</span></div>
        <div className="stat"><b>{onchain ? (onchain.yes + onchain.no).toFixed(1) : '—'}</b><span>outcome tokens distributed (on-chain)</span></div>
        <div className="stat"><b>{localTrades.length}</b><span>trades from this browser</span></div>
        <div className="stat"><b>{fmtUsd(localVolume)}</b><span>volume from this browser (mUSDC)</span></div>
      </div>
      <p className="muted small">Trade, volume and fee totals come from the keeper's published settlement log: every trade signature is recorded in the repo's test-evidence files and linked from the Past tab, so each number is checkable on Solscan. Fees are computed at the pm-AMM's 2% swap fee (market accounts expose no fee field). Outcome tokens are read live from the pm-AMM market accounts (totalYesDistributed + totalNoDistributed). So far all trades are the keeper and its test wallets on devnet — no real users yet. Browser trades are local counts only.</p>
    </div>
  );
}

function Inner() {
  const [tab, setTab] = useState<Tab>('live');
  const [burner, setBurner] = useState<Burner | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => { getBurner().then(setBurner).catch(() => setBurner(null)); }, []);
  return (
    <div className="app">
      <header>
        <h1>SOL 15-Minute Up/Down</h1>
        <p className="muted">A prediction market on Solana devnet, priced by the pm-AMM. New market every 15 minutes. {burner ? 'Burner wallet ready.' : 'Setting up burner wallet…'}</p>
        <div className="wallet-row"><WalletMultiButton /></div>
      </header>
      <nav>
        <button className={tab === 'live' ? 'active' : ''} onClick={() => setTab('live')}>Live market</button>
        <button className={tab === 'past' ? 'active' : ''} onClick={() => setTab('past')}>Past markets</button>
        <button className={tab === 'numbers' ? 'active' : ''} onClick={() => setTab('numbers')}>Numbers</button>
      </nav>
      {tab === 'live' && <LiveMarket burner={burner} onTraded={() => setTick(tick + 1)} />}
      {tab === 'past' && <PastMarkets />}
      {tab === 'numbers' && <Numbers />}
      <footer className="muted small">Built for the Solana Perps &amp; Prediction Markets hackathon. pm-AMM program <code>GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y</code> · devnet mUSDC <code>3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ</code></footer>
    </div>
  );
}

export default function App() {
  const endpoint = RPC_URL;
  const wallets = useMemo(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter()], []);
  return (
    <ConnectionProvider endpoint={endpoint}>
      <WalletProvider wallets={wallets} autoConnect>
        <WalletModalProvider><Inner /></WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  );
}
