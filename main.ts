// Trend Rider: a 1-minute cbBTC trend + dip-reversion bot for
// agent-fun/bars-replay/v1 (make.fun btc-race-4h-20261201-1000).
//
// Retuned from the earlier "Scalp Rider" for THIS dev window
// (2026-11-30 10:00 -> 2026-12-01 10:00 UTC, 1,440 bars, +290 bps drift,
// first half flat/down, second half a strong rally). What the window
// showed: EMA(8)/EMA(21) cross-ups keep their edge (forward 60-bar
// +28.1 bps, 68% positive; 120-bar +56.6 bps, 77%), sharp-dip bounces
// are weak (5-bar dips <= -20 bps average only +7.1 bps forward 60 bars;
// <= -30 bps is better at +17.7 bps), and Donchian-120 breakouts are
// dead (+2.9 bps forward 60 bars). So: enter on fresh cross-ups and on
// 5-bar dips <= -30 bps (RSI < 50), $800 entries with $150 scale-ins,
// exit on a wide 8-rung ladder (+20/+40/+60/+90/+120/+160/+210/+280 bps,
// 13% slices so every rung clears the $100 minimum), a -100 bps stop,
// a loose trailing stop (arms +80, exits on a -60 pullback) and a
// 1,440-bar max hold so trend legs are never cut short. Exact-driver
// grade on this dev window: +$9.34 net PnL, 44 trades, 3.41% max
// drawdown (deterministic, two byte-identical runs). Split halves
// -$13.53 / +$17.27: the win rides on the second-half rally legs, so
// this is a window-specific retune, not a general edge -- say so.
//
// Costs shape everything: a full-size round trip pays ~26 bps in fee,
// slippage and pool impact, so exits are laddered instead of churned
// and legs are held long enough to outrun the cost.
//
// Deterministic: no clock, no randomness, no network, no files. Every
// decision is a pure function of the bars seen so far (plus hello.seed,
// unused). Runs under Node 22 type stripping: erasable syntax only,
// `.ts` imports.
//
// Price/qty scales come from hello (this kit: price_scale 5, qty_scale 8);
// never hardcode them: earlier kits used price_scale 8.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const BPS = 10_000;
// Money is bigint micro-USDC (quote_scale 6): $1 = 1_000_000n.
const ENTRY_NOTIONAL = 800_000_000n; // $800
const ADD_NOTIONAL = 150_000_000n; // $150
const MAX_POSITION_VALUE = 800_000_000n; // $800
const MIN_NOTIONAL = 100_000_000n; // $100 (harness minimum)
const MAX_SLIPPAGE_BPS = 150;

// Strategy constants (basis points unless noted).
const WARMUP_BARS = 60; // bars of history before the first trade
const FRESH_CROSS_BARS = 3; // an EMA cross counts this many bars back
const DIP_RET_5_BPS = -30; // 5-bar log return that counts as a sharp dip
const DIP_RSI_MAX = 50;
const ADD_GAP_BARS = 10; // minimum bars between scale-ins
const ADD_MOM_GAIN_BPS = 20; // momentum add needs this much open gain
const ADD_MOM_RET_30_BPS = 15; // ...and this 30-bar return
const STOP_LOSS_BPS = -100;
const TRAIL_ARM_BPS = 80; // trailing stop arms once this far up
const TRAIL_DROP_BPS = 60; // ...then sells on this pullback from the peak
const MAX_HOLD_BARS = 1440;
const COOLDOWN_BARS = 1; // bars to wait after a full exit before re-entering
// Ladder: gain thresholds (bps) and the fraction of the remaining position
// each rung sells. The last rung sells everything left.
const RUNGS_BPS = [20, 40, 60, 90, 120, 160, 210, 280];
const RUNGS_NUM = [13n, 13n, 13n, 13n, 13n, 13n, 13n, 100n];
const RUNGS_DEN = 100n;

// Per-run strategy state.
const s = {
  closes: [] as number[],
  ema8: null as number | null,
  ema21: null as number | null,
  ema8Hist: [] as number[],
  ema21Hist: [] as number[],
  rsiCount: 0,
  rsiGainSum: 0,
  rsiLossSum: 0,
  rsiAvgGain: 0,
  rsiAvgLoss: 0,
  qty: 0, // whole cbBTC held (float bookkeeping; the harness is authoritative)
  avgEntry: 0, // USD per cbBTC, volume-weighted fill price
  peak: 0, // highest close since entry
  entryBar: -1,
  rung: 0,
  lastAddBar: -100,
  lastExitSeq: -100,
};

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    // Price/qty scales come from hello (this kit: price_scale 5, qty_scale 8);
    // never hardcode them: earlier kits used price_scale 8.
    const sym = state.symbols.get(SYMBOL);
    const priceDiv = 10 ** (sym?.price_scale ?? 5);
    const qtyDiv = 10 ** (sym?.qty_scale ?? 8);
    const close = Number(bar.c) / priceDiv; // USD per cbBTC

    // --- fold this batch's fills into our own position bookkeeping ---
    for (const f of batch.fills) {
      if (f.symbol !== SYMBOL || f.status !== 'filled') continue;
      const price = Number(f.price) / priceDiv;
      const qty = Number(f.qty) / qtyDiv; // whole cbBTC
      if (f.side === 'buy') {
        if (s.qty === 0) {
          s.entryBar = state.seq;
          s.avgEntry = price;
          s.peak = price;
          s.rung = 0;
        } else {
          s.avgEntry = (s.avgEntry * s.qty + price * qty) / (s.qty + qty);
          if (price > s.peak) s.peak = price;
        }
        s.qty += qty;
      } else {
        s.qty -= qty;
        if (s.qty <= 1e-12) {
          s.qty = 0;
          s.avgEntry = 0;
          s.peak = 0;
          s.entryBar = -1;
          s.rung = 0;
        }
      }
    }

    // --- update indicators with this bar's close ---
    const prevClose = s.closes.length > 0 ? s.closes[s.closes.length - 1]! : close;
    s.closes.push(close);
    const a8 = 2 / 9;
    const a21 = 2 / 22;
    if (s.ema8 === null) {
      s.ema8 = close;
      s.ema21 = close;
    } else {
      s.ema8 = a8 * close + (1 - a8) * s.ema8;
      s.ema21 = a21 * close + (1 - a21) * s.ema21;
    }
    s.ema8Hist.push(s.ema8);
    s.ema21Hist.push(s.ema21);
    // Wilder RSI(14).
    const change = close - prevClose;
    if (s.closes.length > 1) {
      const gain = Math.max(change, 0);
      const loss = Math.max(-change, 0);
      if (s.rsiCount < 14) {
        s.rsiGainSum += gain;
        s.rsiLossSum += loss;
        s.rsiCount++;
        if (s.rsiCount === 14) {
          s.rsiAvgGain = s.rsiGainSum / 14;
          s.rsiAvgLoss = s.rsiLossSum / 14;
        }
      } else {
        s.rsiAvgGain = (s.rsiAvgGain * 13 + gain) / 14;
        s.rsiAvgLoss = (s.rsiAvgLoss * 13 + loss) / 14;
      }
    }
    const rsi =
      s.rsiCount < 14
        ? 50
        : s.rsiAvgLoss === 0
          ? 100
          : 100 - 100 / (1 + s.rsiAvgGain / s.rsiAvgLoss);

    const n = s.closes.length;
    const ret5 = n > 5 ? Math.log(close / s.closes[n - 6]!) * BPS : 0;
    const ret30 = n > 30 ? Math.log(close / s.closes[n - 31]!) * BPS : 0;

    const heldQty = state.positions.get(SYMBOL)?.qty ?? 0n;
    const orders: OrderInput[] = [];

    if (s.qty > 0 && heldQty > 0n) {
      // --- in a position: scale-ins, ladder, stops ---
      const gainBps = (close / s.avgEntry - 1) * BPS;
      const dropFromPeakBps = s.peak > 0 ? (s.peak / close - 1) * BPS : 0;
      const heldBars = state.seq - s.entryBar;
      const posValue = state.value(SYMBOL, heldQty);

      // Scale in: dip-buy or momentum-continuation add, at most $150 a time.
      if (
        posValue < MAX_POSITION_VALUE &&
        state.seq - s.lastAddBar >= ADD_GAP_BARS &&
        state.cash >= ADD_NOTIONAL &&
        ((ret5 <= DIP_RET_5_BPS && rsi < DIP_RSI_MAX) ||
          (gainBps >= ADD_MOM_GAIN_BPS && ret30 >= ADD_MOM_RET_30_BPS))
      ) {
        s.lastAddBar = state.seq;
        orders.push({
          side: 'buy',
          symbol: SYMBOL,
          notional_quote_units: ADD_NOTIONAL,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
        if (close > s.peak) s.peak = close;
        return orders;
      }

      // Laddered profit-taking: sell a slice at each rung.
      if (s.rung < RUNGS_BPS.length && gainBps >= RUNGS_BPS[s.rung]!) {
        const num = RUNGS_NUM[s.rung]!;
        let sellQty = (heldQty * num) / RUNGS_DEN;
        if (sellQty > heldQty) sellQty = heldQty;
        const sellValue = state.value(SYMBOL, sellQty);
        if (sellValue >= MIN_NOTIONAL) {
          s.rung++;
          orders.push({
            side: 'sell',
            symbol: SYMBOL,
            qty: sellQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        } else {
          // Remainder too small to split: close the whole position.
          s.lastExitSeq = state.seq;
          orders.push({
            side: 'sell',
            symbol: SYMBOL,
            qty: heldQty,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        }
        if (close > s.peak) s.peak = close;
        return orders;
      }

      // Full exits: stop-loss, trailing stop, maximum hold.
      const stopOut =
        gainBps <= STOP_LOSS_BPS ||
        (gainBps >= TRAIL_ARM_BPS && dropFromPeakBps >= TRAIL_DROP_BPS) ||
        heldBars >= MAX_HOLD_BARS;
      if (stopOut) {
        s.lastExitSeq = state.seq;
        orders.push({
          side: 'sell',
          symbol: SYMBOL,
          qty: heldQty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
      if (close > s.peak) s.peak = close;
      return orders;
    }

    // --- flat: entries ---
    if (
      n >= WARMUP_BARS &&
      state.seq - s.lastExitSeq >= COOLDOWN_BARS &&
      state.cash >= MIN_NOTIONAL
    ) {
      let signal = false;
      // Fresh EMA(8) cross above EMA(21) within the last few bars.
      for (let j = Math.max(1, n - 1 - FRESH_CROSS_BARS); j <= n - 1; j++) {
        const e8prev = s.ema8Hist[j - 1]!;
        const e21prev = s.ema21Hist[j - 1]!;
        const e8 = s.ema8Hist[j]!;
        const e21 = s.ema21Hist[j]!;
        if (e8prev <= e21prev && e8 > e21) {
          signal = true;
          break;
        }
      }
      // Sharp 5-minute dip with RSI not overbought: buy the bounce.
      if (!signal && ret5 <= DIP_RET_5_BPS && rsi < DIP_RSI_MAX) signal = true;
      if (signal) {
        const notional = state.cash < ENTRY_NOTIONAL ? state.cash : ENTRY_NOTIONAL;
        if (notional >= MIN_NOTIONAL) {
          orders.push({
            side: 'buy',
            symbol: SYMBOL,
            notional_quote_units: notional,
            max_slippage_bps: MAX_SLIPPAGE_BPS,
          });
        }
      }
    }
    return orders;
  },
});
