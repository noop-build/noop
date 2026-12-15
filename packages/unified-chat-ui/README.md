# @noop-build/unified-chat-ui

React components for the chat surface of a coding-agent app. They render what an agent streams back during a turn: messages, reasoning, shell commands, file diffs, tool and MCP calls, web searches, subagents, approval requests, questions for the user, and runtime notices. A composer is included too.

The components are harness-agnostic. Codex, Claude Code, OpenCode and the other agent CLIs that Noop drives all reach the UI in one shape, the **Noop Agent Protocol** (`@noop-build/agent-protocol`), so one transcript renders every harness the same way.

This is the chat UI of [Noop Desktop](../../README.md).

> **Status:** used in production by Noop Desktop and developed inside this monorepo. It is not published to npm yet, and the package name may change. The package ships TypeScript source (`.ts` / `.tsx`), not built JavaScript, so it needs a bundler that compiles TypeScript and runs Tailwind CSS v4, such as Vite.

## Contents

- [What it renders](#what-it-renders)
- [Data model](#data-model)
- [Usage](#usage)
- [Styling and themes](#styling-and-themes)
- [Entry points](#entry-points)
- [Development](#development)
- [License](#license)

## What it renders

Storybook shows every component in every state (see [Development](#development)).

| Component | Renders |
|---|---|
| `UnifiedTurnTranscript` | A whole thread: every turn, with pending approvals and questions placed under the turn that raised them, plus progress and stream-disconnected notices. |
| `ConversationTurn` | One turn: the user prompt, the agent's work folded into a summary once it settles, the final answer, a diff rollup, and links to opened pull requests. |
| `AgentItemView` | One item of a turn: a user or agent message, a plan, a review-mode marker, a hook prompt, and so on. |
| `ActivityGroup` | A run of consecutive tool activity grouped by category: read, search, list files, command, file change, web search, browser, MCP, subagent, todo list, question, image. Shows retries and failures. |
| `ThinkingBlock` | Reasoning, with a shimmer while it streams and its duration when done. |
| `TurnWorkingStatusBar`, `TurnProgress` | The "Working… / Worked for 4m 47s" bar above a turn. |
| `TurnDiffRollup`, `DiffLineCounts` | Per-file `+/-` line counts for a turn, with inline diffs. |
| `OpenedPullRequestsCard` | Pull requests the agent opened (GitHub, GitLab). |
| `ApprovalCard` | A permission request: run a command, change files, call a tool or MCP server, reach the network, or widen permissions. Offers allow once, allow for the session, always allow, and deny. |
| `UserInputCard` | A question from the agent: single or multi select, free text, or a secret. |
| `NoticeToaster` | Config, deprecation, MCP and hook warnings from the runtime. |
| `WorkspaceAttentionCard` | Threads across workspaces that are waiting on the user or still working. |
| `UnifiedChatComposer` | The prompt box: attachments, plan and goal modes, model and reasoning-effort picker, permission mode, prompt queue, steering, and a context-usage ring. |
| `ConversationWorkspace` | Transcript plus composer plus empty state, laid out as one chat panel. It carries Noop-specific features (bot picker, handoff to another bot), so most apps should compose the pieces above instead. |
| `CodeBlock`, `Shimmer`, `Tool`, `Message`, `Reasoning` | Lower-level primitives: Shiki code blocks, Streamdown markdown, the shimmer effect, and tool headers. |

## Data model

Everything is typed from the Agent Protocol. The types you will handle most are re-exported from this package:

- `AgentThread` holds `turns.data: AgentTurn[]`.
- `AgentTurn` has a `status` (`inProgress`, `completed`, `failed`, `interrupted`, …), an optional `error`, and `items: AgentItem[]`.
- `AgentItem` is a union keyed on `type`: `userMessage`, `agentMessage`, `reasoning`, `plan`, `commandExecution`, `fileChange`, `toolCall`, `webSearch`, `imageView`, `imageGeneration`, `collaboration`, `subagentActivity`, `hookPrompt`, `reviewMode`, `contextCompaction`, and others. An item is created when it starts and updated while it streams, so the UI shows its live state.
- Events carry the state that does not live on a turn: `AgentApproval` (`approval.changed`), `AgentUserInput` (`userInput.changed`), `AgentUsage` (`usage.updated`), and `AgentWarning` (`warning.raised`).

`activity-model.ts` turns raw items into what the components show: categories, fold layout, diff summaries, task lists, retry links. It has no React dependency and its tests live next to it.

## Usage

Import the stylesheet once (see [Styling and themes](#styling-and-themes)), then pick one of two levels.

### Render data you already have

If your app already produces Agent Protocol turns, for example from a log, a replay, or your own runtime, pass them in:

```tsx
import '@noop-build/unified-chat-ui/styles.css'
import {
  UnifiedTurnTranscript,
  type AgentApproval,
  type AgentTurn,
  type AgentUserInput,
} from '@noop-build/unified-chat-ui'

export function Transcript(props: {
  turns: AgentTurn[]
  approvals: AgentApproval[]
  userInputs: AgentUserInput[]
}) {
  return (
    <UnifiedTurnTranscript
      turns={props.turns}
      approvals={props.approvals}
      userInputs={props.userInputs}
      onApproval={(approval, choiceId) => {
        // Send the choice back to your runtime.
      }}
      onUserInput={(request, answers) => {
        // answers: questionId -> selected values
      }}
    />
  )
}
```

### Connect to a live runtime

`useUnifiedAgentChat` owns the connection: it lists threads, subscribes to the event stream, applies streamed events to the selected thread, and exposes actions (send, steer, interrupt, fork, review, respond to approvals and questions). It talks to the runtime through a `UnifiedAgentProtocolClient`, and the client sends JSON-RPC through a `UnifiedAgentTransport` you choose:

- **HTTP + SSE:** `createHttpSseAgentTransport({ endpointUrl, getAuthHeaders })` posts requests to `{endpointUrl}/agent-protocol` and reads events as Server-Sent Events from `{endpointUrl}/agent-protocol/events`.
- **Anything else** (Electron IPC, WebSocket, an in-process runtime): implement `UnifiedAgentTransport`, which needs only `send(payload)` and `subscribe(params, onNotification, onError, onEnded?)`. Noop Desktop uses Electron IPC this way.

```tsx
import {
  UnifiedTurnTranscript,
  createHttpSseAgentTransport,
  createUnifiedAgentProtocolClient,
  useUnifiedAgentChat,
} from '@noop-build/unified-chat-ui'

const client = createUnifiedAgentProtocolClient({
  transport: createHttpSseAgentTransport({
    endpointUrl: 'http://127.0.0.1:4302',
  }),
  clientInfo: { name: 'my_wrapper', title: 'My Wrapper', version: '0.1.0' },
})

export function Chat({ projectId }: { projectId: string }) {
  const chat = useUnifiedAgentChat({
    client,
    projectId,
    modelsByAgent: {},
    accountRef: null,
  })

  return (
    <UnifiedTurnTranscript
      turns={chat.selectedThread?.turns?.data ?? []}
      approvals={chat.pendingApprovals}
      ruleApprovals={chat.ruleApprovals}
      userInputs={chat.pendingUserInputs}
      busy={chat.operation !== null}
      streamDisconnected={chat.streamDisconnected}
      onApproval={chat.respondApproval}
      onUserInput={chat.respondUserInput}
    />
  )
}
```

Send prompts with `chat.sendTurn(text)`, or render `UnifiedChatComposer` for the full prompt box.

## Styling and themes

The components use Tailwind CSS v4 utility classes and CSS custom properties. `@noop-build/unified-chat-ui/styles.css` (`src/styles/unified-chat-ui.css`) is a Tailwind entry file, not precompiled CSS. It defines:

- the theme tokens, for example `--bg-canvas`, `--text` and `--line`, and their mapping to Tailwind colors;
- the base layer;
- `@source` rules that scan this package's components.

Import it from a file that your Tailwind v4 pipeline processes (with Vite, add `@tailwindcss/vite`). Your app's own Tailwind classes keep working next to it.

Themes switch on the `data-theme` attribute of `<html>`:

```ts
document.documentElement.dataset.theme = 'dark' // 'dark' | 'light' | 'dim' | 'warm'
```

Dark is the default. To restyle, override the tokens under your own `html[data-theme="…"]` selector.

## Entry points

| Import | Contents |
|---|---|
| `@noop-build/unified-chat-ui` | All components, hooks, models, types and transports. |
| `@noop-build/unified-chat-ui/model` | `activity-model` only: pure functions, no React. |
| `@noop-build/unified-chat-ui/transport` | The protocol client and transports. |
| `@noop-build/unified-chat-ui/composer` | `UnifiedChatComposer`. |
| `@noop-build/unified-chat-ui/composer-model` | Composer state helpers, no React. |
| `@noop-build/unified-chat-ui/catalog` | The harness catalog: agent ids, names, capabilities. |
| `@noop-build/unified-chat-ui/styles.css` | The stylesheet. |

React 19 is a peer dependency.

## Development

Run these from the repository root:

```bash
pnpm --filter @noop-build/unified-chat-ui storybook
```

```bash
pnpm --filter @noop-build/unified-chat-ui test
```

```bash
pnpm --filter @noop-build/unified-chat-ui typecheck
```

Storybook runs at <http://localhost:6006>. Use the toolbar to switch among the four themes. Stories live in `src/stories/`, one file per component, and all of them share the typed fixtures in `src/stories/fixtures.ts`. When you add a component or a new visual state, add a story for it. If the story needs a new kind of data, add it to the fixtures and keep it typed against the protocol.

`pnpm --filter @noop-build/unified-chat-ui build-storybook` writes a static build to `storybook-static/`.

## License

[MIT](./LICENSE)
