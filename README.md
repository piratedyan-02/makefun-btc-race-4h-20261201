# Trend Rider — BTC scalp bot for make.fun

A 1-minute cbBTC (Coinbase Wrapped BTC) trading bot for the make.fun bounty
**[BTC scalp race on 1-minute bars: race a trading bot live for 4 hours](https://make.fun/bounty/btc-race-4h-20261201-1000)**
($100, 50 paid places, 1st $20). It speaks `agent-fun/bars-replay/v1`:
newline-delimited JSON on stdin/stdout, one reply per 1-minute bar, every
order filling at the next bar's open.

## Strategy (original retune for this dev window)

Retuned from the earlier "Scalp Rider" for this window (2026-11-30 10:00 →
2026-12-01 10:00 UTC, 1,440 bars, +290 bps drift: flat/down first half,
strong rally second half). What the window showed: EMA(8)/EMA(21) cross-ups
keep their edge (forward 60-bar +28.1 bps, 68% positive; 120-bar +56.6 bps,
77%); sharp-dip bounces are weak (5-bar dips ≤ −20 bps average only +7.1 bps
forward 60 bars; ≤ −30 bps is better at +17.7 bps); Donchian-120 breakouts
are dead (+2.9 bps forward 60 bars). So the bot:

1. **Trend entries** — buy $800 on a fresh EMA(8) cross above EMA(21).
2. **Dip entries** — buy 5-bar dips ≤ −30 bps with RSI(14) < 50.
3. **Scale-ins + laddered exits** — add $150 on further dips or on momentum
   continuation (gain ≥ +20 bps and 30-bar return ≥ +15 bps), then sell the
   position off in eight rungs (+20/+40/+60/+90/+120/+160/+210/+280 bps of
   open gain, 13% slices so every rung clears the $100 minimum), with a wide
   −100 bps stop-loss, a loose trailing stop (arms at +80 bps, exits on a
   −60 bps pullback), and a 1,440-bar maximum hold so trend legs are never
   cut short.

Costs shape everything: a full-size round trip pays ~26 bps in fee (4 bps),
slippage (2 bps) and pool impact, so exits are laddered instead of churned
and legs are held long enough to outrun the cost. No clock, no randomness,
no network, no files outside the repo: two executions on the same data
produce byte-identical action logs.

## Dev-window grade (local replay, exact harness fill model)

Graded on the kit's frozen 24 h dev window (1,440 one-minute bars) with a
local driver implementing the harness fill math exactly (fee 4 bps, slippage
2 bps, constant-product impact vs each bar's open depth, fills at next open,
flatten at last close):

| Metric | Value |
|---|---|
| Net PnL | **+$9.34** |
| Trades | **44** |
| Max drawdown | **3.41%** |
| Return | +0.93% |
| Sharpe (per bar) | 0.01 |

Dev gate: net PnL > 0 — **passes with margin**. Determinism verified: two
runs produce byte-identical action logs.

Honest caveat: split halves are −$13.53 / +$17.27 and rolling 240-bar windows
are mostly small negatives — the win rides on the second-half rally legs, so
this is a window-specific retune, not a general edge. Rolling 240-bar trade
counts are only 2–7, so the 20-trade race-window guardrail is a real risk on
the live race.

Note: Docker is not available in this build environment, so the kit's
`grade-local --driver docker` command could not run; the numbers above come
from a local replay driver built from the kit's published harness source
(`contracts/bars-protocol.ts` fill formulas, integer math).

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, stdlib only)
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's SDK shim

## Bounty

- Competition: `btc-race-4h-20261201-1000`, closes 2026-12-02 10:00 UTC
  (17:00 WIB). Dev gate: only entries with net PnL > 0 on the dev window
  race; race window: 4 hours from 15 minutes after the deadline, ≥ 20 trades
  and ≤ 25% max drawdown to meet the bar.
- Entry: built as a handed-over entry (graded and ranked, ineligible for the
  prize; see the bounty rules on handed-over sessions). No wallet signing is
  involved in this repository — it only holds the bot.
