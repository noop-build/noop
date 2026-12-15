#!/usr/bin/env bash
# TLC model check of EventDelivery.tla (see .claude/skills/verify-event-delivery/SKILL.md).
#
#   run.sh                 run every check, compare each with its expected outcome
#   run.sh --check NAME    run one check and print the full TLC output
#   run.sh --mutant NAME   same as --check mutant-NAME
#   run.sh --list          list checks and expected outcomes
#
# Exit 0 when every check that ran produced its expected outcome (full suite about 85 s).
# Needs Java 11+ (`java` on PATH, or JAVA_HOME). Downloads a pinned tla2tools.jar
# into ${XDG_CACHE_HOME:-~/.cache}/noop-tla and verifies its sha256.
set -euo pipefail

TLA_VERSION="1.7.4"
TLA_SHA256="936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88"
TLA_URL="https://github.com/tlaplus/tlaplus/releases/download/v${TLA_VERSION}/tla2tools.jar"

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CACHE="${XDG_CACHE_HOME:-$HOME/.cache}/noop-tla"
JAR="$CACHE/tla2tools-${TLA_VERSION}.jar"

# name | cfg | Mutant constant | expected (pass, an invariant name, or EventuallyAllDelivered)
CHECKS="
baseline|baseline.cfg|none|pass
read-failure-end|read-failure-end.cfg|none|pass
watcher-failure|watcher-failure.cfg|none|pass
mutant-buffer-cap|baseline.cfg|buffer-cap|ProjectionComplete
mutant-watcher-gives-up|watcher-failure.cfg|watcher-gives-up|NoSilentEnd
mutant-server-gte|baseline.cfg|server-gte|SideEventsExactlyOnce
mutant-subscribe-without-cursor|baseline.cfg|subscribe-without-cursor|SideEventsExactlyOnce
mutant-hydrate-thread-read-first|baseline.cfg|hydrate-thread-read-first|SubscriberNoGap
mutant-daemon-failed-no-notify|read-failure-end.cfg|daemon-failed-no-notify|NoSilentEnd
mutant-restart-before-flush|baseline.cfg|restart-before-flush|ProjectionComplete
mutant-server-lost-wakeup|baseline.cfg|server-lost-wakeup|EventuallyAllDelivered
"

sha256_of() { shasum -a 256 "$1" | awk '{print $1}'; }

ensure_jar() {
  mkdir -p "$CACHE"
  if [ -f "$JAR" ] && [ "$(sha256_of "$JAR")" = "$TLA_SHA256" ]; then return; fi
  local tmp="$CACHE/tla2tools.download.$$"
  echo "Downloading tla2tools.jar v${TLA_VERSION} into $CACHE" >&2
  curl -fsSL -o "$tmp" "$TLA_URL"
  local got; got="$(sha256_of "$tmp")"
  if [ "$got" != "$TLA_SHA256" ]; then
    rm -f "$tmp"
    echo "sha256 mismatch for tla2tools.jar: got $got, want $TLA_SHA256" >&2
    exit 2
  fi
  mv "$tmp" "$JAR"
}

find_java() {
  if [ -n "${JAVA_HOME:-}" ] && "$JAVA_HOME/bin/java" -version >/dev/null 2>&1; then
    echo "$JAVA_HOME/bin/java"; return
  fi
  if command -v java >/dev/null 2>&1 && java -version >/dev/null 2>&1; then
    echo java; return
  fi
  echo "No working Java runtime. Install a JDK 11+ or set JAVA_HOME." >&2
  exit 2
}

# Prints the outcome of a finished TLC log: pass, an invariant name,
# EventuallyAllDelivered, or error.
outcome_of() {
  local log="$1"
  if grep -q '^Model checking completed. No error has been found.' "$log"; then
    echo pass
  elif grep -q '^Error: Invariant .* is violated' "$log"; then
    sed -n 's/^Error: Invariant \(.*\) is violated.*/\1/p' "$log" | head -1
  elif grep -q '^Error: Temporal properties were violated' "$log"; then
    echo EventuallyAllDelivered
  else
    echo error
  fi
}

# run_check NAME CFG MUTANT EXPECTED VERBOSE -> 0 when outcome == expected
run_check() {
  local name="$1" cfg="$2" mutant="$3" expected="$4" verbose="$5"
  local work="$CACHE/runs/$name"
  rm -rf "$work"; mkdir -p "$work"
  cp "$HERE/EventDelivery.tla" "$work/"
  sed "s/^  Mutant = .*/  Mutant = \"$mutant\"/" "$HERE/$cfg" > "$work/check.cfg"
  local log="$work/tlc.log" start end
  start=$(date +%s)
  ( cd "$work" && "$JAVA" -XX:+UseParallelGC -cp "$JAR" tlc2.TLC \
      -workers 1 -fp 0 -deadlock -cleanup -config check.cfg EventDelivery.tla ) \
      > "$log" 2>&1 || true
  end=$(date +%s)
  [ "$verbose" = 1 ] && cat "$log"
  local got states
  got="$(outcome_of "$log")"
  states="$(sed -n 's/^\([0-9,]*\) states generated, \([0-9,]*\) distinct states found.*/\2 distinct/p' "$log" | tail -1)"
  local mark=OK; [ "$got" = "$expected" ] || mark=UNEXPECTED
  printf '%-11s %-34s expected=%-22s got=%-22s %s, %ss  log=%s\n' \
    "$mark" "$name" "$expected" "$got" "${states:-? distinct}" "$((end - start))" "$log"
  [ "$got" = "$expected" ]
}

lookup() { echo "$CHECKS" | awk -F'|' -v n="$1" '$1 == n'; }

case "${1:-}" in
  --list)
    echo "$CHECKS" | awk -F'|' 'NF { printf "%-34s expected=%s\n", $1, $4 }'
    exit 0 ;;
  --check|--mutant)
    name="${2:?missing name}"
    [ "$1" = --mutant ] && name="mutant-$name"
    row="$(lookup "$name")"
    [ -n "$row" ] || { echo "Unknown check: $name (see --list)" >&2; exit 2; }
    ensure_jar; JAVA="$(find_java)"
    IFS='|' read -r n cfg mutant expected <<<"$row"
    run_check "$n" "$cfg" "$mutant" "$expected" 1 ;;
  "")
    ensure_jar; JAVA="$(find_java)"
    failed=0
    while IFS='|' read -r n cfg mutant expected; do
      [ -n "$n" ] || continue
      run_check "$n" "$cfg" "$mutant" "$expected" 0 || failed=1
    done <<<"$CHECKS"
    if [ "$failed" = 0 ]; then echo "All checks produced their expected outcome."
    else echo "Some checks did not produce their expected outcome; read their logs."; fi
    exit "$failed" ;;
  *)
    echo "Usage: run.sh [--list | --check NAME | --mutant NAME]" >&2; exit 2 ;;
esac
