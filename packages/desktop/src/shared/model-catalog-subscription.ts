import type {
  ModelsChangedEvent,
  ModelsListParams,
  ModelsListResult,
} from '@noop-build/agent-runtime-contracts' with { 'resolution-mode': 'import' }

/** Renderer view of `window.noopDesktop.models`. */
export type DesktopModelsBridge = {
  list(params?: ModelsListParams): Promise<ModelsListResult>
  refresh(params?: { harness?: string }): Promise<void>
  onChanged(callback: (event: ModelsChangedEvent) => void): () => void
}

/**
 * Lists the catalog once, then re-lists on every `models/changed`. At most one
 * `list()` is in flight; changes that arrive meanwhile collapse into a single
 * follow-up list. `onResult` fires only when the revision moves, so repeated
 * notifications never re-render consumers with an identical catalog.
 */
export function subscribeModelCatalog(
  bridge: DesktopModelsBridge,
  onResult: (result: ModelsListResult) => void,
  onError: (error: unknown) => void = (error) =>
    console.warn('[models] catalog list failed', error)
): () => void {
  let disposed = false
  let inFlight = false
  let dirty = false
  let revision: number | null = null

  const load = () => {
    if (disposed) return
    if (inFlight) {
      dirty = true
      return
    }
    inFlight = true
    bridge
      .list()
      .then((result) => {
        if (disposed || result.revision === revision) return
        revision = result.revision
        onResult(result)
      })
      .catch((error: unknown) => {
        if (!disposed) onError(error)
      })
      .finally(() => {
        inFlight = false
        if (dirty) {
          dirty = false
          load()
        }
      })
  }

  const unsubscribe = bridge.onChanged(load)
  load()
  return () => {
    disposed = true
    unsubscribe()
  }
}
