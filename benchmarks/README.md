# Benchmarks

## Frontier Harness (primary standard)

`frontier-harness-eval@v1.1.0` is the primary benchmark for Noop. It has 62
tasks. Each task ships an `instruction.md`, an `environment`, `tests` (the
verifier), and a `solution`.

Fetch the tasks with Harbor and place the downloaded `frontier-harness-eval`
directory at `benchmarks/frontier-harness-eval/` (Git ignored):

```sh
harbor download frontier-harness-eval@v1.1.0
```

[frontier-harness-suite.json](frontier-harness-suite.json) lists task names,
tiers, and the metadata the tiers are derived from. Tests and docs may quote
or include task content.

### Difficulty tiers

| Tier | Tasks | Rule |
| --- | --- | --- |
| Low | 2 | Upstream `difficulty = "easy"` |
| Medium | 29 | Upstream `difficulty = "medium"` |
| High | 14 | Upstream `difficulty = "hard"` |
| Extra hard | 17 | No upstream label |

Low, Medium, and High follow the upstream `difficulty` label in each
`task.toml`, which covers 45 of the 62 tasks. The other 17 tasks carry no
label; they are the ones with an 8 h agent timeout. Extra hard is our own tier
for them, not an upstream rating.

### Status

Tasks run through the Noop agent chain with the orchestration real-run harness
(`packages/desktop/scripts/orchestration-real-run.mjs --task <name>`), not
through Harbor's own runner. See
[orchestration-real-run.md](../docs/verification/orchestration-real-run.md).

## ShellBench bot commands

The Cursor and Codex test bots use [agentic-shell](agentic-shell) as their
workspace `./sb` entry point. Set `AGENTIC_NODE_PRELOAD` to the absolute path
of Agentic Node's `src/preload.cjs` to enable it for `./sb node`. The wrapper
uses RTK proxy mode for raw streams. It does not install global hooks.

Use `./sb rg -in --heading 'pattern' data` to group displayed matches by file.
Use `./sb rg --files -0 data` for a pipeline. Searches preserve full rows by
default. Only request `--head-limit N` for a text preview. The `grep` shorthand
uses case-insensitive recursive ripgrep with line numbers and accepts `--glob`.
Use `./sb read FILE` for source bytes or PDF text, and `./sb write output/NAME`
to create a new output file from stdin.
