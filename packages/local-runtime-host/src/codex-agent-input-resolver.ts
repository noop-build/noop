import type {
  CodexAgentInputResolver,
  CodexNativeUserInput,
} from '@noop-build/unified-agent-runtime'

export function createCodexAgentInputResolver(): CodexAgentInputResolver {
  return {
    async resolve(part) {
      if (part.type === 'image') {
        if (!/^data:image\/[a-zA-Z0-9.+-]+;base64,[a-zA-Z0-9+/=]+$/.test(part.content.artifactRef)) {
          throw new Error('Codex image input requires an inline base64 data URL.')
        }
        return [
          {
            type: 'image',
            url: part.content.artifactRef,
            ...(part.detail === undefined ? {} : { detail: part.detail }),
          },
        ]
      }
      if (part.type === 'audio') {
        return [
          {
            type: 'audio',
            url: remoteArtifactUrl(part.content.artifactRef, part.type),
          },
        ]
      }
      if (part.type === 'file') {
        const url = remoteArtifactUrl(part.content.artifactRef, part.type)
        return [
          nativeText(
            [
              'Attached file',
              `Name: ${part.content.name ?? 'unnamed'}`,
              `Media type: ${part.content.mediaType}`,
              `URL: ${url}`,
            ].join('\n')
          ),
        ]
      }
      throw new Error(
        `Codex input resolver does not support canonical ${part.type} input.`
      )
    },
  }
}

function remoteArtifactUrl(artifactRef: string, partType: string): string {
  let url: URL
  try {
    url = new URL(artifactRef)
  } catch {
    throw new Error(
      `Codex ${partType} input requires an absolute HTTP(S) URL.`
    )
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error(
      `Codex ${partType} input requires an absolute HTTP(S) URL.`
    )
  }
  return url.toString()
}

function nativeText(text: string): CodexNativeUserInput {
  return { type: 'text', text, textElements: [] }
}
