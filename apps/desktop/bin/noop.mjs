#!/usr/bin/env node
// `noop` CLI from source through tsx (in-repo use). The packaged app ships the
// same entry bundled as dist/app-server/noop.mjs.
import 'tsx'

await import('../src/cli/bin.ts')
