# noop-ui

Themeable React chat UI for the [AI SDK](https://ai-sdk.dev). `ChatMessages` renders `UIMessage[]` from `useChat` (AI SDK v7) as they stream: text, reasoning, files, sources, tool calls with approval, and your own data parts. `ChatComposer` is the prompt box, with file attachments. The look comes from a set of `--chat-*` CSS custom properties, so the chat can take your app's palette.

The package also has renderers for the Noop Agent Protocol (coding-agent threads, commands, diffs, approvals) under `noop-ui/agent`, and the full Noop chat workspace (composer, bots, team chat) under `noop-ui/workspace`.

## Contents

- [Install](#install)
- [Quick start](#quick-start)
- [Entry points](#entry-points)
- [ChatMessages](#chatmessages)
- [ChatComposer](#chatcomposer)
- [Dictation](#dictation)
- [ChatRoot](#chatroot)
- [ChatPanel](#chatpanel)
- [Theming](#theming)
- [Tailwind CSS and host styles](#tailwind-css-and-host-styles)
- [Agent Protocol renderers](#agent-protocol-renderers)
- [Noop workspace](#noop-workspace)
- [Development](#development)

## Install

```bash
npm install noop-ui ai @ai-sdk/react
```

Peer dependencies: `react` and `react-dom` 19, and `ai` 7. The package is ESM only and ships compiled JavaScript, type declarations and one stylesheet.

## Quick start

Import the stylesheet once, wrap the chat in `ChatRoot`, and pass `useChat` state to `ChatMessages` and `ChatComposer`. This example is a clinic assistant: a custom renderer for one tool, the default approval card for another, and a host component for a data part.

```tsx
import 'noop-ui/styles.css'
import { useChat } from '@ai-sdk/react'
import { DefaultChatTransport, lastAssistantMessageIsCompleteWithApprovalResponses, type UIMessage } from 'ai'
import {
  ChatComposer,
  ChatMessages,
  ChatRoot,
  ToolStatusLine,
  type ChatDataPartRenderers,
  type ChatToolRenderers,
} from 'noop-ui'

type Tools = {
  findSlots: { input: { date: string }; output: { slots: string[] } }
  bookAppointment: { input: { patient: string; start: string }; output: { appointmentId: string } }
}
type Data = { appointment: { patient: string; start: string; appointmentId: string } }
type AssistantMessage = UIMessage<unknown, Data, Tools>

// Keys and part fields are typed from the message: a misspelt tool name fails to compile.
const tools: ChatToolRenderers<AssistantMessage> = {
  // A quiet line once the search is done; `undefined` falls back to the default card while it runs.
  findSlots: ({ part }) =>
    part.state === 'output-available' ? (
      <ToolStatusLine>Found {part.output.slots.length} free slots</ToolStatusLine>
    ) : undefined,
  // bookAppointment is not mapped: it gets the default card, with Approve / Deny when it needs approval.
}

const dataParts: ChatDataPartRenderers<AssistantMessage> = {
  appointment: ({ data }) => <AppointmentCard appointment={data} />, // your own component and styles
}

export function Assistant() {
  const { messages, status, error, sendMessage, stop, regenerate, addToolApprovalResponse } =
    useChat<AssistantMessage>({
      transport: new DefaultChatTransport({ api: '/api/assistant' }),
      // Continue the run once every pending approval has an answer.
      sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
    })

  return (
    <ChatRoot theme="host" scheme="light">
      <ChatMessages<AssistantMessage>
        messages={messages}
        status={status}
        error={error}
        onToolApproval={addToolApprovalResponse}
        onRegenerate={() => regenerate()}
        tools={tools}
        dataParts={dataParts}
        emptyState={<p>Ask about patients, bookings or stock.</p>}
      />
      <ChatComposer
        status={status}
        onStop={stop}
        accept="image/*,application/pdf"
        onSubmit={({ text, files }) => sendMessage({ text, files })}
        placeholder="Ask the assistant"
      />
    </ChatRoot>
  )
}
```

`theme="host"` refers to a theme your own CSS defines; see [A custom host theme](#a-custom-host-theme). Use `theme="light"` or `theme="dark"` to start with a built-in one.

## Entry points

| Import | Contents |
|---|---|
| `noop-ui` | `ChatRoot`, `ChatMessages`, `ChatComposer`, `ToolStatusLine`, the docked panel (`ChatPanel`, `ChatPanelHeader`, `ChatPanelBody`, `ChatStarters`), the tool flows (`stepTool`, `approvalTool`, `ChatApprovalCard`), the pure helpers behind them (`chatMessageBlocks`, `chatToolView`, `chatStatusView`, `chatThinkingPlacement`), and the primitives they are built from: `MessageResponse` (Streamdown markdown), `Reasoning`, `Tool`, `CodeBlock` (Shiki), `Shimmer`. |
| `noop-ui/ui` | Radix-based controls in the same style (`Button`, `Popover`, `DropdownMenu`, `Tooltip`, `Select`, `Badge`, `Card`, …) for toolbars and custom renderers. Their popovers open inside the nearest `ChatRoot`, so they keep its theme. |
| `noop-ui/agent` | Agent Protocol renderers and view models. See [Agent Protocol renderers](#agent-protocol-renderers). |
| `noop-ui/workspace` | The Noop chat workspace: `ConversationWorkspace`, the Noop composer, bots, team chat, the harness catalog, the transport and `useUnifiedAgentChat`. See [Noop workspace](#noop-workspace). |
| `noop-ui/transport`, `noop-ui/team-message` | The Agent Protocol client and the team-message parser on their own, with no React or CSS, so Node code can import them. |
| `noop-ui/styles.css` | The stylesheet. Import it once. |

## ChatMessages

| Prop | Type | |
|---|---|---|
| `messages` | `UIMessage[]` | From `useChat`. The tool and data part types come from its type parameters. |
| `status` | `ChatStatus` | While `submitted` or `streaming`, a "Thinking…" step shows whenever nothing else is arriving. |
| `error` | `Error \| null` | Shown as an error row. |
| `onToolApproval` | `({ id, approved, reason? }) => void` | Pass `addToolApprovalResponse`. Without it, approval buttons are disabled. |
| `onRegenerate` | `() => void` | The error row's Retry button. |
| `tools` | `ChatToolRenderers<M>` | Custom renderers by tool name. |
| `dataParts` | `ChatDataPartRenderers<M>` | Renderers for `data-*` parts by name. Unmapped data parts are not shown. |
| `emptyState` | `ReactNode` | Shown when there are no messages. |
| `className` | `string` | |

Default rendering, part by part:

| Part | Rendered as |
|---|---|
| `text` | Markdown (Streamdown) for the assistant, with code highlighting; plain text with line breaks for the user. |
| `reasoning` | A step of the turn's timeline: "Thinking…" while it streams, then "Thought", with the text under it. See [Steps](#steps). |
| `file` | A thumbnail for images, a file chip for anything else. Both link to the file URL. |
| `source-url`, `source-document` | One "Sources" row at the end of the message. |
| `tool-*`, `dynamic-tool` | A step of the timeline when its renderer has one, otherwise the default tool card (below) or your renderer. |
| `data-*` | Your renderer, or nothing. |
| `step-start`, `custom`, others | Not shown. |

The default tool card by state:

| State | Shows |
|---|---|
| `input-streaming`, `input-available` | The tool name with "Running". |
| `approval-requested` | A card with the request reason, the input, and Approve, Deny and Deny with reason. An automatic approval (`approval.isAutomatic`) shows "Running" instead. |
| `approval-responded` | "Running" if approved, "Denied" with the reason if not. |
| `output-available` | A collapsed line that opens to the input and the output. A `preliminary` output shows "Running". |
| `output-error` | "Failed", opened to the input and the error text. |
| `output-denied` | "Denied" with the reason. |

### Steps

The work of an assistant turn is drawn as a timeline: a line running down the message with one node per step, added as the turn goes. Each step says what it is doing while it runs and what it did once it is done.

```
●  Found Olivia Chen · Record 1042
│
●  Dr Shah · Fri 11 Dec · 4 free times
│
◉  Thinking…
```

What becomes a step:

| Source | Step |
|---|---|
| A `reasoning` part | "Thinking…" while it streams, then "Thought". The reasoning text sits under the label. |
| A tool part whose renderer has a `step` | Whatever `step` returns: a `label`, a `state` (`active`, `done` or `error`) and an optional `icon` in place of the dot. [`stepTool`](#tool-flows) builds one. |
| A pause | While `status` is `submitted` or `streaming` and no text, reasoning or tool is in progress, the last step is an active "Thinking…". |

Steps that follow each other share one timeline. Text, a file, a tool card or a data part ends it, and later steps start a new one.

A timeline stays open while it is the last thing in a turn that is still running. Once the answer or a card follows it, or the turn ends, two or more steps fold behind one line, "Worked through 3 steps", which opens the trail again. A single step stays as it is. Failed steps are counted in that line ("Worked through 3 steps, 1 failed").

### Tool renderers

A renderer receives:

| Prop | |
|---|---|
| `part` | The tool part, typed for that tool. |
| `toolName` | The tool name. |
| `message` | The message that holds the part. |
| `approve(reason?)`, `deny(reason?)` | Answer a pending approval. They do nothing unless the part is `approval-requested`. |
| `busy` | True from an approve or deny click until the part leaves `approval-requested`. |
| `defaultView` | The default card, to wrap or return as is. |

Return `undefined` to use the default card, `null` to hide the part, or your own element. `ToolStatusLine` (`icon`, `tone="muted" | "danger"`, `wrap`) is a quiet one-line summary for finished calls; it truncates long text unless `wrap` is set, and other `div` props (`role="alert"`, `aria-*`, `data-*`) go on its root. Dynamic tools (`dynamic-tool` parts) always use the default card.

A renderer may also carry a `step` function: `step({ part, toolName, message })` returns a `ChatStepView` (`{ state, label, icon? }`) to draw the part as a [step](#steps), or `null` to render it as a block with the renderer itself. `stepTool` and `approvalTool` set it for you.

What a renderer or data part renderer returns is placed inside `<div data-chat-slot>`. The package's element reset stops at that boundary, so your markup keeps your own styles. The package's own components for slots (`ChatStarters`, `ChatApprovalCard`) mark themselves `data-chat-ui`, which brings the reset back for them and their children.

### Tool flows

Two helpers build a renderer for the common cases, so a tool reads as a short story in the transcript, not a card per state.

`stepTool({ running, done, error, icon })` is for tools that only read. The call is a [step](#steps) of the turn's timeline:

```tsx
findPatient: stepTool({
  running: ({ part }) => `Finding ${part.input?.query ?? 'the patient'}…`,
  done: ({ part }) => `Found ${part.output.length} patients`,
})
```

| State | Step |
|---|---|
| `input-streaming`, `input-available` | Active, with `running(props)`. |
| `output-available` | Done, with `done(props)`. Without `done` the step is removed and the tool leaves no trace. |
| `output-error` | Failed, with `error(props)` or the part's error text. |

Write each label as a plain sentence about this call: the patient searched for, the day checked, the number found. Text labels shimmer while active.

`approvalTool({ running, card, saving, done, error, denied })` is for tools that change something and wait for the user:

| State | Shows |
|---|---|
| `input-streaming`, `input-available` | An active [step](#steps) with `running(props)`. It is removed when the card appears. |
| `approval-requested` | `card(props)`. An automatic approval shows nothing. |
| `approval-responded`, approved | A status line with `saving` (default "Saving…"). |
| `output-available` | `done(props)`. |
| `output-error` | `error(props)`, or an alert line "Not saved: …" with the error text. |
| `output-denied` | `denied(props)` if you pass it, usually a `ToolStatusLine`. Nothing for an automatic denial or one with a reason; the model explains those in its reply. |

`ChatApprovalCard` lays out the card: your depiction of the change as `children`, then the confirm button and a quiet deny button.

| Prop | |
|---|---|
| `confirmLabel` | The verb, e.g. "Book". |
| `denyLabel` | Default "Not now". |
| `onConfirm`, `onDeny` | Usually the renderer's `approve` and `deny`. |
| `tone` | `'primary' \| 'danger'` for the confirm button. |
| `disabledReason` | Disables confirm and shows the reason beside it. |
| `autoFocusConfirm` | Default `true`: confirm takes focus when the card appears, so Enter approves. It is skipped while the user is typing a message and for `tone="danger"`. |
| `confirmButtonProps` | Extra attributes for the confirm button, such as a `className` or `data-*` hook for tests. |

The card is removed once it is answered, and focus does not move by itself. Send it to your composer in `onConfirm` and `onDeny`.

```tsx
bookAppointment: approvalTool({
  running: () => 'Checking the slot…',
  card: ({ part, approve, deny }) => (
    <ChatApprovalCard confirmLabel="Book" onConfirm={() => approve()} onDeny={() => deny()}>
      <AppointmentPreview input={part.input} />
    </ChatApprovalCard>
  ),
  done: ({ part }) => <p>Booked · {part.input.patient}</p>,
  denied: () => <ToolStatusLine>Not booked</ToolStatusLine>,
})
```

## ChatComposer

| Prop | |
|---|---|
| `onSubmit({ text, files, attachments })` | `files` are `FileUIPart[]`, ready for `sendMessage({ text, files })`. |
| `status`, `onStop` | With `onStop`, Send becomes Stop while `status` is `submitted` or `streaming`. |
| `accept`, `maxFileBytes`, `maxFiles` | Limits for the file picker, paste and drag-and-drop. `accept=""` turns attaching off. |
| `onFilesRejected(files, reason)` | `reason` is `'type'`, `'size'` or `'count'`. |
| `prepareFile(file)` | Turns a file into a `FileUIPart`, for example after uploading it. Default: a data URL. |
| `placeholder`, `disabled`, `autoFocus` | |
| `value`, `defaultValue`, `onValueChange` | Controlled or uncontrolled draft. |
| `toolbar` | Controls beside Send, or a function `({ primary, attachButton, openFilePicker }) => ReactNode` that lays out the whole bottom row. |
| `footer`, `className` | |
| `renderAttachment(attachment, { index, remove, removeLabel })` | Renders one attachment in the built-in strip; picking, paste and drop still add files. The default tile's remove button is labelled `removeLabel` ("Remove before.png"). |
| `attachmentsClassName` | Classes for the attachment strip. |
| `sendButtonProps` | `className`, `aria-label`, `data-*` and other button props for Send. |
| `ref` | `{ focus(), setDraft(text), submit(), openFilePicker(), addFiles(files), insertText(text) }` |

`addFiles(files)` runs the same `accept`, size and count checks as the picker, paste and drop (rejections go to `onFilesRejected`), so a host can take drops on a larger area:

```tsx
const composer = useRef<ChatComposerHandle>(null)

<div onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); composer.current?.addFiles([...e.dataTransfer.files]) }}>
  <ChatMessages … />
  <ChatComposer ref={composer} … />
</div>
```

Enter sends, Shift+Enter adds a line, and Enter during IME composition is left to the input method.

## Dictation

`DictationButton` adds voice input to the composer. noop-ui records the microphone and turns the recording into mono 16 kHz `Float32Array` PCM; your app supplies `transcribe`, which turns that into text (a local Whisper, a speech API, …). The text goes into the draft at the caret through `ref.insertText(text)`, spaced from the words around it, and is not sent.

```tsx
const composer = useRef<ChatComposerHandle>(null)

<ChatComposer
  ref={composer}
  onSubmit={…}
  toolbar={
    <DictationButton
      transcribe={(audio, sampleRate) => myTranscribe(audio, sampleRate)}
      onText={(text) => composer.current?.insertText(text)}
    />
  }
/>
```

Click starts listening (the button shows the input level), click again stops and transcribes (a spinner), and Escape while listening cancels. A denied microphone or a rejected `transcribe` shows a short message beside the button; there are no retries. The microphone is released on stop, cancel and unmount.

For your own control, `useDictation({ transcribe, onText })` returns `{ status, level, error, start, stop, cancel }`, where `status` is `'idle' | 'listening' | 'transcribing' | 'error'` and `level` is the live input level from 0 to 1.

## ChatRoot

`ChatRoot` renders a `div` that scopes the theme and holds the portal container for popovers, menus and tooltips, so they keep the chat's theme even when the page around it has another one.

| Prop | |
|---|---|
| `theme` | `'dark' \| 'light' \| 'dim' \| 'warm'`, or the name of a theme your CSS defines. Omit it to inherit from an ancestor's `data-theme`. Sets `data-theme`. |
| `scheme` | `'light' \| 'dark'` for a custom theme. It selects the light or dark defaults and the dark variants of markdown and code. Sets `data-chat-scheme`. |
| `accent` | Any CSS colour. Sets `--chat-accent`; its soft and line tints follow. |
| `host` | `{ openLocalLink?(href), resolveLocalImage?(src) }` for desktop hosts: open links to absolute local paths, and show `file://` images. |

Other `div` props (`className`, `style`, `data-*`) pass through.

## ChatPanel

`ChatPanel` docks the chat to the trailing edge of your app, beside the page, not over it. Put it last in a flex row; your main area takes the rest of the width. It renders a `section` landmark with its own `ChatRoot`, so it takes `theme`, `scheme`, `accent` and `host` directly.

```tsx
<div className="flex h-screen">
  <main className="min-w-0 flex-1">…</main>
  <ChatPanel open={open} onClose={() => setOpen(false)} storageKey="chat-width" onDropFiles={(files) => composer.current?.addFiles(files)}>
    <ChatPanelHeader title="Assistant" shortcut="⌘L" onClose={() => setOpen(false)} />
    <ChatPanelBody className="px-4 py-3">
      <ChatMessages
        messages={messages}
        status={status}
        emptyState={<ChatStarters prompts={examples} onPick={(text) => sendMessage({ text })} />}
      />
    </ChatPanelBody>
    <ChatComposer ref={composer} className="border-t px-4 py-3" … />
  </ChatPanel>
</div>
```

| Prop | |
|---|---|
| `open` | A closed panel is hidden, not unmounted, so the conversation, the draft and the width are kept. |
| `onClose` | Called when Escape is pressed inside the panel. The key does not reach the page behind it. |
| `escapeCloses` | Default `true`. Set `false` while a dialog of yours is open over the panel. |
| `defaultWidth`, `minWidth`, `maxWidth` | Pixels. Defaults 400 and 320; no fixed maximum. |
| `mainMinWidth` | Width the rest of the row keeps while the panel is resized. Default 320. |
| `storageKey` | Remembers the width in `localStorage` under this key. |
| `onResizeEnd(width)` | Called when a resize finishes. |
| `onDropFiles(files)` | Files dropped anywhere on the panel. Drops on the composer are handled by the composer. |
| `label`, `resizeLabel` | Accessible names. Defaults "Chat" and "Resize chat". |

The handle on the panel's inner edge resizes it by dragging. With the keyboard: the arrow keys change the width by 16px, Page Up and Page Down by 64px, Home sets the minimum and End the maximum. The chosen width is a preference: when the row has no room for it beside `mainMinWidth`, the panel is shown narrower, down to `minWidth`, and widens again when there is room. It does not turn into an overlay.

Closing does not move focus. Return it to the control that opened the panel in your `onClose`.

`ChatPanelHeader` is one row: `icon`, `title`, `shortcut` (in a `kbd`), `actions`, and a close button when `onClose` is set.

`ChatPanelBody` is the scrolling area. It follows new content while the reader is at the bottom and stays put when they have scrolled up. Reopening the panel starts at the newest message.

`ChatStarters` shows example `prompts` as chips for an empty chat, with an optional `note` above them. `onPick(text)` receives the prompt.

## Theming

### Built-in themes

Put `data-theme` on any element, or use `ChatRoot`'s `theme` prop:

| Theme | |
|---|---|
| `light` | The default when no theme is set. |
| `dark` | |
| `dim` | A softer, lighter dark. |
| `warm` | Beige light surfaces. |

Themes nest: a `light` panel inside a `dark` page gets light values and light code highlighting.

### Tokens

Every colour, font, size and radius the components use reads one of these custom properties. Set them on any element; they apply to the chat below it.

| Token | Used for |
|---|---|
| `--chat-bg` | Chat background, and the base the shimmer sweeps over |
| `--chat-bg-raised` | Cards, popovers, menus |
| `--chat-bg-inset` | Code blocks, inputs |
| `--chat-bg-muted` | Quiet fills: tool input and output, table headers |
| `--chat-bg-subtle` | Code block and table chrome |
| `--chat-bg-hover` | Hover and selected rows |
| `--chat-bg-composer` | The composer card |
| `--chat-bubble`, `--chat-bubble-fg` | User message bubble and its text |
| `--chat-line` | Borders |
| `--chat-line-soft` | Quiet dividers, the tool and reasoning guide line |
| `--chat-line-strong` | Emphasised borders |
| `--chat-line-composer` | Composer border |
| `--chat-line-focus` | Composer border while focused |
| `--chat-fg` | Text |
| `--chat-fg-secondary` | Secondary text |
| `--chat-fg-muted` | Metadata, tool and reasoning headers |
| `--chat-fg-faint` | Hints, placeholders |
| `--chat-fg-code` | Inline code |
| `--chat-fg-icon` | Icons |
| `--chat-accent`, `--chat-accent-fg` | Primary buttons, links, focus ring; text on the accent |
| `--chat-accent-soft`, `--chat-accent-line` | Accent tint and its border. Default: mixed from `--chat-accent` |
| `--chat-success`, `--chat-success-soft`, `--chat-success-line` | Success text, fill and border |
| `--chat-warning`, `--chat-warning-soft`, `--chat-warning-line` | Warnings and the approval card |
| `--chat-danger`, `--chat-danger-soft`, `--chat-danger-line`, `--chat-danger-fg` | Errors: icon colour, fill, border, text |
| `--chat-font-sans`, `--chat-font-mono` | Fonts |
| `--chat-text-md` | Message, user bubble, composer and tool line text, 14px by default. Markdown headings scale from it. |
| `--chat-text-2xs`, `--chat-text-xs`, `--chat-text-sm`, `--chat-text-base` | Smaller sizes, 10, 11, 12 and 13px by default: badges, metadata, tool details; `--chat-text-base` is the root size for text without its own size. |
| `--chat-radius-sm`, `--chat-radius-md`, `--chat-radius-lg` | Corner radii, 6, 8 and 10px by default |
| `--chat-shadow-popover` | Popover and menu shadow |

The defaults sit in a cascade layer, so any rule of yours overrides them, layered or not.

### A custom host theme

Map the tokens onto your own palette under a theme name, and pass that name with a scheme:

```css
[data-theme='host'] {
  --chat-bg: var(--color-surface);
  --chat-bg-raised: var(--color-surface);
  --chat-bg-muted: var(--color-surface-2);
  --chat-bg-hover: var(--color-surface-3);
  --chat-bubble: var(--color-primary-soft);
  --chat-line: var(--color-line);
  --chat-fg: var(--color-fg);
  --chat-fg-muted: var(--color-muted);
  --chat-accent: var(--color-primary);
  --chat-accent-fg: var(--color-on-primary);
  --chat-warning-soft: var(--color-warn-soft);
  --chat-warning-line: var(--color-warn-line);
  --chat-danger: var(--color-bad);
  --chat-radius-md: 3px;
}
```

```tsx
<ChatRoot theme="host" scheme="light">…</ChatRoot>
```

Every text size reads a `--chat-text-*` token, so a host type scale applies everywhere. Map them to `rem` values to follow the browser's text size, e.g. `--chat-text-md: var(--text-base)`.

Tokens you leave out keep the `light` (or, with `scheme="dark"`, the `dark`) defaults. To change only the accent, use `<ChatRoot accent="#5b3fd1">` or set `--chat-accent`.

## Tailwind CSS and host styles

`noop-ui/styles.css` is compiled CSS. You do not need Tailwind to use it, and a Tailwind host does not need to scan the package.

- Every utility class carries the `ucu:` prefix and every component root has the class `ucu-root`, so the package's classes do not collide with yours, and your Tailwind theme (including one with the default palette or type scale switched off) does not change the chat.
- There is no global reset. A reset (box sizing, margins, form controls) applies inside `.ucu-root` only, and stops at `[data-chat-slot]`, where your renderers' output goes.
- Package form controls ignore your `box-shadow` focus rules (e.g. `textarea:focus { box-shadow: … }`), and its text fields ignore your `outline`; they show focus with their own styles.
- The stylesheet uses the cascade layers `theme`, `base`, `components` and `utilities`, the same names as Tailwind v4, so in a Tailwind v4 app the layers merge with yours. The package's reset sits in `components`, after your `base` layer: element defaults such as `input { height: 38px }` in your base layer do not reach the chat's controls. Unlayered element rules of yours still win over layered rules; put them in `@layer base`, or scope them away from `.ucu-root`.
- Code highlighting (Shiki) loads on the first code block, so it is not part of your initial bundle.
- To restyle a component, pass your own (unprefixed) classes in `className`. They do not merge with the package's `ucu:` classes, so both apply and the cascade decides: in a Tailwind v4 app, import `noop-ui/styles.css` before your own stylesheet so your utilities come later in the shared `utilities` layer; plain unlayered CSS wins over the package's layered rules anyway.
- `app-drag` and `app-no-drag` mark Electron window drag regions (`-webkit-app-region`). Browsers ignore them.

## Agent Protocol renderers

`noop-ui/agent` renders threads from the Noop Agent Protocol: one shape for the coding-agent CLIs Noop drives (Codex, Claude Code, OpenCode and others). It uses the same tokens and stylesheet. Its types (`AgentThread`, `AgentTurn`, `AgentItem`, `AgentApproval`, `AgentUserInput`, `AgentUsage`, `AgentWarning`) are included in its type declarations.

| Component | Renders |
|---|---|
| `UnifiedTurnTranscript` | A whole thread: every turn, with pending approvals and questions under the turn that raised them, plus a stream-disconnected notice and, with `progressLabel`, a progress line. |
| `ConversationTurn` | One turn: the prompt, the agent's work folded into a summary once it settles, the final answer, a diff rollup, and opened pull requests. |
| `AgentItemView` | One item: a user or agent message, a plan, a review marker, a hook prompt. |
| `ActivityGroup` | A run of tool activity grouped by category (read, search, command, file change, web search, MCP, subagent, …), with retries and failures. |
| `ThinkingBlock` | Reasoning, with a shimmer while it streams. |
| `TurnWorkingStatusBar`, `TurnProgress` | The "Working… / Worked for 4m 47s" bar. |
| `TurnDiffRollup`, `DiffLineCounts` | Per-file `+/-` counts with inline diffs. |
| `OpenedPullRequestsCard` | Pull requests the agent opened. |
| `ApprovalCard`, `RuleApprovalMarker` | Permission requests (command, file change, tool, network) with allow once, for the session, always, and deny. |
| `UserInputCard` | A question from the agent: single or multi select, free text, or a secret. |
| `NoticeToaster` | Runtime warnings. |
| `TurnRail` | A strip of ticks beside the transcript, one per turn: hover for a preview of the turn, click to jump to it, bookmark turns. Needs an `@container/chat` ancestor. |
| `TurnUsageAction` | A turn's token usage and the tools it used, as a hover-card button. |

The pure view models (`activity-model`, `approval-model`, `notice-model`, `shell-command-group`) are exported too and have no React dependency.

```tsx
import 'noop-ui/styles.css'
import { ChatRoot } from 'noop-ui'
import { UnifiedTurnTranscript, type AgentApproval, type AgentTurn, type AgentUserInput } from 'noop-ui/agent'

export function Transcript(props: { turns: AgentTurn[]; approvals: AgentApproval[]; userInputs: AgentUserInput[] }) {
  return (
    <ChatRoot theme="dark">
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
    </ChatRoot>
  )
}
```

## Noop workspace

`noop-ui/workspace` is the chat the Noop apps (Desktop, mobile, web) are built from. It is tied to Noop's runtime: the harness catalog, its bots and teams, and its Agent Protocol transport. The runtime types and helpers it needs are bundled, so it has no `@noop-build/*` dependency.

| Export | Renders or does |
|---|---|
| `ConversationWorkspace` | A whole chat: header, transcript, turn rail, approvals, and the Noop composer. `emptyTitle` sets the header line before the first message (default "Multi-agent workspace"); `showQuietReplies` keeps team members' quiet replies visible. |
| `UnifiedChatComposer` and its parts | The Noop composer: model, effort and permission pickers, mode chips, skills, attachments, the prompt queue, and steering while a turn runs. |
| `GroupChatView`, `TeamConversation`, `TeamComposer`, `PendingTeamMessages` | Team chat: members' messages, mentions, pending messages. |
| `BotSidebar`, `BotEditorDialog`, `BotAvatar` | Bot lists, the bot editor, and animated avatars. |
| `WorkspaceAttentionCard` | The empty-state summary of threads waiting for you, working, or with uncommitted changes. |
| `useUnifiedAgentChat`, `createUnifiedAgentProtocolClient`, `createHttpSseAgentTransport` | The chat state hook and the Agent Protocol client. |

`ConversationWorkspace` wraps its content in a `ChatRoot` whose host hooks call `window.noopDesktop.workspace` when it exists (`desktopChatHost()`), so local file links and images open in Noop Desktop and stay inert elsewhere. A thread's `accentColor` sets `--noop-thread-accent`, which tints the composer's primary action, the user bubble and bookmarked rail ticks.

## Development

From the repository root:

```bash
pnpm --filter noop-ui storybook    # every component and state, in every theme (toolbar)
pnpm --filter noop-ui test         # pure view-model tests
pnpm --filter noop-ui typecheck
pnpm --filter noop-ui build        # dist/: JavaScript, type declarations, styles.css
pnpm --filter noop-ui check:classes  # every Tailwind class in the sources carries `ucu:`
pnpm --filter noop-ui build:mobile [output]  # the mobile app's chat WebView (default: apps/mobile/src/session/unified-chat.generated.ts)
```

`smoke/` is a small Vite app that installs a packed tarball outside the monorepo and checks it in a browser: `pnpm pack`, then `sh smoke/run.sh noop-ui-<version>.tgz`. It uses Playwright's Chromium (`npx playwright install chromium`), or the browser at `CHROMIUM_PATH`.

## License

[MIT](./LICENSE)
