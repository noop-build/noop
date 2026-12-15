# Third-party source notices

The local runtime contains TypeScript adaptations of OpenAI Codex source pinned
at 32329b289d05eb6a3f8e35c267ceb25ba46716a2. Adaptations replace Codex-specific execution and
storage wiring with Noop's local App Server, Worker, and Driver boundaries.
See source-provenance.json for the recorded upstream files and destinations.

Preserve the Apache-2.0 license and OpenAI NOTICE in
packages/desktop/resources/codex-notices/LICENSE and
packages/desktop/resources/codex-notices/NOTICE for the adapted code. Noop Desktop
does not ship Codex or OpenCode binaries; it runs the CLIs the user installed.
Noop's own source is released under the MIT License (see LICENSE). That
license does not replace the third-party license obligations listed here.

The mobile app in `mobile/` and the shared code it uses under `src/` are
derived from [Orca](https://github.com/stablyai/orca), MIT License,
Copyright (c) 2026 Lovecast Inc. The full Orca license text is in
`mobile/NOTICE`.

Noop Desktop bundles the Apache-2.0 [RTK OSS](https://github.com/rtk-ai/rtk)
executable. Its license ships alongside the binary in `resources/rtk/LICENSE`.
