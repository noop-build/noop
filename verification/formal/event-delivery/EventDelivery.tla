---------------------------- MODULE EventDelivery ----------------------------
(***************************************************************************)
(* Agent-event delivery from the orchestration worker to one desktop      *)
(* renderer subscriber and one daemon-internal thread watcher, for one    *)
(* thread, across daemon socket closes, ACK of the worker outbox,          *)
(* events/read rejections and graceful runtime restarts.                   *)
(*                                                                         *)
(* Path (the `noop app-server` daemon hosts worker and App Server in one   *)
(* process):                                                               *)
(*   driver event -> runtime-store.ts appendEvents (outbox, sequence)      *)
(*   -> in-process-runtime.ts drainOutbox (acknowledgeOutbox = ACK, then   *)
(*      bufferedEvents, uncapped; events() prunes consumed entries)        *)
(*   -> message-processor.ts #runRefreshProjection (#runtimeCursor,        *)
(*      #emit assigns the projection cursor)                               *)
(*   -> app-server-daemon/daemon.ts pumpEvents (events/read after          *)
(*      position, onEvents, waitForEvents) inside watchEvents, which       *)
(*      notifies events/watch-batch, or events/watch-ended 'failed' when   *)
(*      the pump throws; endWatches notifies events/watch-ended            *)
(*      'runtime-restarted'                                                *)
(*   -> app-server-daemon/client.ts AppServerClient.watchEvents -> main.ts *)
(*      desktop:agent-protocol-subscribe relays batches, a normal end as   *)
(*      `ended: 'runtime-restarted'`, a failure as `error`                 *)
(*   -> useUnifiedAgentChat.ts: batches -> applyEvents + cursorRef; ended  *)
(*      -> hydrateThread (events/read metadataOnly, then thread/read) and  *)
(*      resubscribe from the fresh cursor; error -> disconnected.          *)
(* Internal watcher (orchestration-host.ts #watch; main.ts                 *)
(* watchMobileCompanionThread has the same policy): watch-retry.ts         *)
(* watchWithRetry around the daemon's internal watch (pumpEvents); a       *)
(* failed watch re-watches from its last batch cursor after a backoff.     *)
(*                                                                         *)
(* Each action is one synchronous JS segment between two awaits.           *)
(* Events are identified by a global id (the real eventId); the            *)
(* projection cursor of journal[i] is i, as #emit assigns last + 1.        *)
(* Meta = ids of side events (warning, usage, approval, userInput); every  *)
(* other id is a resource snapshot (thread/turn/item.changed), which       *)
(* thread/read already contains and the renderer applies as an upsert.     *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets

CONSTANTS
  MaxEvents,        \* events the driver produces in total (all boots)
  Meta,             \* ids that are side events (events/read metadataOnly keeps them)
  BufCap,           \* the deleted MAX_IN_MEMORY_BUFFERED_EVENTS, scaled down (Mutant "buffer-cap" only)
  MaxDrops,         \* daemon socket closes while the daemon stays up
  MaxRestarts,      \* graceful runtime restarts (daemon stopHost/startHost)
  MaxReadFailures,  \* events/read rejections inside pumpEvents (e.g. queue_overloaded)
  MaxWatchFailures, \* events/read rejections inside the internal watcher's pumpEvents
  RetryLimit,       \* watch-retry.ts MAX_CONSECUTIVE_FAILURES
  Renderer,         \* FALSE leaves the renderer subscriber out (watcher-only checks)
  Mutant            \* "none" models the current code; see run.sh --list

VARIABLES
  produced,      \* ghost: ids the worker committed to its outbox, all boots, in order
  nextId,        \* ghost: next event id
  outbox,        \* runtime-store.ts state.events above acknowledgedThrough: <<[id, seq]>>
  nextSeq,       \* runtime-store.ts state.nextSequence (restarts at 1 every boot)
  buffer,        \* in-process-runtime.ts bufferedEvents: <<[id, seq]>>
  lastDrained,   \* in-process-runtime.ts lastDrainedSequence
  runtimeCursor, \* message-processor.ts #runtimeCursor (worker sequence)
  journal,       \* message-processor.ts projection.events: <<id>>, cursor = index
  srv,           \* daemon.ts pumpEvents locals for the renderer's watch
  chan,          \* daemon -> client socket notifications for that watch, unread: <<frame>>
  sub,           \* renderer subscriber: useUnifiedAgentChat.ts + main.ts subscription
  view,          \* ghost: journal indexes reflected in the renderer's state
  metaLog,       \* ghost: side-event indexes applyEvents applied since the last hydrate
  iw,            \* internal watcher: its pumpEvents locals + watchWithRetry failures
  drops, restarts, readFailures, watchFailures

storeVars == <<produced, nextId, outbox, nextSeq, buffer, lastDrained,
               runtimeCursor, journal>>
subVars == <<sub, view, metaLog>>
envVars == <<drops, restarts, readFailures, watchFailures>>
vars == <<storeVars, srv, chan, subVars, iw, envVars>>

Frame(k, lo, hi) == [kind |-> k, lo |-> lo, hi |-> hi]
ENDED  == Frame("ended", 0, 0)   \* events/watch-ended runtime-restarted, or the socket closed
FAILED == Frame("failed", 0, 0)  \* events/watch-ended failed

Ids(s) == [i \in 1..Len(s) |-> s[i].id]
After(s, c) == SelectSeq(s, LAMBDA e: e.seq > c)
\* in-process-runtime.ts drainOutbox pushes with no cap. Mutant "buffer-cap"
\* reintroduces the deleted splice of the oldest entries above the cap.
Cap(s) == IF Mutant = "buffer-cap" /\ Len(s) > BufCap
            THEN SubSeq(s, Len(s) - BufCap + 1, Len(s)) ELSE s
IsPrefix(a, b) == Len(a) <= Len(b) /\ a = SubSeq(b, 1, Len(a))
Range(lo, hi) == [k \in 1..(IF hi >= lo THEN hi - lo + 1 ELSE 0) |-> lo + k - 1]
MetaIdx(lo, hi) == SelectSeq(Range(lo, hi), LAMBDA i: journal[i] \in Meta)
MetaSet(lo, hi) == {i \in lo..hi : journal[i] \in Meta}
SnapSet(lo, hi) == {i \in lo..hi : journal[i] \notin Meta}

\* Committed to the worker but not yet projected.
Pending == Ids(After(buffer, runtimeCursor)) \o Ids(outbox)

NoPump == [phase |-> "none", position |-> 0, start |-> 0, resultLo |-> 0,
           resultHi |-> 0, waitBase |-> 0]

\* An internal watch armed at `pos` (orchestration-host.ts #watch: events/subscribe
\* cursor = the thread's latest event, then watchWithRetry -> pumpEvents).
IwArmed(pos) == [phase |-> "read", position |-> pos, resultHi |-> 0, failures |-> 0]
\* Checks with MaxWatchFailures = 0 leave the watcher out: without failures it
\* cannot fall behind, and it would only multiply the state space.
IwOff == [phase |-> "off", position |-> 0, resultHi |-> 0, failures |-> 0]

Init ==
  /\ produced = <<>>
  /\ nextId = 1
  /\ outbox = <<>>
  /\ nextSeq = 1
  /\ buffer = <<>>
  /\ lastDrained = 0
  /\ runtimeCursor = 0
  /\ journal = <<>>
  /\ srv = NoPump
  /\ chan = <<>>
  \* The renderer opens the thread: useUnifiedAgentChat.ts hydrateThread, then subscribe.
  \* With Renderer = FALSE it stays "off" and none of its actions is enabled.
  /\ sub = [pc |-> IF Renderer THEN "hydrate1" ELSE "off", cursor |-> 0, evAt |-> 0, thAt |-> 0]
  /\ view = {}
  /\ metaLog = <<>>
  /\ iw = IF MaxWatchFailures > 0 THEN IwArmed(0) ELSE IwOff
  /\ drops = 0
  /\ restarts = 0
  /\ readFailures = 0
  /\ watchFailures = 0

-----------------------------------------------------------------------------
(* Worker *)

\* orchestration-worker index.ts #driverEventPump -> runtime-store.ts
\* SQLiteRuntimeStore.appendEvents / appendEvents(): sequence = nextSequence++.
Produce ==
  /\ nextId <= MaxEvents
  /\ produced' = Append(produced, nextId)
  /\ outbox' = Append(outbox, [id |-> nextId, seq |-> nextSeq])
  /\ nextId' = nextId + 1
  /\ nextSeq' = nextSeq + 1
  /\ UNCHANGED <<buffer, lastDrained, runtimeCursor, journal, srv, chan,
                 subVars, iw, envVars>>

\* in-process-runtime.ts drainOutbox: store.acknowledgeOutbox() ACKs and removes
\* the whole outbox, then (after its await) pushes into bufferedEvents (no cap;
\* Cap is the identity unless Mutant "buffer-cap").
\* One step: readers (events(), waitForEvents) await flushChain, so they never
\* see the state between the ACK and the push.
Drain ==
  /\ outbox /= <<>>
  /\ buffer' = Cap(buffer \o After(outbox, lastDrained))
  /\ lastDrained' = outbox[Len(outbox)].seq
  /\ outbox' = <<>>
  /\ UNCHANGED <<produced, nextId, nextSeq, runtimeCursor, journal, srv, chan,
                 subVars, iw, envVars>>

-----------------------------------------------------------------------------
(* App Server projection *)

\* message-processor.ts #runRefreshProjection over in-process-runtime.ts events():
\* matching = bufferedEvents above #runtimeCursor, prune below it, project each
\* event with #emit (cursor = last + 1), then #runtimeCursor = batch cursor.
\* Refreshes are serialized by #refreshing. Assumes one projected event per
\* runtime event (#projectRuntimeEvent fan-out and item snapshot coalescing are
\* not modeled).
Refresh ==
  LET m == After(buffer, runtimeCursor) IN
  /\ m /= <<>>
  /\ journal' = journal \o Ids(m)
  /\ runtimeCursor' = m[Len(m)].seq
  /\ buffer' = m
  /\ UNCHANGED <<produced, nextId, outbox, nextSeq, lastDrained, srv, chan,
                 subVars, iw, envVars>>

-----------------------------------------------------------------------------
(* Daemon watch: app-server-daemon/daemon.ts pumpEvents inside watchEvents *)

\* pumpEvents: `await client.request(events/read {cursor: position})`;
\* message-processor.ts 'events/read' returns events with cursor > after and
\* result cursor = projection.events.at(-1)?.cursor ?? '0'.
SrvRead ==
  LET from == IF Mutant = "server-gte" THEN srv.position ELSE srv.position + 1
      lo   == IF from < 1 THEN 1 ELSE from
  IN
  /\ srv.phase = "read"
  /\ srv' = [srv EXCEPT !.phase = "write", !.resultLo = lo,
                        !.resultHi = Len(journal)]
  /\ UNCHANGED <<storeVars, chan, subVars, iw, envVars>>

\* The events/read request rejects or answers an error (BoundedTaskQueue.run
\* 'queue_overloaded' / 'connection_closed', 'Thread does not exist'):
\* pumpEvents throws; watchEvents' catch notifies events/watch-ended 'failed'
\* (Mutant "daemon-failed-no-notify": the catch notifies nothing).
SrvReadFail ==
  /\ srv.phase = "read"
  /\ readFailures < MaxReadFailures
  /\ chan' = IF Mutant = "daemon-failed-no-notify" THEN chan ELSE Append(chan, FAILED)
  /\ srv' = NoPump
  /\ readFailures' = readFailures + 1
  /\ UNCHANGED <<storeVars, subVars, iw, drops, restarts, watchFailures>>

\* pumpEvents after the events/read await, one synchronous run: if events,
\* position = result.cursor and onEvents (watchEvents notifies
\* events/watch-batch); then call client.waitForEvents.
SrvWrite ==
  /\ srv.phase = "write"
  /\ IF srv.resultLo <= srv.resultHi
       THEN /\ chan' = Append(chan, Frame("batch", srv.resultLo, srv.resultHi))
            /\ srv' = [srv EXCEPT !.position = srv.resultHi, !.phase = "wait",
                                  !.waitBase = Len(journal)]
       ELSE /\ chan' = chan
            /\ srv' = [srv EXCEPT !.phase = "wait", !.waitBase = Len(journal)]
  /\ UNCHANGED <<storeVars, subVars, iw, envVars>>

\* message-processor.ts waitForEvents: refresh, return if any projected event has
\* cursor > after, else wait for a signal and loop. (Mutant "server-lost-wakeup"
\* drops the hasEvents pre-check: it only wakes for events emitted after the call.)
SrvWake ==
  /\ srv.phase = "wait"
  /\ IF Mutant = "server-lost-wakeup" THEN Len(journal) > srv.waitBase
                                      ELSE Len(journal) > srv.position
  /\ srv' = [srv EXCEPT !.phase = "read"]
  /\ UNCHANGED <<storeVars, chan, subVars, iw, envVars>>

\* The client's socket to the daemon closes while the daemon stays up: unread
\* notifications are lost; daemon.ts peer.onClose aborts the connection's
\* watches; client.ts watchEvents resolves 'connection-closed', which main.ts
\* relays as `ended: 'runtime-restarted'`.
Drop ==
  /\ sub.pc = "watching"
  /\ drops < MaxDrops
  /\ chan' = <<ENDED>>
  /\ srv' = NoPump
  /\ drops' = drops + 1
  /\ UNCHANGED <<storeVars, subVars, iw, restarts, readFailures, watchFailures>>

-----------------------------------------------------------------------------
(* Renderer subscriber: useUnifiedAgentChat.ts, through main.ts and client.ts *)

\* hydrateThread, first await: `client.request('events/read', {threadId,
\* metadataOnly: true})` (all side events, cursor = last projected cursor).
\* (Mutant "hydrate-thread-read-first": thread/read runs first.)
Hydrate1 ==
  /\ sub.pc = "hydrate1"
  /\ sub' = IF Mutant = "hydrate-thread-read-first"
              THEN [sub EXCEPT !.pc = "hydrate2", !.thAt = Len(journal)]
              ELSE [sub EXCEPT !.pc = "hydrate2", !.evAt = Len(journal)]
  /\ UNCHANGED <<storeVars, srv, chan, view, metaLog, iw, envVars>>

\* hydrateThread, second await: readThread (thread/read: every turn and item so
\* far replaces the selected thread), then applyEvents(side events) and
\* cursorRef = the events/read cursor. Then streamEpoch / the effect subscribes.
Hydrate2 ==
  LET ev == IF Mutant = "hydrate-thread-read-first" THEN Len(journal) ELSE sub.evAt
      th == IF Mutant = "hydrate-thread-read-first" THEN sub.thAt ELSE Len(journal)
  IN
  /\ sub.pc = "hydrate2"
  /\ view' = MetaSet(1, ev) \cup SnapSet(1, th)
  /\ metaLog' = MetaIdx(1, ev)
  /\ sub' = [sub EXCEPT !.pc = "subscribe", !.cursor = ev, !.evAt = ev, !.thAt = th]
  /\ UNCHANGED <<storeVars, srv, chan, iw, envVars>>

\* client.subscribe -> main.ts desktop:agent-protocol-subscribe -> client.ts
\* watchEvents (events/watch {cursor}) -> daemon.ts watchEvents starts pumpEvents
\* at that cursor. (Mutant "subscribe-without-cursor": the cursor is not passed,
\* so the daemon reads from '0'.)
Subscribe ==
  LET start == IF Mutant = "subscribe-without-cursor" THEN 0 ELSE sub.cursor IN
  /\ sub.pc = "subscribe"
  /\ srv' = [NoPump EXCEPT !.phase = "read", !.position = start, !.start = start]
  /\ chan' = <<>>
  /\ sub' = [sub EXCEPT !.pc = "watching"]
  /\ UNCHANGED <<storeVars, view, metaLog, iw, envVars>>

\* events/watch-batch -> client.ts onEvents -> main.ts sends events/batch ->
\* useUnifiedAgentChat.ts: applyEvents(events), cursorRef = params.cursor.
Recv ==
  LET f == Head(chan) IN
  /\ sub.pc = "watching"
  /\ chan /= <<>>
  /\ f.kind = "batch"
  /\ view' = view \cup {i \in f.lo..f.hi : TRUE}
  /\ metaLog' = metaLog \o MetaIdx(f.lo, f.hi)
  /\ sub' = [sub EXCEPT !.cursor = f.hi]
  /\ chan' = Tail(chan)
  /\ UNCHANGED <<storeVars, srv, iw, envVars>>

\* events/watch-ended (runtime-restarted) or socket close: watchEvents resolves,
\* main.ts sends `ended: 'runtime-restarted'`, the renderer resets and runs
\* hydrateThread again before resubscribing.
RecvEnded ==
  /\ sub.pc = "watching"
  /\ chan /= <<>>
  /\ Head(chan).kind = "ended"
  /\ sub' = [sub EXCEPT !.pc = "hydrate1"]
  /\ chan' = <<>>
  /\ UNCHANGED <<storeVars, srv, view, metaLog, iw, envVars>>

\* events/watch-ended (failed): watchEvents throws, main.ts sends `error`, the
\* renderer shows the stream as disconnected (a loud end; no resubscribe).
RecvFailed ==
  /\ sub.pc = "watching"
  /\ chan /= <<>>
  /\ Head(chan).kind = "failed"
  /\ sub' = [sub EXCEPT !.pc = "failed"]
  /\ chan' = <<>>
  /\ UNCHANGED <<storeVars, srv, view, metaLog, iw, envVars>>

-----------------------------------------------------------------------------
(* Daemon-internal watcher: orchestration-host.ts #watch (main.ts            *)
(* watchMobileCompanionThread uses the same watch-retry.ts watchWithRetry).  *)
(* Its onEvents runs inside pumpEvents' synchronous run, so a batch reaches  *)
(* the coordinator in IwWrite. No socket: connection-closed and runtime      *)
(* restarts are normal ends that resume() re-arms (see Restart).             *)

\* daemon.ts pumpEvents (internal watch): `await client.request(events/read
\* {cursor: position})`; the result is fixed when the request runs.
IwRead ==
  /\ iw.phase = "read"
  /\ iw' = [iw EXCEPT !.phase = "write", !.resultHi = Len(journal)]
  /\ UNCHANGED <<storeVars, srv, chan, subVars, envVars>>

\* pumpEvents after the events/read await: if events, position = result.cursor
\* and onEvents -> watchWithRetry records the batch cursor, resets its failure
\* count, and #watch's handler reports turn changes; then client.waitForEvents.
IwWrite ==
  /\ iw.phase = "write"
  /\ iw' = IF iw.resultHi > iw.position
             THEN [iw EXCEPT !.phase = "wait", !.position = iw.resultHi, !.failures = 0]
             ELSE [iw EXCEPT !.phase = "wait"]
  /\ UNCHANGED <<storeVars, srv, chan, subVars, envVars>>

\* message-processor.ts waitForEvents returns once a projected event is past position.
IwWake ==
  /\ iw.phase = "wait"
  /\ Len(journal) > iw.position
  /\ iw' = [iw EXCEPT !.phase = "read"]
  /\ UNCHANGED <<storeVars, srv, chan, subVars, envVars>>

\* The events/read rejects: pumpEvents throws, the internal watch rejects, and
\* watch-retry.ts watchWithRetry's catch (one synchronous run up to its delay
\* await) counts the failure: below RetryLimit it backs off; at RetryLimit it
\* rethrows and #watch's .catch logs and drops the watcher (a loud end).
\* Mutant "watcher-gives-up": the code before watchWithRetry, which dropped the
\* watcher on the first failure.
IwReadFail ==
  /\ iw.phase = "read"
  /\ watchFailures < MaxWatchFailures
  /\ iw' = [iw EXCEPT !.failures = iw.failures + 1,
                       !.phase = IF Mutant = "watcher-gives-up" \/ iw.failures + 1 >= RetryLimit
                                   THEN "stopped" ELSE "backoff"]
  /\ watchFailures' = watchFailures + 1
  /\ UNCHANGED <<storeVars, srv, chan, subVars, drops, restarts, readFailures>>

\* watchWithRetry after its delay await: watch again from the last batch cursor
\* (position is unchanged), which starts a new pumpEvents.
IwRetry ==
  /\ iw.phase = "backoff"
  /\ iw' = [iw EXCEPT !.phase = "read"]
  /\ UNCHANGED <<storeVars, srv, chan, subVars, envVars>>

-----------------------------------------------------------------------------
(* Runtime restart *)

\* daemon.ts startHost -> stopHost: endWatches notifies events/watch-ended
\* 'runtime-restarted' to each open watch (after the batches already sent),
\* then the runtime host shuts down: index.ts NoopAppServer.shutdown ->
\* flushProjection (#refreshProjection, which awaits the queued drainOutbox, then
\* #persistProjection) -> runtime.shutdown. The next host loads the persisted
\* projection; the outbox, bufferedEvents, #runtimeCursor and the store sequence
\* start empty. Atomic: driver events emitted during shutdown and
\* #interruptStaleTurns are not modeled.
\* Mutant "restart-before-flush" is the order before be73cad (no refresh in flush).
\* The internal watcher: stopHost -> orchestration-host.ts stopWatchers aborts it
\* (a normal end), and resume() re-arms it via #watch from the thread's latest
\* event (events/subscribe), so events flushed here are not replayed to it by
\* design. A watcher that gave up stays dropped until resume() re-arms it; the
\* model keeps it stopped so a give-up stays visible to the properties.
Restart ==
  LET drained == Cap(buffer \o After(outbox, lastDrained))
      flushed == IF Mutant = "restart-before-flush" THEN journal
                 ELSE journal \o Ids(After(drained, runtimeCursor))
  IN
  /\ restarts < MaxRestarts
  /\ sub.pc /= "failed"
  /\ journal' = flushed
  /\ outbox' = <<>>
  /\ nextSeq' = 1
  /\ buffer' = <<>>
  /\ lastDrained' = 0
  /\ runtimeCursor' = 0
  /\ srv' = NoPump
  /\ chan' = IF sub.pc = "watching" THEN Append(chan, ENDED) ELSE chan
  /\ iw' = IF iw.phase \in {"stopped", "off"} THEN iw ELSE IwArmed(Len(flushed))
  /\ restarts' = restarts + 1
  /\ UNCHANGED <<produced, nextId, subVars, drops, readFailures, watchFailures>>

-----------------------------------------------------------------------------

Next ==
  \/ Produce \/ Drain \/ Refresh
  \/ SrvRead \/ SrvReadFail \/ SrvWrite \/ SrvWake \/ Drop
  \/ Hydrate1 \/ Hydrate2 \/ Subscribe \/ Recv \/ RecvEnded \/ RecvFailed
  \/ IwRead \/ IwWrite \/ IwWake \/ IwReadFail \/ IwRetry
  \/ Restart

\* System steps are weakly fair; the environment (Produce, Drop, SrvReadFail,
\* IwReadFail, Restart) is not, and is bounded.
Fairness ==
  /\ WF_vars(Drain) /\ WF_vars(Refresh)
  /\ WF_vars(SrvRead) /\ WF_vars(SrvWrite) /\ WF_vars(SrvWake)
  /\ WF_vars(Hydrate1) /\ WF_vars(Hydrate2) /\ WF_vars(Subscribe)
  /\ WF_vars(Recv) /\ WF_vars(RecvEnded) /\ WF_vars(RecvFailed)
  /\ WF_vars(IwRead) /\ WF_vars(IwWrite) /\ WF_vars(IwWake) /\ WF_vars(IwRetry)

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* Properties *)

\* Worker -> projection: everything committed to the worker outbox is either
\* projected or still pending, in order, no loss, no duplicate (across restarts).
ProjectionComplete == journal \o Pending = produced

\* Projection -> renderer, no gap: once hydrated, every event up to the
\* renderer's cursor is reflected in its state.
SubscriberNoGap ==
  sub.pc \in {"subscribe", "watching", "failed"} =>
    \A i \in 1..sub.cursor : i \in view

\* Projection -> renderer, side events exactly once and in order since the last
\* hydrate (resource snapshots may be re-applied: they are idempotent upserts).
SideEventsExactlyOnce == IsPrefix(metaLog, MetaIdx(1, Len(journal)))

\* No silent end: the daemon never stops pumping an open watch without an
\* end notification on its way to the client, and the internal watcher stops
\* only after RetryLimit consecutive failures (then it rethrows to its logger).
NoSilentEnd ==
  /\ (sub.pc = "watching" /\ srv.phase = "none") =>
       \E i \in 1..Len(chan) : chan[i].kind \in {"ended", "failed"}
  /\ iw.phase = "stopped" => iw.failures >= RetryLimit

AllDelivered ==
  /\ Pending = <<>>
  /\ sub.pc = "watching"
  /\ sub.cursor = Len(journal)
  /\ \A i \in 1..Len(journal) : i \in view

\* Liveness: unless the watch failed loudly, the renderer eventually reflects
\* every committed event and keeps doing so.
\* The internal watcher likewise eventually reaches the end of the journal unless
\* it gave up after RetryLimit failures.
EventuallyAllDelivered ==
  /\ <>[](sub.pc \in {"failed", "off"} \/ AllDelivered)
  /\ <>[](iw.phase \in {"stopped", "off"} \/ (Pending = <<>> /\ iw.position = Len(journal)))

=============================================================================
