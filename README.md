# makefun-pumpfun-6h-paper-sprint-2

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/its-kinan/makefun-pumpfun-6h-paper-sprint-2/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/its-kinan/makefun-pumpfun-6h-paper-sprint-2/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Late-selective runner: a deterministic paper-trading bot for pump.fun bonding curves. It waits for mature runners — coins 100–300 slots old with 30+ trades from 15+ distinct buyers, 10+ SOL of real reserves, trading at 2x or more of their create price — then exits with room for winners (stop loss −20%, trailing stop once +15%, half take-profit at +25%, 1500-slot hold cap, exit when the creator sells).

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/replay/v2 on stdin/stdout: the harness sends a `hello` message, then one `batch` per slot, and the bot answers each batch with one reply carrying its orders. No network, no clock, no randomness — fully deterministic.

## Strategy

- Entry (age 100–300 slots after create): ≥30 trades, ≥15 distinct non-creator buyers, real SOL reserves ≥ 10 SOL, creator has not sold, price ≥ 2.0x create.
- Stake 0.50 SOL per coin (capped at 1% of real reserves, minimum 0.01 SOL), one buy per coin, at most 5 open positions. Buys use a 300 bps slippage cap so a fill that ran away in the 2-slot latency is refused for free.
- Exits: stop loss −20%, trailing stop −8% from peak once the position is +15%, first take-profit sells half at +25%, hold cap 1500 slots, creator-sell exit. A failed or rejected sell is retried on the next batch instead of orphaning the position.

Dev grade (grade-local, real grader, process driver): net PnL **+0.239 SOL** over 60 round trips, win rate 53.3%, max drawdown 6.3%, guardrails met. Stress 20: median −0.20, p10 −0.69, p90 +0.24 SOL, 12 of 20 copies lost — the dev score leans on this window's own coins, so treat it as a lottery ticket on the fresh final window, not a forecast. An earlier early-entry variant (age ≤ 6 slots) graded −0.320 SOL on the same window and was dropped.

---

<sub>Entered on [make.fun](https://make.fun/?ref=nhxa6mf5&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
