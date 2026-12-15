---
name: verify-event-delivery
description: Rerun and maintain the TLA+ model check of agent-event delivery (orchestration worker outbox -> App Server projection -> app-server daemon events/watch -> desktop client -> renderer, plus the daemon-internal thread watchers). Use when a change touches app-server-daemon daemon.ts pumpEvents / watchEvents / endWatches / stopHost, client.ts watchEvents, watch-retry.ts watchWithRetry, orchestration-host.ts #watch, main.ts watchMobileCompanionThread, message-processor.ts events/read / refresh / waitForEvents / #emit / flushProjection, in-process-runtime.ts drainOutbox / events, runtime-store.ts appendEvents / acknowledgeOutbox, NoopAppServer.shutdown, the main.ts subscribe relay, or useUnifiedAgentChat.ts hydrateThread / subscription; or any event cursor, ACK, outbox, watch-ended, reconnect or runtime-restart logic.
---

# Verify agent-event delivery (TLA+)

**Property.** Every event committed for a thread reaches the renderer in
order with no gap. Side events are delivered exactly once, and resource
snapshots at least once, applied as idempotent upserts. A watch never ends
silently while committed events remain undelivered, and a daemon-internal
thread watcher keeps receiving events across failed watches (it gives up only
loudly, after 5 consecutive failures).

**Harm when broken.** A chat transcript silently misses or duplicates agent
output; a lost `turn.changed` (completed) leaves a turn stuck "in progress" or
an orchestration coordinator never woken.

Files: `verification/formal/event-delivery/` (`EventDelivery.tla`, `*.cfg`,
`run.sh`). Each action in the spec has a comment naming the file and function
it models.

## 1. Does my change touch the verified code?

Covered functions (the `noop app-server` daemon hosts worker and App Server in
one process; Desktop main and the renderer talk to it over its socket):

| File | Functions / regions | Spec action |
| --- | --- | --- |
| `packages/orchestration-worker/src/runtime-store.ts` | `SQLiteRuntimeStore.appendEvents`, `appendEventsWithCorrelations`, module `appendEvents` (sequence = `nextSequence++`), `acknowledgeOutbox` | `Produce`, `Drain` |
| `packages/local-runtime-host/src/in-process-runtime.ts` | `drainOutbox` (ACK, uncapped `bufferedEvents`, `lastDrainedSequence`), returned `events` (prunes consumed entries), `waitForEvents`, `shutdown` | `Drain`, `Refresh`, `Restart` |
| `packages/app-server/src/message-processor.ts` | `#refreshProjection`, `#runRefreshProjection` (`#runtimeCursor`), `#emit` (cursor = last + 1), `request` branch `events/read` (incl. `metadataOnly`), `waitForEvents`, `flushProjection`, `#persistProjection`, constructor projection load | `Refresh`, `SrvRead`, `SrvWake`, `Hydrate1`, `Restart` |
| `packages/app-server/src/index.ts` | `NoopAppServer.shutdown` (flush before `runtime.shutdown`) | `Restart` |
| `packages/app-server/src/transports.ts`, `bounded-queue.ts` | `InProcessAgentProtocolClient.request` -> `BoundedTaskQueue.run` rejection | `SrvReadFail` |
| `packages/desktop/src/app-server-daemon/daemon.ts` | `pumpEvents`, `watchEvents` (batch notify, `failed` end), `endWatches`, `stopHost`, `events/watch` / `events/unwatch` handlers, `peer.onClose` watch abort | `Subscribe`, `SrvRead`, `SrvWrite`, `SrvWake`, `SrvReadFail`, `Drop`, `Restart` |
| `packages/desktop/src/app-server-daemon/client.ts` | `AppServerClient.watchEvents` (outcomes, `failed` -> throw, `onClose` -> `connection-closed`) | `Recv`, `RecvEnded`, `RecvFailed`, `Drop` |
| `packages/desktop/src/app-server-daemon/watch-retry.ts` | `watchWithRetry` (last batch cursor, failure count reset on a batch, backoff, give up after `MAX_CONSECUTIVE_FAILURES`, resolved ends returned) | `IwWrite`, `IwReadFail`, `IwRetry` |
| `packages/desktop/src/app-server-daemon/orchestration-host.ts` | `#watch` (events/subscribe start cursor, `watchWithRetry` over the daemon's internal watch, `.catch` / `.finally`), `stopWatchers`, `resume` | `IwRead`, `IwWrite`, `IwWake`, `IwReadFail`, `IwRetry`, `Restart` |
| `packages/desktop/src/app-server-daemon/protocol.ts` | `events/watch`, `events/watch-batch`, `events/watch-ended`, `WatchEndReason` | frames |
| `packages/desktop/src/main.ts` | `desktop:agent-protocol-subscribe` handler (batch relay, normal end -> `ended: 'runtime-restarted'`, failure -> `error`), `rotateAgentProtocolConnection`, `notifyAgentProtocolSubscriptionsRestarted`; `watchMobileCompanionThread` (same `watchWithRetry` policy as `#watch`, not modeled separately) | `Subscribe`, `RecvEnded`, `RecvFailed`; `Iw*` |
| `packages/unified-chat-ui/src/hooks/useUnifiedAgentChat.ts` | `hydrateThread` (events/read `metadataOnly`, then thread/read), the subscription effect (batch -> `applyEvents` + `cursorRef`, `onEnded`, `onError`) | `Hydrate1`, `Hydrate2`, `Recv`, `RecvEnded`, `RecvFailed` |

Quick check: `git diff --stat <base> -- <files above>` (`<base>` is the commit
your change started from) and then read the hunks: a hunk inside one of the listed functions (or that changes what they
call) means the spec may be stale. Hunks elsewhere in these files do not.
A covered function that moved or was renamed is still covered.

## 2. Run the check

From the repository root:

```bash
verification/formal/event-delivery/run.sh
```

It needs Java 11+ (`java` on PATH or `JAVA_HOME`; `/usr/libexec/java_home -V`
lists JDKs on macOS). It downloads `tla2tools.jar` v1.7.4 once into
`~/.cache/noop-tla/` and verifies its sha256 (the SHA-1 matches the release
notes). The suite takes about 85 s.

Other commands: `run.sh --list`, `run.sh --check <name>` (one check, full TLC
output), `run.sh --mutant <name>`.

## 3. Read the results

One line per check: `OK|UNEXPECTED name expected=... got=... N distinct, Ts
log=...`. `got` is `pass`, the violated invariant, or `EventuallyAllDelivered`
(temporal property). Exit 0 means every check produced its expected outcome.
Expected:

| Check | Expected |
| --- | --- |
| `baseline` | `pass` (344951 distinct states) |
| `read-failure-end` | `pass` (671892 distinct states; the renderer's watch ends loudly with `failed`) |
| `watcher-failure` | `pass` (59236 distinct states; the internal watcher re-watches from its last cursor, or gives up loudly after 5) |
| `mutant-*` | the property listed in section 6 |

Read every TLC result, violation traces and passing runs alike. For a passing
run, confirm the state count matches the
table; a collapse to a few states means an action is never enabled (vacuous
pass). Passing runs give the same count every time; a violating run can stop
after a different number of states (TLC checks temporal properties
periodically), but its outcome does not change. For a violation, the log holds
the trace: `State n: <Action line ...>` lines name the spec action, so map each
step back to the function in the table above.

## 4. Real bug or modeling error?

For every unexpected violation:

1. Rewrite the trace as numbered steps in the code's words (function, file).
2. For each step, re-read the real function: can that code run in that order?
   Check atomicity: the spec splits steps only at `await` boundaries; a step that
   is one synchronous run in the code but two actions in the spec (or the
   reverse) is a modeling error.
3. Check the state values against the code (cursor values, which events a filter
   keeps, when a watch ends and with which reason).
4. If every step is real, it is a code finding: keep the property, record the
   steps under section 7, and confirm cheaply with a throwaway script against
   the real functions (outside the repo) when feasible. Do not weaken a
   property to make a finding disappear.
5. If a step cannot happen in the code, fix the action so it matches the code
   (and cite the function), then rerun.

## 5. Updating the spec for an intended behavior change

1. Edit the actions that model the changed functions so they match the new code;
   keep the file:function comment accurate. Add a constant or a `Mutant` branch
   only for an environment behavior or a realistic break worth keeping.
2. Run the suite. The baseline must still produce its expected outcome; if a
   known finding disappears because the code fixed it, change that check's
   expected outcome in `run.sh` and move the finding to "fixed" in section 7.
3. Keep the mutants able to fail: every property needs at least one check that
   violates it. If a mutant's code was deleted, replace it with the equivalent
   break on the new code.
4. Update the coverage table and sections 3, 6 and 7.
5. Commit the spec change together with the code change, after re-reading
   every covered function the change touches and confirming the spec still
   describes it.

## 6. Bounds, assumptions, mutants

Bounds (`baseline.cfg`): one thread, one renderer subscriber, one internal
watcher, 5 events (ids 3 and 5 are side events, the rest resource snapshots),
3 socket closes, 2 graceful runtime restarts, 0 events/read rejections for the
renderer's watch (1 in `read-failure-end`), 0 for the internal watcher (5 in
`watcher-failure`), retry limit 5. With 0 watcher failures the watcher is left
out (it cannot fall behind); `watcher-failure` sets `Renderer = FALSE`, since
the renderer does not interact with the watcher and would multiply the state
space. `BufCap` (4 in `baseline.cfg`) is read only
by `mutant-buffer-cap`: the code has no cap any more.

Assumptions:
- One projected event per runtime event; projection cursor = journal index.
- The renderer applies `thread/turn/item.changed` as idempotent upserts, so
  re-applying them is harmless. `hydrateThread` reads side events first and
  `thread/read` second, so batches from its cursor can re-apply snapshots that
  `thread/read` already returned. Side events must not repeat.
- The baseline assumes `events/read` never rejects (`read-failure-end` and
  `watcher-failure` drop that).
- The internal watcher is `orchestration-host.ts` `#watch`; its `onEvents`
  runs inside `pumpEvents`' synchronous run (no socket). `main.ts`
  `watchMobileCompanionThread` goes through the socket and `client.ts`
  `watchEvents`, but its retry policy is the same `watchWithRetry`, so it is
  not modeled separately. On a restart the watcher is aborted and `resume()`
  re-arms it from the thread's latest event (events flushed at shutdown are not
  replayed to it, by design); a watcher that gave up stays stopped in the model.
  The backoff delays are not modeled, only that a retry eventually runs.
- A socket close loses every unread notification; the socket keeps order.
- A restart is graceful and atomic: `stopHost` (endWatches, shutdown with
  flush), then the next host reloads. Only daemon-initiated `endWatches` is
  modeled; the Desktop-initiated `rotateAgentProtocolConnection` path ends the
  same way (renderer re-hydrates).
- System steps are weakly fair; producing, socket closes, rejections and
  restarts are not, and are bounded.

Mutants:

| `--mutant` | Realistic break it mirrors | Expected |
| --- | --- | --- |
| `buffer-cap` | `drainOutbox` splices `bufferedEvents` above a cap again (the code before the finding 1 fix; `BufCap = 4` < 5 events) | `ProjectionComplete` |
| `watcher-gives-up` | the internal watcher drops on its first failed watch (the code before the finding 2 fix; runs on `watcher-failure.cfg`) | `NoSilentEnd` |
| `server-gte` | `events/read` filters `>= after` instead of `> after` | `SideEventsExactlyOnce` |
| `subscribe-without-cursor` | the subscribe path drops the cursor, so `pumpEvents` reads from `'0'` | `SideEventsExactlyOnce` |
| `hydrate-thread-read-first` | `hydrateThread` runs `thread/read` before the side-event `events/read` | `SubscriberNoGap` |
| `daemon-failed-no-notify` | `watchEvents`' catch ends the pump without `events/watch-ended` (runs on `read-failure-end.cfg`) | `NoSilentEnd` |
| `restart-before-flush` | shutdown persists without a final refresh | `ProjectionComplete` |
| `server-lost-wakeup` | `waitForEvents` drops its "already has events" pre-check | `EventuallyAllDelivered` |

Not covered:
- Crash restarts (projection reloaded from the throttled save, cursor reuse,
  `#interruptStaleTurns`) and a daemon that dies with its runtime.
- Driver events emitted during shutdown.
- Item snapshot coalescing in `#emit` and the load-time filter.
- Multiple threads or subscribers, and ingress queue contention as such.
- What the coordinator does with the events (`handleTurnSettled`, approval
  timers) beyond receiving them; `settledTurnIds` and the approval timers live
  in `#watch`'s closure and so carry over a retry, by code reading.
- The CLI `noop exec` watch (`cli/noop.ts`).
- Unbounded memory: `bufferedEvents` now grows until a reader consumes it.
- `events/subscribe` start cursors; renderer reducers beyond the upsert
  assumption (e.g. `setWarnings` appends, so every re-hydrate re-applies all side
  events from 0 and can duplicate warnings on screen); user unsubscribe; the
  cloud path.

## 7. Findings

No open findings. Both findings below are fixed; they are kept as the reason
the `buffer-cap` and `watcher-gives-up` mutants exist.

**Finding 1, gap after the in-memory buffer cap: fixed** (now
`mutant-buffer-cap`, `ProjectionComplete`). Was: `in-process-runtime.ts`
`drainOutbox` ACKed events out of the durable outbox into `bufferedEvents`,
then spliced the oldest above `MAX_IN_MEMORY_BUFFERED_EVENTS` (8192).
`bufferedEvents` is consumed only by `events()`, which the App Server calls on
reader requests, so a long turn with no reader lost its earliest events for
good and `#runtimeCursor` skipped them. Fix: the cap and the constant are
deleted; `events()` already prunes consumed entries. `Drain` no longer caps
(`Cap` is the identity unless `Mutant = "buffer-cap"`).

**Finding 2, daemon-internal watchers dropped on a failed watch: fixed** (now
`watcher-failure` passes, `mutant-watcher-gives-up` violates `NoSilentEnd`).
Was: when `daemon.ts` `pumpEvents` threw (e.g. `events/read` rejected with the
ingress queue overloaded), `orchestration-host.ts` `#watch` only logged
`[orchestration] thread watcher failed` and deleted the watcher, so the
coordinator got no later `turn.changed` until a runtime restart's `resume()`;
`main.ts` `watchMobileCompanionThread` did the same and the phone stopped
updating. Fix: both run their watch through `watch-retry.ts`
`watchWithRetry`, which on a rejection (signal not aborted) re-watches from the
last batch cursor after 1 s, 2 s, 4 s, 8 s, resets its failure
count when a watch delivers a batch, and after 5 consecutive failures rethrows
so the caller's log and cleanup run. Resolved ends (`runtime-restarted`,
`runtime-stopped`, `daemon-shutdown`, `connection-closed`, abort) are returned
unchanged and still re-armed by `resume()`. `InternalEventWatch` now passes
`{ cursor, events }` batches like `client.ts` `watchEvents`, so the helper can
record the cursor. The renderer's own watch is unchanged: a failure there still
ends loudly (`read-failure-end`).
