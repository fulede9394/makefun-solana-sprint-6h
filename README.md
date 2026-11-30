[![make.fun](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/fulede9394/makefun-solana-sprint-6h/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/fulede9394/makefun-solana-sprint-6h/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

# Tidepool — 6-hour Solana memecoin paper-trading bot

Entry for [$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) ($2, winner-take-all, pumpfun-replay/v2).

A bot for the pump.fun bonding-curve replay: 10 SOL of paper money, at most
5 open positions, one small stake per coin. It buys only fresh launches that
pass a creator check (the creator barely bought in and has not sold), show
several distinct buyers with real SOL flowing in, and have already risen a
little off their create price; then it exits on a +25% take-profit, a -7%
stop, an 8% trailing pullback once +12% up, a creator dump, or a 36-minute
hold limit. No adds, no chasing: breadth over concentration, because the
guardrail needs at least 20 coins with 0.01+ SOL round trips.

`main.ts` speaks `agent-fun/replay/v2` through the vendored SDK shim in
`vendor/` (byte-for-byte copy of the kit's `sdk/ts/makefun-bot.ts`).
Deterministic: no clock, no environment, no randomness.

Dev-window measurement (kit's 24h dev data, `grade-local --driver process`):
pilot momentum -9.49 SOL, pilot reversion -4.07 SOL, pilot sniper -0.46 SOL,
hold-cash 0 SOL. Tidepool's own dev grade is in the build report; the dev
window is brutal for every family, and the final 6h window is a fresh sample,
so a positive dev score is a weak signal either way.
