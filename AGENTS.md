# Repository relationship: this repo vs. the private `noop` monorepo

This repo (`noop-desktop`, public, MIT, `github.com/noop-build/Noop`) is the only
home of the Desktop app. The private Noop cloud monorepo no longer
has `packages/desktop` or any Desktop export, test, or release workflow. Desktop
development, packaging, and release (`.github/workflows/desktop-release.yml`)
happen here.

Both repos still carry their own copies of the shared runtime/protocol packages
(`agent-runtime-contracts`, `agent-protocol`, `app-server`, `local-runtime-host`,
`orchestration-worker`). Desktop uses the copies here; the
private cloud stack uses its own. The Claude, Codex and OpenCode drivers are not
separate packages here: they live in
`packages/unified-agent-runtime/src/drivers/{claude,codex,opencode}`, while the
cloud repo still has `codex-agent-driver` and `opencode-agent-driver` packages. A package-by-package diff (checked 2026-09-16) found substantial drift
in every shared package (`local-runtime-host` alone had 116 diffing items).

Reconciling that drift is an **explicit, unresolved, separate decision**. Do not
attempt it silently as a side effect of unrelated work. Do not "fix" the private
repo's copies as a byproduct of work done here, and do not backport this repo's
changes into the private repo unless explicitly asked.

The shared chat UI is different: its only source is `packages/noop-ui` here
(packed as the npm package `noop-ui`). Desktop and mobile use its source from this
workspace; the web client in the private repo consumes the packed tarball from its
`vendor/` folder.
UI used by two or more apps goes in `noop-ui`; UI used by one app stays in that app.

# Language

Reply to the user in Chinese, even when the user writes in English, unless they explicitly ask for another language in the current conversation.
Keep technical terms, acronyms, product/tool names, and jargon in the original English; never translate them (e.g. AI, not 人工智能; agent, not 智能体; keep worktree, commit, PR, MCP, prompt, token, API, LLM as-is). Natural Chinese-English code-switching is preferred over "pure" Chinese.
Write reports, benchmark results, work logs, incident records, reviews, notes and plans for the user or our own team in Chinese. Write material for other readers, including external reports and public documentation, in English. Choose by intended audience, including for files saved inside a repo. Follow an explicit language request for a particular deliverable.
Keep code, comments, identifiers and commit messages in English. Preserve technical terms, commands, paths and raw logs in their original form.

# Resize performance

Window and pane resizing must stay at 60fps. Never do per-event work on resize:

- Do not add `window.addEventListener('resize', ...)` in the renderer. Derive values from the window width with `useViewportDerivedValue` (`packages/desktop/src/renderer/hooks/useViewportDerivedValue.ts`). It is rAF-coalesced and re-renders only when the derived value actually changes. For layout that changes every pixel, use `applyDuringResize` to write CSS variables directly and let React catch up after the resize settles.
- Never call React `setState` with a fresh object on every resize frame, especially high in the tree (`DesktopApp`). Keep sizes that only event handlers read in a ref.
- Every `ResizeObserver` needs a `resize-perf:` comment saying why its callback is cheap (ref write, no-op setState guard, or frame-throttled). Never re-run layout measurement (`getBoundingClientRect`, toggling classes to measure) on every render. Keep measure callbacks referentially stable and key their effects on the inputs that really change.
- Coalesce other high-frequency handlers with `createFrameThrottle` (`packages/desktop/src/shared/frame-throttle.ts`).
- Guards: `src/shared/resize-perf-guard.test.ts` (static rules, part of `pnpm test`), and `pnpm --filter @noop-build/desktop perf:resize` against a dev instance started with `--remote-debugging-port=9339 --inspect=9239` (budget: p95 frame <= 25ms, long tasks <= 400ms during a scripted resize).

# Real agent runs: no toy prompts

Any run that sends prompts to a real agent (in the real app, through a harness,
or by hand in a chat while testing) must use a real task. Never send toy prompts
such as "Reply with exactly: X", "Count from 1 to 300", "Say hi", or "create a
file containing hi". They waste quota and prove nothing.

- Benchmark runs: a Frontier Harness task (`benchmarks/README.md`) through
  `packages/desktop/scripts/orchestration-real-run.mjs --task <name>`. Easy
  (`fix-git`) first; Medium when Easy is too short to exercise the behavior.
- Dogfood runs: a real branch task on this repository, supervised and reviewed
  (see "Supervised dogfood runs" in `docs/verification/orchestration-real-run.md`).
- Default harness for every real-agent run (verification, dogfood, benchmark):
  **Cursor Agent on Auto Cost**, model ref `auto-smart[optimize_for=cost]`,
  for the leader and every recruited member. Use another harness, or several
  harnesses together, only when the user asks for it or the run is
  specifically about cross-harness interaction.
- Cursor auth for test instances: `source ~/.noop-profiles/.env` in the shell
  command that starts the instance, so it inherits `CURSOR_API_KEY`. Never
  print the value.
- A benchmark's Cursor control arm ("Cursor alone") is also run through Noop's
  Cursor integration with that same `CURSOR_API_KEY`, with the Noop features
  under test turned off (no `./sb` wrapper, no RTK or Agentic preload). It
  never means calling `cursor-agent` with a personal login. Run the control
  arm alongside the test arm without asking; do not substitute historical
  baseline numbers.
- Toy prompts are acceptable only as fixtures in unit tests of app logic that do
  not reach a real model.

# Test profiles: reuse `~/.noop-profiles/dev`

Onboarding state is stored per profile (`$NOOP_HOME/config/desktop-appearance.json`),
so every new profile makes the user walk through onboarding again.

- Start test and verification instances with `NOOP_HOME=~/.noop-profiles/dev`.
  Do not create a new profile per task.
- Create a new profile only when the test is about first-run or onboarding
  itself, or when a second instance must run at the same time as the first
  (one profile holds one instance).
- Never point a test instance at the real `~/.noop`.

# Integrated harnesses: latest version only

This project supports only the latest release of every harness and agent CLI it
integrates with (Claude Code, Codex, OpenCode, Cursor, Copilot, and any other
driver or SDK). Backward compatibility with older harness versions is out of
scope, always.

- Target the current release's protocol, flags, config format, and output shape.
  When a harness changes, update our integration to the new behavior and delete
  the old path.
- Do not add version detection, version-gated branches, fallbacks for older
  output or flags, legacy parsers, shims, or tests and fixtures for old versions.
- If a user runs an outdated harness, the fix is to upgrade it, not to support it.

# User-facing CLI

The user-facing CLI is `noop` (`pnpm noop`, or `node packages/desktop/bin/noop.mjs`
from this repo). Run `noop --help` and `noop <command> --help` for commands and
flags. Add `--json` to a help command (`noop --help --json`,
`noop exec --help --json`) for a machine-readable catalog. `noop exec
--output-schema` / `--output-json` prints only the final JSON value on stdout
(progress on stderr).
