export type HarnessModelSource = 'config' | 'cli' | 'api' | 'static'

export type HarnessModelCapabilities = {
  reasoning?: boolean
  reasoningEfforts?: readonly string[]
  images?: boolean
  tools?: boolean
  contextWindow?: number
  maxOutput?: number
}

export type HarnessModel = {
  /** Canonical, globally unique: `${harness}/${provider}/${model}` (model may itself contain '/'). */
  id: string
  harness: string
  /** Upstream provider as the harness names it (`openai`, `anthropic`, `sub2api`, `github-copilot`, `cursor`, `custom`...). Use the harness id when the harness has no provider notion. */
  provider: string
  /** Native id exactly as passed to the harness CLI/API (e.g. OpenCode `sub2api/gpt-6-luna`, Grok `sub2api-gpt-6-luna`, Cursor `auto-smart[optimize_for=cost]`). */
  model: string
  displayName: string
  capabilities: HarnessModelCapabilities
  source: HarnessModelSource
  isDefault?: boolean
  /** Set when the list is per-account (Copilot, Codex, Claude accounts). */
  accountRef?: string
}

export type ModelListContext = {
  projectPath?: string
  accountRef?: string
  env?: Readonly<Record<string, string | undefined>>
  signal?: AbortSignal
}

export interface ModelLister {
  readonly harness: string
  list(ctx: ModelListContext): Promise<HarnessModel[]>
  /** Files/dirs whose change invalidates this harness's list (config files, models.json...). */
  watchPaths?(ctx: ModelListContext): readonly string[] | Promise<readonly string[]>
}

export type HarnessModelCatalogStatus = 'ready' | 'loading' | 'error' | 'unsupported'

export type HarnessModelCatalogEntry = {
  harness: string
  accountRef?: string
  status: HarnessModelCatalogStatus
  models: HarnessModel[]
  error?: string
  refreshedAt?: string
}

export type ModelsListParams = { harness?: string; accountRef?: string; projectPath?: string }
export type ModelsListResult = { revision: number; entries: HarnessModelCatalogEntry[] }
export type ModelsChangedEvent = { revision: number; harnesses: string[] }
