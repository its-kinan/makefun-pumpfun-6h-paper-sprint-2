// Late-selective runner for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// V2: a different entry shape from v1 (which bought launches in their first 6
// slots and lost -0.320 SOL on this dev window). Here we wait: a coin may only
// be bought once it is 100-300 slots old, has 30+ trades from 15+ distinct
// buyers, holds 10+ SOL of real reserves, and trades at 2x or more of its
// create price. That filters for curves with a real, surviving crowd instead
// of opening spikes that bleed within ten slots.
//
// Sizing is bigger (0.50 SOL target, still capped at 1% of real reserves, so
// a 10-SOL curve takes a 0.10 SOL buy) because the flat 105,000-lamport tx fee
// is a much smaller share of a bigger stake, and the round-trip curve fees
// (125 bps) are the same either way.
//
// Exits give winners room: stop loss -20% of cost, a trailing stop that arms
// at +15% and exits on an 8% pullback from the peak, a first take-profit that
// sells half the position at +25%, a 1500-slot hold cap, and an immediate exit
// when the creator sells. A failed or rejected sell is retried on the next
// batch instead of orphaning the position.
//
// Buys carry a 300 bps slippage cap: a fill that ran away during the 2-slot
// latency is refused for free, which keeps us from chasing tops. Sells go out
// wide open (10,000 bps) so they always land.
//
// Deterministic by construction: no clock, no network, no randomness. All state
// is a pure function of the batches the harness feeds us, iterated in
// insertion order, so two runs produce byte-identical action logs.

import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const SOL = LAMPORTS_PER_SOL;

// ---- entry filters ----
const ENTRY_MIN_AGE = 100; // slots since CreateEvent
const ENTRY_MAX_AGE = 300; // slots since CreateEvent
const MIN_TRADES = 30; // all trades seen before entry
const MIN_BUYERS = 15; // distinct non-creator buyers
const MIN_REAL_SOL = 10n * SOL; // real SOL reserves at decision time
const MIN_RUNUP_BPS = 10000; // price now >= 2.0x create price

// ---- sizing ----
const STAKE = SOL / 2n; // 0.50 SOL target per coin
const MIN_BUY = SOL / 100n; // 0.01 SOL: below this the guardrail round trip and the tx fee are not worth it
const BUY_SLIPPAGE_BPS = 300;
const SELL_SLIPPAGE_BPS = 10_000;

// ---- exits ----
const STOP_LOSS_BPS = 2000; // exit when value <= cost * (1 - 20%)
const TRAIL_ARM_BPS = 1500; // trailing stop arms once value >= cost * (1 + 15%)
const TRAIL_DROP_BPS = 800; // ... then exits on an 8% pullback from the peak value
const TP1_BPS = 2500; // first take-profit: sell half at +25%
const TP1_PART_BPS = 5000; // ... half of the position
const HOLD_CAP_SLOTS = 1500; // never hold longer than this

interface Tape {
  creator: Pubkey;
  createdSlot: number;
  createPrice: number; // SOL per token at create (virtual quote / virtual token)
  trades: number;
  buyers: Set<Pubkey>;
  creatorSold: boolean;
  complete: boolean;
  decided: boolean; // entry decided: bought, or aged out
  boughtSlot: number; // slot the buy was decided on (-1 when never bought)
  peakRatioBps: number; // peak value/cost in bps since the buy, 10000 = break-even
  armed: boolean;
  partialTaken: boolean;
}

const tapes = new Map<Pubkey, Tape>();
// client_id -> mint, for orders still waiting on a fill.
const pending = new Map<string, { mint: Pubkey; side: 'buy' | 'sell' }>();
const pendingSell = new Set<Pubkey>();

function priceOf(state: BotState, mint: Pubkey): number {
  const c = state.curves.get(mint);
  if (c === undefined) return 0;
  const vt = Number(c.virtual_token_reserves);
  const vq = Number(c.virtual_quote_reserves);
  if (vt <= 0 || vq <= 0) return 0;
  return vq / vt;
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // 1. Fold fills: clear pending, note failed sells so they are retried.
    for (const f of batch.fills) {
      const p = pending.get(f.client_id);
      if (p === undefined) continue;
      pending.delete(f.client_id);
      if (p.side === 'sell') {
        pendingSell.delete(p.mint);
        if (f.status !== 'filled') {
          // Sell did not land (failed tx or rejected): the position is still
          // held, so it will be re-offered below on the next batch.
        }
      }
    }

    // 2. Fold this batch's events into the per-mint tapes.
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const vt = Number(e.virtual_token_reserves);
        const vq = Number(e.virtual_quote_reserves);
        tapes.set(e.mint, {
          creator: e.creator,
          createdSlot: e.slot,
          createPrice: vt > 0 && vq > 0 ? vq / vt : 0,
          trades: 0,
          buyers: new Set<Pubkey>(),
          creatorSold: false,
          complete: false,
          decided: false,
          boughtSlot: -1,
          peakRatioBps: 10_000,
          armed: false,
          partialTaken: false,
        });
      } else if (e.event === 'TradeEvent') {
        let t = tapes.get(e.mint);
        if (t === undefined) {
          // Curve already existed when the window opened: no create price, so
          // it can never pass the run-up filter; track it minimally.
          t = {
            creator: e.creator,
            createdSlot: -1,
            createPrice: 0,
            trades: 0,
            buyers: new Set<Pubkey>(),
            creatorSold: false,
            complete: false,
            decided: true,
            boughtSlot: -1,
            peakRatioBps: 10_000,
            armed: false,
            partialTaken: false,
          };
          tapes.set(e.mint, t);
        }
        t.trades += 1;
        if (e.is_buy) {
          if (e.user !== t.creator) t.buyers.add(e.user);
        } else if (e.user === t.creator) {
          t.creatorSold = true;
        }
      } else {
        const t = tapes.get(e.mint);
        if (t !== undefined) t.complete = true;
      }
    }

    // 3. Exits first: every held position is re-priced against its cost.
    for (const [mint, pos] of state.positions) {
      const t = tapes.get(mint);
      const price = priceOf(state, mint);
      const cost = Number(pos.cost_lamports);
      const value = Number(pos.token_amount) * price;
      if (cost <= 0 || value <= 0 || price <= 0) continue;
      const ratioBps = Math.floor((value / cost) * 10_000);
      if (t !== undefined) {
        if (ratioBps > t.peakRatioBps) t.peakRatioBps = ratioBps;
        if (ratioBps >= 10_000 + TRAIL_ARM_BPS) t.armed = true;
      }
      const age = t !== undefined && t.boughtSlot >= 0 ? batch.slot - t.boughtSlot : 0;
      const heldTooLong = t !== undefined && t.boughtSlot >= 0 && age > HOLD_CAP_SLOTS;
      const stopHit = ratioBps <= 10_000 - STOP_LOSS_BPS;
      const trailHit = (t?.armed ?? false) && ratioBps <= Math.floor(((t?.peakRatioBps ?? 10_000) * (10_000 - TRAIL_DROP_BPS)) / 10_000);
      const creatorOut = t?.creatorSold ?? false;
      const curveDone = t?.complete ?? false;
      if (pendingSell.has(mint) || curveDone) continue;
      // First take-profit: sell half once, at +25%, while the rest keeps running.
      if (
        t !== undefined &&
        !t.partialTaken &&
        ratioBps >= 10_000 + TP1_BPS &&
        !stopHit &&
        !trailHit &&
        !heldTooLong &&
        !creatorOut &&
        orders.length < maxOrders
      ) {
        const half = BigInt(pos.token_amount) / 2n;
        if (half > 0n) {
          const id = state.clientId();
          pending.set(id, { mint, side: 'sell' });
          pendingSell.add(mint);
          orders.push({ side: 'sell', client_id: id, mint, token_amount: half, max_slippage_bps: SELL_SLIPPAGE_BPS });
          t.partialTaken = true;
          continue;
        }
      }
      if (stopHit || trailHit || heldTooLong || creatorOut) {
        if (orders.length >= maxOrders) break;
        const id = state.clientId();
        pending.set(id, { mint, side: 'sell' });
        pendingSell.add(mint);
        orders.push({ side: 'sell', client_id: id, mint, token_amount: pos.token_amount, max_slippage_bps: SELL_SLIPPAGE_BPS });
      }
    }

    // 4. Entries: coins inside the 100-300 slot window that pass every filter.
    for (const [mint, t] of tapes) {
      if (orders.length >= maxOrders || slots <= 0) break;
      if (t.decided || t.complete || t.createdSlot < 0) continue;
      const age = batch.slot - t.createdSlot;
      if (age > ENTRY_MAX_AGE) {
        t.decided = true;
        continue;
      }
      if (age < ENTRY_MIN_AGE) continue;
      if (t.trades < MIN_TRADES || t.buyers.size < MIN_BUYERS) continue;
      if (t.creatorSold) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) {
        t.decided = true;
        continue;
      }
      if (curve.real_quote_reserves < MIN_REAL_SOL) continue;
      const price = priceOf(state, mint);
      if (price <= 0 || t.createPrice <= 0) continue;
      const runupBps = Math.floor((price / t.createPrice) * 10_000);
      if (runupBps < 10_000 + MIN_RUNUP_BPS) continue;
      const cap = state.maxBuyLamports(mint);
      const amount = cap < STAKE ? cap : STAKE;
      if (amount < MIN_BUY) continue;
      if (free < amount + tx) continue;
      const id = state.clientId();
      pending.set(id, { mint, side: 'buy' });
      orders.push({ side: 'buy', client_id: id, mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      t.decided = true;
      t.boughtSlot = batch.slot;
      t.peakRatioBps = 10_000;
      t.armed = false;
      t.partialTaken = false;
      free -= amount + tx;
      slots -= 1;
    }

    return orders;
  },
});
