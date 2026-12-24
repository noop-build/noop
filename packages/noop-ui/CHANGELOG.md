# Changelog

## 0.4.0

The Noop Desktop and web chat now come from this package.

### Added

- `noop-ui/workspace`: the Noop chat workspace, with `ConversationWorkspace`, the Noop composer (`UnifiedChatComposer`, model, effort and permission pickers, mode chips, skills, the prompt queue with drag to reorder), team chat (`GroupChatView`, `TeamConversation`, `TeamComposer`), bots (`BotSidebar`, `BotEditorDialog`, `BotAvatar`), `WorkspaceAttentionCard`, the harness catalog, `useUnifiedAgentChat` and the Agent Protocol transport. Runtime types and helpers are bundled, so the package still has no `@noop-build/*` dependency.
- `noop-ui/transport` and `noop-ui/team-message`: the Agent Protocol client and the team-message parser, with no React or CSS, for Node code.
- `TurnRail` (in `noop-ui/agent`): one tick per turn beside the transcript, with a preview on hover, click to jump, and bookmarks kept per thread in `localStorage`. It needs an `@container/chat` ancestor; `ConversationWorkspace` has one.
- `TurnUsageAction` (in `noop-ui/agent`): a turn's token usage and tools, as a hover-card button in the answer's actions.
- `UnifiedTurnTranscript`: a "Loaded skills" line under the prompt, `renderTurnFooter`, `botName` and `showQuietReplies`.
- `ConversationWorkspace`: `emptyTitle` (default "Multi-agent workspace") and `showQuietReplies`.
- `app-drag` and `app-no-drag` classes for Electron window drag regions.
- `--chat-accent-strong` token, used for strong coral text (it was referenced but missing).
- `BotTemplateView`: a bot template whose `intro` is optional, for hosts whose templates have none.
- `noop-ui/ui`: `ColorPicker`, a saturation/brightness area, hue slider and `#RRGGBB` field (`value`, `onChange`).
- Bot avatars can use a custom color: the `BotEditorDialog` avatar picker has a Custom color swatch, `BotAvatar` and `resolveBotAvatar` accept a lowercase `#rrggbb`, and `botAvatarColors` returns its stops and mark color.

### Changed

- `UnifiedTurnTranscript` shows the progress line only when you pass `progressLabel`.
- Messages: the user bubble is at most 70% wide (85% in a narrow chat) with larger corners, text wraps anywhere, and raw HTML in agent markdown stays literal text.
- Bot avatar styles, workspace tokens (brand and agent-icon colours) and sidebar colours are part of `noop-ui/styles.css`.
- New dependency: `motion` (prompt queue reordering).
- Bot avatar presets are `coral`, `honey`, `lime`, `mint`, `sky`, `violet`, `orchid` and `graphite`; `tangerine`, `teal`, `indigo` and `rose` are gone, and a bot that stored one gets its derived palette. `avatarMarkup` no longer takes a palette: the tile and mark colors come from the avatar root's `--lo` and `--mark`.


## 0.3.2

### Changed

- `ChatStarters`: each prompt is a chip tinted with the accent colour (border, background, text, hover state) instead of plain text, so it reads as something to pick and not as a message.

## 0.3.1

### Added

- `DictationButton`: a mic button for the composer toolbar. Click to start and stop; while listening it shows the input level, while transcribing a spinner, and on failure a short message ("Microphone access denied", "Transcription failed"). Escape while listening cancels. Accessible name "Start dictation" / "Stop dictation", with `aria-pressed`.
- `useDictation({ transcribe, onText })`: the hook behind it. It records the microphone and hands your `transcribe` mono 16 kHz `Float32Array` PCM; the app supplies speech-to-text. Returns `{ status, level, error, start, stop, cancel }` and releases the microphone on stop, cancel and unmount.
- `ChatComposerHandle.insertText(text)`: inserts text at the caret (or at the end of a field the user has not been in), spaced from neighbouring words, without sending.

## 0.3.0

### Added

- Steps: the work of an assistant turn is drawn as a timeline, one node per step on a line running down the message. Reasoning is a step ("Thinking…", then "Thought" with its text), a tool is a step when its renderer has a `step`, and an active "Thinking…" step fills every pause while the turn is running. Two or more finished steps fold behind "Worked through N steps".
- `stepTool`: a renderer for read-only tools that shows the call as a step, with what it is doing (`running`) and what it did (`done`). Without `done` the tool leaves no trace.
- `step` on `ChatToolRenderer`, with `ChatToolStepProps` and `ChatStepView`, for renderers that draw their own steps.
- `chatThinkingPlacement`: where the "Thinking…" step goes for a given status and message list.
- `ChatPanel`: the chat docked beside the host's page as a `section` landmark. Resizable by dragging or with the keyboard (default 400px, minimum 320px), remembers its width with `storageKey`, stays mounted while closed, closes on Escape, and takes file drops anywhere on it (`onDropFiles`).
- `ChatPanelHeader` (title, shortcut, actions, close) and `ChatPanelBody` (scrolling area that follows new content unless the reader has scrolled up).
- `ChatStarters`: example prompts for an empty chat.
- `approvalTool`: a renderer for changes that wait for the user (an active step while preparing, the card, "Saving…", the result, "Not saved: …", a denied line).
- `ChatApprovalCard`: the card for `approvalTool`, with a confirm verb, "Not now", a disabled reason, focus on confirm so Enter approves, and `confirmButtonProps`.

### Changed

- `ChatMessages` no longer renders reasoning as the collapsible `Reasoning` block; it is a step. The `Reasoning` primitives are still exported.
- The "Thinking…" row is a step, and it now also shows between steps, not only before the first content.
- `chatMessageBlocks(message, options?)` returns `steps` blocks in place of `reasoning` blocks. `options.isStep` chooses the tool parts that are steps, and `options.thinking` appends the "Thinking…" step.
- `chatStatusView(status, error?)` no longer takes the messages and no longer returns `thinking`; use `chatThinkingPlacement`.

## 0.2.0

First release on npm, as `noop-ui`.

### Added

- `ChatMessages`: renders AI SDK v7 `UIMessage[]` (text, reasoning, files, sources, tool calls, data parts) with a status row ("Thinking…", error with Retry).
- A default tool card for every tool state, with Approve, Deny and Deny with reason for `approval-requested`. Wire it to `useChat().addToolApprovalResponse`.
- Typed `tools` and `dataParts` maps for custom renderers. Their output is placed in `[data-chat-slot]` and keeps the host's own styles.
- `ToolStatusLine`, a one-line tool summary for custom renderers, with `wrap` and pass-through `div` props (`role`, `aria-*`, `data-*`).
- `ChatComposer`: prompt box with file picker, paste and drag-and-drop, `FileUIPart` output, Stop while streaming, and type, size and count limits. `ref.addFiles(files)` for host drop zones, `renderAttachment` / `attachmentsClassName` for the attachment strip, `sendButtonProps` for Send.
- `ChatRoot`: theme scope (`theme`, `scheme`, `accent`), host hooks for desktop apps, and a portal container that keeps popovers in the chat's theme.
- `--chat-*` design tokens (every text size reads a `--chat-text-*` token; `--chat-text-md` is the body size) and the built-in `light`, `dark`, `dim` and `warm` themes, set with `data-theme` on any element. Themes nest.
- `noop-ui/ui`: the Radix-based controls the components are built from.

### Changed

- Agent Protocol renderers and view models moved to `noop-ui/agent`. Their types are bundled into its declarations.
- Ships compiled ESM, type declarations and `noop-ui/styles.css` (compiled CSS with `ucu:`-prefixed utilities and no global reset) instead of TypeScript and Tailwind source.
- Shiki loads on the first code block instead of with the package.
- Noop-only pieces (harness catalog, transport and hook, Noop composer, bots, team chat) are no longer part of the package.

### Removed

- The `motion` dependency. The shimmer is a CSS animation.
