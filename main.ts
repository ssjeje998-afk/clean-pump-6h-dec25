// Paper-trading bot for a 6-hour pump.fun replay window (10 SOL paper capital).
// Strategy (written from scratch for this entry):
//  - Track every curve's recent price path and signed trade flow over rolling
//    1/3/10-minute windows, using only data delivered in the batches.
//  - Enter small, fixed-risk positions in liquid curves that are already
//    moving up with buy-dominated flow, but not vertical (chasing a blow-off
//    top on a bonding curve usually pays the round-trip fees to late sellers).
//  - Exit on take-profit, stop-loss, a trailing give-back after a good run,
//    momentum collapse, or a hard time stop, so capital keeps rotating and
//    at least 20 distinct coins complete a >= 0.01 SOL round trip.
//  - Late in the window, if the 20-coin bar is not yet safely met, relax the
//    entry filter to tiny trades on any active liquid curve; never let the
//    guardrail bar be the reason an otherwise fine run ranks last.
//  - Portfolio guard: stop opening (except tiny bar-filling trades) after a
//    25% equity drawdown, flatten everything after 40%.
// Deterministic: no clock, no environment, no randomness; ties break by mint.
import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

const P = {
  minRealSol: 3,          // curve must hold at least this much real SOL
  maxRealSol: 90,
  minAgeSec: 90,
  minTrades: 25,
  ret3Min: 0.03, ret3Max: 0.38,
  ret1Min: -0.02,
  buyRatioMin: 0.52,
  recentTradesMin: 10,     // trades in the last 3 minutes
  sizeSol: 0.25,          // target ticket, capped by the 1%-of-reserve rule
  takeProfit: 0.18,
  stopLoss: -0.15,
  trailArm: 0.12, trailGive: 0.08,
  timeStopSec: 1800,
  cooldownSec: 600,
  maxEntriesPerMint: 1,
};

interface Tick { t: number; p: number; buy: boolean; sol: number }
interface Track {
  firstT: number; ticks: Tick[]; entries: number; lastExitT: number;
  peakPnl: number; entryT: number;
}
const tracks = new Map<string, Track>();
let startT = -1;
let nowT = 0;
let roundTrips = 0;
const counted = new Set<string>();
let peakEquity = 10;
let halted = false;

function track(mint: string): Track {
  let tr = tracks.get(mint);
  if (!tr) {
    tr = { firstT: nowT, ticks: [], entries: 0, lastExitT: -1e9, peakPnl: 0, entryT: 0 };
    tracks.set(mint, tr);
  }
  return tr;
}

// price `sec` seconds ago (oldest tick at or before nowT-sec), or null
function priceAgo(tr: Track, sec: number): number | null {
  const target = nowT - sec;
  let best: Tick | null = null;
  for (const tk of tr.ticks) {
    if (tk.t <= target) best = tk; else break;
  }
  return best ? best.p : null;
}

function normalOk(real: number, tr: Track, c: any, recent: number, buyRatio: number, ret3: number, ret1: number): boolean {
  return real >= P.minRealSol && real <= P.maxRealSol && nowT - tr.firstT >= P.minAgeSec &&
    c.trades >= P.minTrades && recent >= P.recentTradesMin && buyRatio >= P.buyRatioMin &&
    ret3 >= P.ret3Min && ret3 <= P.ret3Max && ret1 >= P.ret1Min;
}

await runBot({
  onBatch(state, batch) {
    const orders: any[] = [];
    // ---- ingest events: clock, price/flow history, completed round trips
    const touched = new Set<string>();
    for (const e of batch.events) {
      const t = Number((e as any).timestamp ?? 0);
      if (t > 0) { if (startT < 0) startT = t; if (t > nowT) nowT = t; }
      if (e.event === 'TradeEvent') {
        const tr = track(e.mint);
        const vt = Number(BigInt(e.virtual_token_reserves));
        const vq = Number(BigInt(e.virtual_quote_reserves));
        if (vt > 0 && vq > 0) {
          tr.ticks.push({ t: nowT, p: vq / vt, buy: e.is_buy, sol: Number(BigInt(e.quote_amount)) / 1e9 });
          while (tr.ticks.length > 2 && tr.ticks[0].t < nowT - 660) tr.ticks.shift();
        }
        touched.add(e.mint);
      } else if (e.event === 'CreateEvent') {
        track(e.mint).firstT = nowT;
      }
    }
    for (const f of batch.fills) {
      if (f.status === 'filled' && f.side === 'sell' && !counted.has(f.mint)) {
        // a filled sell on a mint we bought closes its round trip
        const tr = tracks.get(f.mint);
        if (tr && tr.entries > 0) { counted.add(f.mint); roundTrips++; tr.lastExitT = nowT; tr.peakPnl = 0; }
      }
    }
    const elapsed = startT < 0 ? 0 : nowT - startT;
    const pendingMints = new Set<string>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);

    // ---- equity / drawdown guard (marks from latest curve reserves)
    let equity = Number(state.cash) / 1e9;
    const markSol = new Map<string, number>();
    for (const [mint, pos] of state.positions) {
      const c = state.curves.get(mint);
      let v = Number(pos.cost_lamports) / 1e9;
      if (c && c.virtual_token_reserves > 0n) {
        v = (Number(pos.token_amount) * Number(c.virtual_quote_reserves)) / Number(c.virtual_token_reserves) / 1e9;
      }
      markSol.set(mint, v);
      equity += v;
    }
    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity > 0 ? 1 - equity / peakEquity : 0;
    if (dd > 0.40) halted = true;

    // ---- exits first
    for (const [mint, pos] of [...state.positions].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      if (pendingMints.has(mint)) continue;
      const tr = track(mint);
      const cost = Number(pos.cost_lamports) / 1e9;
      const pnl = cost > 0 ? (markSol.get(mint)! * 0.9875) / cost - 1 : 0; // net of sell fee
      if (pnl > tr.peakPnl) tr.peakPnl = pnl;
      const held = nowT - tr.entryT;
      const p3 = priceAgo(tr, 180);
      const cur = tr.ticks.length ? tr.ticks[tr.ticks.length - 1].p : 0;
      const ret3 = p3 && cur ? cur / p3 - 1 : 0;
      const sell =
        halted ||
        pnl >= P.takeProfit ||
        pnl <= P.stopLoss ||
        (tr.peakPnl >= P.trailArm && pnl <= tr.peakPnl - P.trailGive) ||
        held >= P.timeStopSec ||
        (held >= 300 && ret3 <= -0.18) ||
        elapsed >= 5.85 * 3600;
      if (sell && pos.token_amount > 0n) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 2000 });
        pendingMints.add(mint);
      }
    }

    // ---- entries
    const pace = roundTrips + state.positions.size;
    const lateBar =
      (elapsed >= 2.5 * 3600 && pace < 12) ||
      (elapsed >= 4 * 3600 && pace < 18) ||
      (elapsed >= 4.75 * 3600 && pace < 22);
    const mayOpen = !halted && elapsed < 5.55 * 3600 && (dd <= 0.25 || lateBar);
    if (mayOpen) {
      const slots = state.hello.caps.max_open_positions - state.committedPositionCount();
      if (slots > 0) {
        const cands: { mint: string; score: number; size: number }[] = [];
        for (const mint of touched) {
          if (state.positions.has(mint) || pendingMints.has(mint)) continue;
          const c = state.curves.get(mint);
          if (!c || c.complete) continue;
          const tr = track(mint);
          if (tr.entries >= P.maxEntriesPerMint) continue;
          if (nowT - tr.lastExitT < P.cooldownSec) continue;
          const real = Number(c.real_quote_reserves) / 1e9;
          const maxBuy = Number(state.maxBuyLamports(mint)) / 1e9;
          if (maxBuy < 0.012) continue;
          const cur = tr.ticks.length ? tr.ticks[tr.ticks.length - 1].p : 0;
          if (!cur) continue;
          let recent = 0, buyVol = 0, sellVol = 0;
          for (const tk of tr.ticks) {
            if (tk.t >= nowT - 180) { recent++; if (tk.buy) buyVol += tk.sol; else sellVol += tk.sol; }
          }
          const buyRatio = buyVol + sellVol > 0 ? buyVol / (buyVol + sellVol) : 0;
          const p3 = priceAgo(tr, 180);
          const p1 = priceAgo(tr, 60);
          const ret3 = p3 ? cur / p3 - 1 : 0;
          const ret1 = p1 ? cur / p1 - 1 : 0;
          let ok: boolean, score: number, size: number;
          if (lateBar && !counted.has(mint) && !normalOk(real, tr, c, recent, buyRatio, ret3, ret1)) {
            // guardrail insurance: tiny ticket on any active, liquid curve
            ok = real >= 1.2 && recent >= 3 && ret3 > -0.25;
            score = recent + buyRatio;
            size = Math.min(0.03, maxBuy * 0.95);
          } else {
            ok = normalOk(real, tr, c, recent, buyRatio, ret3, ret1);
            score = Math.min(ret3, 0.25) * 2 + (buyRatio - 0.5) + Math.min(recent, 40) / 200;
            size = Math.min(P.sizeSol, maxBuy * 0.95);
          }
          if (ok && size >= 0.011) cands.push({ mint, score, size });
        }
        cands.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
        let opened = 0;
        for (const cand of cands) {
          if (opened >= Math.min(slots, 2)) break;
          const lamports = BigInt(Math.floor(cand.size * 1e9));
          if (lamports > state.freeCashLamports() - state.txFeeLamports()) continue;
          orders.push({ side: 'buy', mint: cand.mint, quote_lamports: lamports, max_slippage_bps: 800 });
          const tr = track(cand.mint);
          tr.entries++; tr.entryT = nowT; tr.peakPnl = 0;
          opened++;
        }
      }
    }
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  },
});
