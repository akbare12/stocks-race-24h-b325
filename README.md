# stocks-race-24h-b325

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b325/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400) [![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/akbare12/stocks-race-24h-b325/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Mean-reversion bot for the tokenized-stock 24-hour race (NVDAX, QQQX, SPYX,
TSLAX). It buys a symbol only when its close is at least 65 bps below the mean
of its prior 120 one-minute closes, sized at 8.7% of equity inside a 74.3%
invested sleeve with a 4.2% cash reserve, respecting the per-symbol weight
room. Positions exit on a +114 bps take-profit, a -166 bps stop, a flip to
45 bps above the mean, or after 153 bars held. A small $6 SPYX pacer
round-trip every 45 bars keeps the filled-trade count moving toward 26 when
dip signals are scarce. Orders carry explicit client ids, buy slippage capped
at 60 bps and sell slippage at 120 bps, all amounts in BigInt quote units.

Run with `node main.ts`; it speaks the bars-replay protocol on stdin/stdout
through the vendored SDK shim in `vendor/makefun-bars.ts`.
