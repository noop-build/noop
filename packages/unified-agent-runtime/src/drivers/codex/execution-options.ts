import type { TurnExecutionOptions } from '@noop-build/agent-runtime-contracts'
import { isStrictJsonSchema } from '@noop-build/agent-runtime-contracts/structured-output'
import type {
  CodexExecutionOptionsResolver,
  CodexNativeTurnOptions,
} from './index.js'

const CODEX_MODEL_REF_PREFIX = 'codex/noop/'
const LOCAL_CODEX_MODEL_REF_PREFIX = 'codex/openai/'

export function createCodexExecutionOptionsResolver(input: {
  resolveWorkspace: (workspaceRef: string) => string | Promise<string>
}): CodexExecutionOptionsResolver {
  return {
    resolve: (options) => resolveCodexExecutionOptions(options, input),
  }
}

export async function resolveCodexExecutionOptions(
  options: TurnExecutionOptions,
  input: {
    resolveWorkspace: (workspaceRef: string) => string | Promise<string>
  }
): Promise<CodexNativeTurnOptions> {
  const model = options.modelRef
    ? resolveCodexModelRef(options.modelRef)
    : undefined
  const effort = options.reasoningEffort

  if (options.environmentRefs?.length) {
    throw new Error('Codex environment refs are not supported by this runtime.')
  }

  return {
    ...(model ? { model } : {}),
    ...(options.serviceTierRef ? { serviceTier: options.serviceTierRef } : {}),
    ...(effort ? { effort } : {}),
    // Like the Codex desktop app, ask for no reasoning summaries: the model
    // still reasons, but the transcript shows only commentary and tool work.
    summary: options.reasoningSummary ?? 'none',
    ...(options.personalityRef ? { personality: options.personalityRef } : {}),
    // Codex sends outputSchema as an OpenAI strict json_schema, which rejects
    // non-strict schemas; those turns run in validated mode instead (the
    // Driver Router injects an instruction, the App Server validates).
    ...(options.outputSchema && isStrictJsonSchema(options.outputSchema)
      ? { outputSchema: options.outputSchema }
      : {}),
    ...(options.collaborationModeRef
      ? {
          collaborationMode: resolveCollaborationMode(
            options.collaborationModeRef,
            model,
            effort
          ),
        }
      : {}),
    ...(options.workspaceRef
      ? { cwd: await input.resolveWorkspace(options.workspaceRef) }
      : {}),
  }
}

function resolveCodexModelRef(modelRef: string) {
  const normalized = modelRef.trim()
  if (normalized.startsWith(LOCAL_CODEX_MODEL_REF_PREFIX)) {
    const model = normalized
      .slice(LOCAL_CODEX_MODEL_REF_PREFIX.length)
      .trim()
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(model)) {
      throw new Error(`Invalid Codex model ref: ${modelRef}.`)
    }
    return model
  }
  if (!normalized.startsWith(CODEX_MODEL_REF_PREFIX)) {
    throw new Error(`Unsupported Codex model ref: ${modelRef}.`)
  }
  const model = normalized.slice(CODEX_MODEL_REF_PREFIX.length).trim()
  if (
    !model ||
    !/^[a-z0-9][a-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(model)
  ) {
    throw new Error(`Invalid Codex model ref: ${modelRef}.`)
  }
  return model
}

function resolveCollaborationMode(
  collaborationModeRef: string,
  model: string | undefined,
  effort: TurnExecutionOptions['reasoningEffort']
) {
  const normalized = collaborationModeRef.trim()
  if (!['build', 'default', 'plan'].includes(normalized)) {
    throw new Error(
      `Unsupported Codex collaboration mode ref: ${collaborationModeRef}.`
    )
  }
  if (!model) {
    throw new Error('Codex collaboration mode requires a model ref.')
  }
  return {
    mode: normalized === 'plan' ? 'plan' : 'default',
    settings: {
      model,
      reasoning_effort: effort ?? null,
      developer_instructions: null,
    },
  }
}
