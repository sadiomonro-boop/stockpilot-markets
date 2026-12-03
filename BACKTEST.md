# Backtest — strategy v1 vs v2 (Day 3, ETHGlobal Agentic Markets)

Replays the live StockPilot strategy over its own recorded history and
compares the v1 fixed-size rule against the v2 liquidity-aware sizing
rule (≤1% price-impact cap, Day-2 Uniswap pool). Run it yourself:

```bash
cd agent
npm run backtest   # prints the comparison table + determinism self-check
npm test           # includes backtest + sizing unit tests
```

## Data — real, not invented

- Source: the live agent's recorded daily NAV closes, cycles 1–23
  (14 Nov–2 Dec 2026), in `agent/data/backtest-prices.json`. Every close
  is a real Chainlink total-return NAV quote the live agent actually
  traded on. Cycles 1–5 are same-day (14 Nov) warm-up runs with
  identical closes; the daily cycles run 15 Nov–2 Dec.
- Reported window: the last 2 weeks, **cycles 10–23 (19 Nov–2 Dec
  2026, 14 daily closes)**. Cycles 1–9 are warm-up (momentum needs
  history; the live agent's first trades also land there).
- Sizing pool (v2 only): the Day-2 snapshot state — Uniswap v3 WETH/USDC
  0.3% pool `0x46880b40…25F4Ad` on Base Sepolia, block 66706904,
  tick 193071, liquidity 541,083,441,415,564. The 1% cap on this pool
  is a **$347.53** maximum notional per trade
  ($100 → 0.29% impact, $1,000 → 2.88%).

## Method

Both variants replay the same closes with the same rules (signals →
targets → rebalance plan → fills at NAV, from a fresh $10,000 empty
portfolio). The ONLY difference is the sizing step: v2 runs
`sizeTrades()` against the Day-2 pool after the rebalance plan; v1
does not. Any gap between the two is therefore the sizing effect, not
a different signal.

Sanity anchor: the v1 replay reproduces the live agent **exactly** —
30 trades over cycles 1–23, with the same per-cycle counts
(10 in cycle 1, then 2/2/5/1/1/3/3/2/1 in cycles
12/14/15/16/17/18/19/22/23) and the same end value ($9,574.42). If
that anchor ever breaks, the comparison is void.

## Results — the 2-week window (cycles 10–23)

| Metric | v1 (fixed-size) | v2 (liquidity-aware) |
|---|---|---|
| Start value (end of cycle 9) | $9,715.47 | $9,715.47 |
| End value (2 Dec) | $9,574.42 | $9,574.42 |
| **PnL (window)** | **−$141.05 (−1.45%)** | **−$141.05 (−1.45%)** |
| PnL (full 23 cycles) | −$425.58 (−4.26%) | −$425.58 (−4.26%) |
| Trades (window) | 20 (9 buys / 11 sells) | 20 (9 buys / 11 sells) |
| Win rate (sells beating avg cost) | 9.09% (1W / 10L) | 9.09% (1W / 10L) |
| Max drawdown (window) | $866.81 (8.92%) | $866.81 (8.92%) |
| Turnover (window) | $2,589.99 | $2,589.99 |
| Liquidity-cap hits | n/a | **0 / 20 (0%)** |
| Total trades (23 cycles) | 30 | 60 |

Daily portfolio values (identical for v1 and v2 on every day):

| Cycle | Date | Value | Cycle | Date | Value |
|---|---|---|---|---|---|
| 9 | 18 Nov | $9,715.47 | 17 | 26 Nov | $9,087.80 |
| 10 | 19 Nov | $9,681.43 | 18 | 27 Nov | $9,152.18 |
| 11 | 20 Nov | $9,288.27 | 19 | 28 Nov | $9,289.75 |
| 12 | 21 Nov | $8,848.66 | 20 | 29 Nov | $9,289.75 |
| 13 | 22 Nov | $8,848.66 | 21 | 30 Nov | $9,381.21 |
| 14 | 23 Nov | $9,009.76 | 22 | 1 Dec | $9,499.84 |
| 15 | 24 Nov | $9,404.16 | 23 | 2 Dec | $9,574.42 |
| 16 | 25 Nov | $9,001.20 | | | |

The trough ($8,848.66, 21–22 Nov) against the $9,715.47 peak is the
8.92% max drawdown; the portfolio then recovered $725.76 into 2 Dec
but did not get back to the window start.

## Is v2 worse than v1 anywhere? — plainly: no, not in this window; yes, in one place outside it

**Inside the 2-week window, v2 is exactly equal to v1 on every metric.**
That is not a rounding coincidence: the largest window trade was
**$237.82** (median $111.52, smallest $92.70) — every rebalance trade
the strategy generates in normal operation fits under the $347.53
cap, so the cap never binds (0/20) and the two portfolios hold
identical values on all 14 days. The liquidity cap is a guardrail
that did not fire, not a drag.

**Outside the window, v2 IS worse in one measurable way: capital
deployment speed.** The cycle-1 initial allocation wants ten ~$950
buys; v2 caps all ten to $347.53 (10/10 capped — the only cap hits in
the whole replay, 10 of 60 planned trades overall, 16.7%), so the $9,500
allocation is drip-fed over cycles 1–4 (10 trades per cycle, 30
catch-up trades the v1 run never makes) instead of completing in
cycle 1. Total trades double: 60 vs 30. In production each extra
trade is also an extra on-chain journal write. In THIS replay the
delay cost exactly $0 — prices were flat while the catch-up ran
(cycles 1–6 closes are identical), so both variants end at the same
$9,574.42 — but in a moving market a 3-cycle deployment delay would
cost (or gain) the drift over those cycles. That is the real price of
the guardrail, and it is why the sizing rule keeps the v1 turnover
cap alongside it rather than replacing it.

**The bad number belongs to both variants equally: the 9.09% win
rate.** Only 1 of 11 window sells beat its position's average cost.
That is a property of the v1 momentum/rebalance signal in a down-then-
recovering fortnight (the portfolio fell 8.92% peak-to-trough before
recovering), not a v2 regression — v2 changes sizes, never signals,
and the signals are what lost. With 11 sells the win rate is also a
small sample: one more win would move it to 18%. It is reported as
measured, not smoothed.

## Caveats (read before quoting any number above)

- Stock trades are **paper**, simulated against real NAV quotes with
  zero fees and zero slippage. Real fills would be worse.
- The Uniswap pool is a **liquidity proxy for sizing**, not the traded
  market: the B20 stocks have no Sepolia pools (0/10 contracts on
  Sepolia — see FEASIBILITY.md), so the cap measures "what the testnet
  execution layer could absorb", not real stock-market impact.
- 14 closes is a small sample and one down-week dominates it. Win rate
  and PnL here are indicative, not proof of anything about future
  performance. Past paper performance says nothing about future results.
- The Day-2 pool is thin testnet liquidity; a mainnet pool would give
  a far larger cap, and a thinner pool a smaller one. The cap is
  recomputed from whatever snapshot the agent holds — it is not a
  hardcoded $347.53 in the strategy (only in this report, for this pool).
  Sensitivity, for scale: halving the pool's liquidity would roughly
  halve the cap to ~$174 (impact is near-linear in notional at these
  sizes: $100 → 0.29%, $200 → 0.58%), which would start binding on the
  larger rebalance trades in this same window.
- Determinism: the replay is pure over the fixture + pool state.
  Running it twice yields byte-identical results (checked by
  `npm run backtest` and by `backtest.test.ts`).
