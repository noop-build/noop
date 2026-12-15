import { useEffect, useState } from 'react'
import type { HarnessModelCatalogEntry } from '@noop-build/agent-runtime-contracts'
import {
  subscribeModelCatalog,
  type DesktopModelsBridge,
} from '../../shared/model-catalog-subscription'

function modelsBridge(): DesktopModelsBridge | undefined {
  return (window.noopDesktop as { models?: DesktopModelsBridge } | undefined)?.models
}

/**
 * The cross-harness model catalog from main, or null when this build has no
 * `models` bridge (callers then keep the local-agent snapshot's `cliModels`).
 * Re-lists on `models/changed`, coalesced, and only re-renders when the
 * catalog revision moves.
 */
export function useHarnessModelCatalog(): readonly HarnessModelCatalogEntry[] | null {
  const [entries, setEntries] = useState<readonly HarnessModelCatalogEntry[] | null>(null)
  useEffect(() => {
    const bridge = modelsBridge()
    if (!bridge) return
    return subscribeModelCatalog(bridge, (result) => setEntries(result.entries))
  }, [])
  return entries
}
