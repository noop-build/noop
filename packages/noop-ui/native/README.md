# noop_ui (native)

The native counterpart of the TypeScript `noop-ui` library in `packages/noop-ui/src`, written in
Rust on [GPUI](https://crates.io/crates/gpui). It holds the reusable chat components and the pure
UI models they need. The app that uses it, `apps/native/crates/noop_app`, owns state, host calls
and pages.

It is a standalone crate with its own workspace and `Cargo.lock` (the same pinned versions as
`apps/native`). `apps/native/crates/noop_app` depends on it by path. It is not part of the npm
package: `package.json` `files`, `tsconfig.json`, the Tailwind sources and the test globs only
cover `src/` and `dist/`.

It depends on `noop_client` (`apps/native/crates/noop_client`) only for Agent Protocol data types
(items, turns, approvals, sidebar rows). It makes no host calls. It builds for desktop and for
`wasm32-unknown-unknown`.

## Contents

- Theme, controls and shell: `theme.rs` (the four Desktop themes), `controls.rs` (Button, Switch,
  Checkbox, inputs), `dialog.rs` (the dialog shell), `scrollbar.rs`, `assets.rs` (embedded Lucide
  icons, harness marks and bot avatars, as `assets/` here and `../src/assets/agent-icons`),
  `links.rs` (opening links), and the fonts and clipboard helpers in `lib.rs`.
- Components: `code_view.rs` (Markdown, code blocks and tables, the link-safety prompt),
  `transcript_view.rs` (the transcript's parts: activity icons, badges, diff rows and the inline
  diff file card, image strips, task lists, opened pull requests, item errors, the shimmer),
  `composer_view.rs` (the composer's popover placement, context ring and toolbar layout),
  `team_command.rs` (`noop-orch` team command cards).
- Models, ported from the TS files they name: `transcript.rs`, `turn_rollup.rs`,
  `composer_model.rs`, `approval_model.rs`, `notice_model.rs`, `attention.rs`, `sidebar.rs`,
  `group_model.rs`, `bots_model.rs`, `memory_model.rs`, `turn_rail.rs`, `local_time.rs`,
  `locale_format.rs`.

## Build and test

```sh
cd packages/noop-ui/native
cargo test --locked
cargo check --locked --target wasm32-unknown-unknown
```

`apps/native/scripts/gen-agent-icons.mts` and `gen-avatar-marks.mts` write `assets/agent-icons`
and `assets/avatar-marks`.
