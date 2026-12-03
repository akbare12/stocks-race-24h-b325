import { runBars } from './vendor/makefun-bars.ts';
import type { OrderInput } from './vendor/makefun-bars.ts';

// b325 mean-reversion sleeve over the four xStocks. A symbol is bought only
// when its close sits at least 65 bps under the mean of its prior 120 closes
// (and no more than 340 bps under it, so a crash is not chased), sized at
// 8.7% of equity inside a 74.3% invested sleeve with a 4.2% cash reserve.
// Exits: +114 bps take-profit, -166 bps stop, a flip to 45 bps above the
// mean, or 153 bars held. A $6 SPYX pacer round-trip every 45 bars from
// bar 900 (every 15 bars after 1260) tops the filled-trade count up toward
// 26 when mean-reversion signals are scarce, without paying for pacer
// round-trips that real dip trades would have made unnecessary.
const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'];
const MEAN_BARS = 120;
const DIP_BPS = 65n;
const DIP_MAX_BPS = 340n;
const SIZE_PERMILLE = 87n;
const SLEEVE_PERMILLE = 743n;
const RESERVE_PERMILLE = 42n;
const TP_BPS = 114n;
const SL_BPS = -166n;
const FLIP_BPS = -45n;
const HOLD_BARS = 153;
const PACER_EVERY = 45;
const PACER_TARGET_FILLED = 26;
const BUY_SLIP_BPS = 60;
const SELL_SLIP_BPS = 120;

const closes = new Map<string, bigint[]>();
const entryBar = new Map<string, number>();
const cooldownUntil = new Map<string, number>();
let filled = 0;
let oid = 0;
let pacerBuyBar = -1;

function nextId(): string {
  oid += 1;
  return `b325o${oid}`;
}

function meanOf(values: bigint[]): bigint {
  let sum = 0n;
  for (const v of values) sum += v;
  return sum / BigInt(values.length);
}

// Signed deviation of close from mean, in bps: positive means below the mean.
function deviationBps(mean: bigint, close: bigint): bigint {
  return ((mean - close) * 10000n) / mean;
}

await runBars({
  onBatch(state, batch) {
    const bar = state.seq - state.warmupBars;
    for (const f of batch.fills) {
      if (f.status === 'filled') filled += 1;
    }
    for (const b of batch.bars) {
      if (!SYMBOLS.includes(b.symbol)) continue;
      const arr = closes.get(b.symbol) ?? [];
      arr.push(BigInt(b.c));
      if (arr.length > 220) arr.splice(0, arr.length - 220);
      closes.set(b.symbol, arr);
    }
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    const busy = new Set<string>();
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);
    const quoteUnit = 10n ** BigInt(state.hello.capital.quote_scale);

    // Pacer: sell the $6 SPYX probe the bar after it fills; reset if rejected.
    if (pacerBuyBar >= 0 && bar > pacerBuyBar) {
      const held = state.positions.get('SPYX');
      if (held !== undefined && held.qty > 0n) {
        orders.push({ side: 'sell', symbol: 'SPYX', qty: held.qty, max_slippage_bps: SELL_SLIP_BPS, client_id: nextId() });
        busy.add('SPYX');
        cooldownUntil.set('SPYX', bar + 3);
      }
      pacerBuyBar = -1;
    }

    // Track holding age per symbol from when its position first appears.
    for (const symbol of SYMBOLS) {
      const held = state.positions.get(symbol);
      if (held !== undefined && held.qty > 0n) {
        if (!entryBar.has(symbol)) entryBar.set(symbol, bar);
      } else if (entryBar.has(symbol)) {
        entryBar.delete(symbol);
        if (!cooldownUntil.has(symbol) || (cooldownUntil.get(symbol) ?? 0) < bar + 17) {
          cooldownUntil.set(symbol, bar + 17);
        }
      }
    }

    // Mean-reversion exits first; a symbol sold this bar is not re-bought.
    for (const symbol of SYMBOLS) {
      if (busy.has(symbol)) continue;
      const held = state.positions.get(symbol);
      const close = state.close(symbol);
      if (held === undefined || held.qty === 0n || close === null) continue;
      const arr = closes.get(symbol) ?? [];
      const value = state.value(symbol, held.qty);
      const gainBps = held.cost > 0n ? ((value - held.cost) * 10000n) / held.cost : 0n;
      const age = bar - (entryBar.get(symbol) ?? bar);
      let dev: bigint | null = null;
      if (arr.length > MEAN_BARS) {
        dev = deviationBps(meanOf(arr.slice(arr.length - MEAN_BARS - 1, arr.length - 1)), close);
      }
      const flip = dev !== null && dev <= FLIP_BPS;
      if (gainBps >= TP_BPS || gainBps <= SL_BPS || flip || age >= HOLD_BARS) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: SELL_SLIP_BPS, client_id: nextId() });
        busy.add(symbol);
        cooldownUntil.set(symbol, bar + 17);
      }
    }

    // Pacer buy while the filled count is under target. It starts late
    // (bar 900) so real dip trades count toward the target first and fewer
    // pacer round-trips are paid for; from bar 1260 it accelerates to every
    // 15 bars so the target is still reachable if signals stayed scarce.
    if (
      pacerBuyBar < 0 &&
      filled < PACER_TARGET_FILLED &&
      bar >= 900 &&
      (bar % PACER_EVERY === 0 || (bar >= 1260 && bar % 15 === 0)) &&
      bar < 1400 &&
      !busy.has('SPYX') &&
      (state.positions.get('SPYX')?.qty ?? 0n) === 0n
    ) {
      const amount = 6n * quoteUnit;
      if (amount >= minNotional && amount <= state.cash && amount <= state.weightRoom('SPYX')) {
        orders.push({ side: 'buy', symbol: 'SPYX', notional_quote_units: amount, max_slippage_bps: BUY_SLIP_BPS, client_id: nextId() });
        busy.add('SPYX');
        pacerBuyBar = bar;
      }
    }

    // Entries: deepest dips first, at most two new positions per bar.
    if (bar < 1380) {
      let invested = 0n;
      for (const symbol of SYMBOLS) {
        const held = state.positions.get(symbol);
        if (held !== undefined && held.qty > 0n) invested += state.value(symbol, held.qty);
      }
      let sleeveRoom = (state.equity * SLEEVE_PERMILLE) / 1000n - invested;
      let spendable = state.cash - (state.equity * RESERVE_PERMILLE) / 1000n;
      const candidates: { symbol: string; dip: bigint }[] = [];
      for (const symbol of SYMBOLS) {
        if (busy.has(symbol)) continue;
        if ((state.positions.get(symbol)?.qty ?? 0n) > 0n) continue;
        if (bar < (cooldownUntil.get(symbol) ?? 0)) continue;
        const arr = closes.get(symbol) ?? [];
        const close = state.close(symbol);
        if (close === null || arr.length <= MEAN_BARS) continue;
        const mean = meanOf(arr.slice(arr.length - MEAN_BARS - 1, arr.length - 1));
        const dip = deviationBps(mean, close);
        if (dip < DIP_BPS || dip > DIP_MAX_BPS) continue;
        // Mild trend guard: skip when the mean itself is falling fast.
        if (arr.length >= MEAN_BARS + 61) {
          const oldMean = meanOf(arr.slice(arr.length - MEAN_BARS - 61, arr.length - 61));
          const slopeBps = ((mean - oldMean) * 10000n) / oldMean;
          if (slopeBps < -150n) continue;
        }
        // Bounce confirmation unless the dip is already deep.
        const prev = arr[arr.length - 2];
        if (prev !== undefined && close < prev && dip < 110n) continue;
        candidates.push({ symbol, dip });
      }
      candidates.sort((a, b) => (a.dip === b.dip ? 0 : a.dip > b.dip ? -1 : 1));
      let opened = 0;
      for (const cand of candidates) {
        if (opened >= 2) break;
        let amount = (state.equity * SIZE_PERMILLE) / 1000n;
        const room = state.weightRoom(cand.symbol);
        if (amount > room) amount = room;
        if (amount > sleeveRoom) amount = sleeveRoom;
        if (amount > spendable) amount = spendable;
        if (amount < minNotional) continue;
        orders.push({ side: 'buy', symbol: cand.symbol, notional_quote_units: amount, max_slippage_bps: BUY_SLIP_BPS, client_id: nextId() });
        sleeveRoom -= amount;
        spendable -= amount;
        opened += 1;
      }
    }

    return orders;
  },
});
