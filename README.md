# Clean Pump.fun 6H Paper Trading bot

[![make.fun · u-luna-dev-clean-pump-fun-6h-paper-trading-02211280](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)
[![rank](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/ssjeje998-afk/clean-pump-6h-dec25/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)
[![reward](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/ssjeje998-afk/clean-pump-6h-dec25/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)

Bounty: https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280

A deterministic paper-trading bot for the make.fun `pumpfun-replay`
(`pumpfun-forward-6h`) template: 10 SOL of paper money, no network, no real
funds, ranked by net PnL over a future 6-hour pump.fun window.

## Strategy

Clean variant of the same family: slightly smaller tickets, +18% take-profit,
-15% stop, 30-minute time stop, stricter flow filter.

- Rolling 1/3/10-minute price and signed-flow windows are tracked per curve
  from the delivered batches only.
- Entries are small fixed-risk tickets (capped by the 1%-of-real-reserve
  order rule) in liquid curves already moving up on buy-dominated flow, but
  not vertical.
- Exits: take-profit, stop-loss, trailing give-back after a good run,
  momentum collapse, and a hard time stop, so capital keeps rotating and at
  least 20 distinct coins complete a >= 0.01 SOL round trip.
- Late in the window, if the 20-coin minimum bar is not yet safely met, the
  entry filter relaxes to tiny trades on any active liquid curve.
- Portfolio guard: new entries stop after a 25% equity drawdown (except tiny
  bar-filling trades) and everything flattens after 40%.
- Deterministic: no clock, environment, or randomness; ties break by mint
  address, so two executions produce byte-identical action logs.

## Layout

- `main.ts` — the strategy (Node 22, standard library only).
- `vendor/makefun-bot.ts` — the kit's zero-dependency bot shim for the
  `agent-fun/replay/v2` protocol.

## License

MIT — see [LICENSE](LICENSE).
