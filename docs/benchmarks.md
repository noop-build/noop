# Benchmarks: tokens per task

Noop's goal is to finish the same task with fewer tokens than the agent would
use on its own. This page lists what we have measured so far, including the
runs where Noop used more.

Last updated 15 December 2026. Benchmarking is ongoing and this page will
change.

## Summary

| Benchmark | Comparison | Sample | Tokens per task | Est. cost | Time |
| --- | --- | --- | --- | --- | --- |
| ShellBench, three tasks | Noop on Cursor vs Cursor alone | 15 attempts per arm | **−31.2%** | −25.1% | −42.3% |
| ShellBench, three tasks | Noop on Codex vs Codex alone | 15 attempts per arm | +3.6% | +10.2% | +0.8% |
| DeepSWE, ofetch circuit breaker | Noop with project context vs without | 3 pairs, all passing | **−42.3%** | not priced | −22.0% |
| DeepSWE, Valibot recursive schemas | Output compression on vs off | 3 pairs, all passing | **−42.2%** | not priced | −31.9% |
| Koota, reading Vitest output | Compressed test reports vs original | 9 pairs | **−62.8%** | not priced | −70.3% |

The largest single saving we have recorded is **71.1% fewer tokens** on one
Valibot run (7,192,954 → 2,079,784 tokens), with the same passing result. It
is one pair, not an average.

These numbers come from small samples on selected tasks. They show what Noop
can save on those tasks. They are not a prediction of average savings, and
they are not official leaderboard scores.

## How we measure

- **Tokens per task** is the total for one attempt: uncached input, cache
  reads, cache writes and output. Output includes reasoning tokens.
- **Estimated cost** applies fixed reference prices to each token category.
  It is a model, not an invoice. Cursor rows use $1.25 per million uncached
  input and cache-write tokens, $0.25 per million cache reads and $6 per
  million output tokens. Codex rows (GPT-6.2 Sol) use $2, $0.10, $2.50 and
  $10.
- **Time** is the agent's elapsed time for the attempt, including tool waits.
- Every attempt counts toward the averages, including attempts with wrong
  answers. Where a row says "all passing", both sides of each pair passed the
  task's verifier.
- All Cursor runs use Cursor Agent on Auto Cost
  (`auto-smart[optimize_for=cost]`).

## ShellBench: Noop against the agent alone

Three ShellBench tasks (a dinner decision, an inbox triage and a market
settlement), five attempts per task per arm, run on local macOS workspaces.
Each Noop bot is compared with the same agent CLI running without Noop.
Measured 8–9 December 2026.

Mean per attempt:

| Arm | Uncached input | Cache read | Output | Total tokens | Est. USD | Seconds |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Cursor alone | 62,918 | 314,914 | 8,000 | 385,831 | 0.2054 | 123.8 |
| Noop on Cursor | 59,176 | 201,233 | 4,915 | 265,324 | 0.1538 | 71.4 |
| Codex alone | 32,600 | 186,291 | 1,685 | 220,576 | 0.1007 | 51.7 |
| Noop on Codex | 37,416 | 189,321 | 1,720 | 228,456 | 0.1110 | 52.1 |

Noop on Cursor against Cursor alone, by task:

| Task | Tokens | Est. cost | Time | Cheaper attempts |
| --- | ---: | ---: | ---: | ---: |
| All | −31.2% | −25.1% | −42.3% | 13 of 15 |
| Dinner | −36.9% | −21.4% | −24.8% | 4 of 5 |
| Inbox | −33.4% | −16.8% | −46.9% | 4 of 5 |
| Market | −27.6% | −30.9% | −46.3% | 5 of 5 |

What this does not show:

- **Codex did not get cheaper.** Noop on Codex cost 10.2% more than Codex
  alone across the three tasks. Only the inbox task was cheaper (−8.4%).
- **Answer quality was lower on one task.** We checked each saved answer
  against four items from the task rubric. Noop on Cursor met all four in 2
  of 15 attempts, against 5 of 15 for Cursor alone. The gap is the inbox
  task, where Noop's answers cited fewer of the required sources. On the two
  attempts where both sides met all four checks, Noop cost 31.0% less and
  took 56.9% less time.
- No official ShellBench judge ran. The four checks are our own reproducible
  proxies for the rubric.
- The two arms ran at different times and under different load, so cache
  warmth and model routing were not controlled.

## DeepSWE: output compression and project context

DeepSWE tasks ask an agent to implement a feature in a real open-source
repository, then grade the patch with hidden tests. We run them through Noop's
Cursor driver in Docker, with the verifier offline in a separate container.

Two parts of Noop are measured here:

- **Output compression.** Long shell and test-runner output is shortened
  before the agent reads it, and the full output is saved to a file the agent
  can open. Noop uses [Agentic Node](https://www.npmjs.com/package/agentic-node)
  and [RTK](https://github.com/rtk-ai/rtk) for this.
- **Project context.** The bot starts with what it already knows about the
  repository, so it spends fewer turns rediscovering it.

Repeated improvements. A row is listed only if every scheduled pair for that
task improved, both sides passed the verifier, and token counts reconciled
with the agent's own usage report:

| Task | What changed | Pairs | Tokens saved | Time saved |
| --- | --- | ---: | ---: | ---: |
| ofetch, per-origin circuit breaker | Project context | 3 | 879,306 (42.3%) | 22.0% |
| Valibot, recursive schemas | Output compression (experimental build) | 3 | 6,926,711 (42.2%) | 31.9% |
| True Myth, iterable combinators | Output compression | 5 | 2,567,664 (22.9%) | 16.6% |
| DynamoDB Toolbox, conditional attributes | Output compression | 2 | 5,510,197 (24.0%) | 20.3% |
| Testem, per-launcher reports | Output compression (experimental build) | 3 | 762,568 (17.2%) | not listed |
| ts-pattern, match each | Output compression | 2 | 182,748 (14.1%) | not listed |
| Kysely, window grouping | Output compression | 2 | 561,019 (9.6%) | not listed |

Reading test output is where compression helps most. On three Koota debugging
tasks, each run three times, the agent needed values printed by a Vitest run.
With compressed reports the values appeared on the first run in 9 of 9 trials
(0 of 9 before). Total tokens fell from 477,130 to 177,623 (62.8%) and time
from 571 to 170 seconds (70.3%). This covers reading diagnostics only. Three
separate end-to-end Koota repairs showed no consistent improvement.

What this does not show:

- **The table above is a selection.** It lists the tasks where every pair
  improved. Across broader sets the result is mixed:
  - In a 60-run study of the experimental compression build (10 tasks, three
    pairs each), total tokens rose 2.8% and passes fell from 24 to 23 of 30.
  - In a nine-task study of the shell hook on Cursor Auto Cost (12–13
    December), the hook arm used 45.9% more tokens than compression without
    the hook. One task, Valibot, accounts for almost all of it. Without
    Valibot the change was +0.7%.
  - An earlier nine-task round (8–9 December) had the hook arm using 20.1%
    fewer tokens than compression alone, and 9.6% more than the stock agent.
- **Pass rates did not move.** Across 176 graded pairs of stock against
  compression, stock passed 130 and compression passed 128.
- The experimental compression build in the Valibot and Testem rows is not
  what ships today. The shipped app includes the shell command wrapper and
  TypeScript edit feedback for Cursor, and RTK when `NOOP_RTK` is set.

## What we are measuring next

- The 62-task Frontier Harness suite (see
  [benchmarks/README.md](../benchmarks/README.md)), run through Noop's own
  agent chain.
- Noop against each agent alone on the same tasks, with pass rate and tokens
  reported together.
- More agents. So far the measured ones are Cursor and Codex.

Per-attempt ledgers for the runs above are not in this repository yet. We
will add them with the next round of results.
