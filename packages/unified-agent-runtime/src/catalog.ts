// The harness catalog lives in agent-runtime-contracts (shared with
// unified-chat-ui); this entry is bundled to dist/catalog.{mjs,cjs} so Desktop's
// CJS main process can use it at runtime.
export * from '@noop-build/agent-runtime-contracts/harness-catalog'

// Re-exported so Desktop's CJS main process can use the shared head+tail
// truncation at runtime: agent-runtime-contracts ships TypeScript source only,
// while this entry is bundled to dist/catalog.cjs.
export { HeadTailBuffer, truncateMiddle, truncationMarker } from '@noop-build/agent-runtime-contracts'
