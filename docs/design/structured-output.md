# Structured output (JSON-only turns)

Noop can ask any harness for a JSON-only final message, the agent counterpart
of OpenAI `response_format`:

| Request (`turn/start` `options`) | Meaning |
| --- | --- |
| `outputSchema: <JSON Schema>` | `json_schema`: the final agent message must be JSON that validates against the schema. |
| `outputJson: true` | `json_object`: the final agent message must be a single JSON value. Implied by `outputSchema`. |

`noop exec` is the main caller (see the CLI section of
`packages/desktop/README.md`). The Desktop composer never sets either option, so
normal turns are unchanged.

## Result

When the turn completes, the App Server sets `turn.structuredOutput` on the
completed turn (in `thread/read` and in the terminal `turn.changed` event):

```ts
structuredOutput?: {
  mode: 'native' | 'validated'
  ok: boolean
  value?: unknown     // the parsed JSON, when ok
  errors?: string[]   // readable parse/validation errors, when !ok
}
```

It is present only on turns that asked for `outputSchema` or `outputJson`.
When `ok`, the final agent message text is the JSON itself: the original text
if it was already bare JSON, otherwise the extracted JSON (prose and code
fences dropped). When `!ok`, the message is left as the agent wrote it.

The final agent message is the turn's last `agentMessage` item that is not
`phase: 'commentary'`. Extraction (`extractJsonValue`) accepts bare JSON, the
last ```` ```json ```` fenced block, or the last balanced top-level JSON
object/array in prose. Validation uses AJV (`strict: false`; draft-07 by
default, 2019-09 or 2020-12 when the schema's `$schema` says so).

## Modes

`structuredOutputMode(driverId, options)` in
`packages/agent-runtime-contracts/src/structured-output.ts` (imported as
`@noop-build/agent-runtime-contracts/structured-output`, kept out of the index
so AJV never reaches browser bundles) decides the mode.
The Driver Router and the App Server both call it, so they always agree.

- **native**: Codex with a schema that fits OpenAI strict mode (the root is
  an object; every object sets `additionalProperties: false` and lists all its
  properties in `required`). Codex sends `outputSchema` to the model as a
  strict `json_schema` response format, which rejects other schemas, so
  `resolveCodexExecutionOptions` passes `outputSchema` to Codex only when
  `isStrictJsonSchema` is true. Noop does not rewrite non-strict schemas to
  fit, because that would change what they mean (optional fields would become
  required). The App Server still parses and validates the final message.
- **validated**: everything else, which covers Codex with `outputJson` or with
  a non-strict schema, plus Claude, OpenCode, ACP harnesses (Cursor, Copilot,
  Grok, Hermes, ...), pi, and universal CLI harnesses. The Driver Router
  (`packages/unified-agent-runtime/src/driver-router.ts`, `dispatch`) appends a
  `<noop-output-format>` text part, built by `structuredOutputInstruction`,
  after the prompt. Every driver forwards text parts verbatim. The App Server
  validates the final message when the turn completes.

The Claude Agent SDK has a native `outputFormat: { type: 'json_schema' }`, but
it is an option of the whole `query()` call. The Claude driver keeps one
`query()` open across all of a session's turns, so the option cannot be set for
just one turn without restarting the session. Claude therefore runs in
validated mode.

## Repair

The runtime never adds turns of its own. It only injects the instruction,
validates the result, and records it on the turn, so the Desktop thread shows
exactly the turns a caller started. A caller can retry when it gets
`ok: false`. `noop exec` makes at most one repair turn on the same thread with
the same options, using `buildRepairPrompt(errors, schema)` as the prompt.

## Limitations

- In validated mode, the harness's echo of the user message includes the
  injected `<noop-output-format>` block, so the block appears in that thread's
  transcript.
- The App Server tracks a JSON-only turn in memory. If the process restarts
  while the turn is running, the turn is marked interrupted on reload and gets
  no `structuredOutput`.
- Validated mode depends on the model following the instruction. A
  non-compliant answer comes back with `ok: false` and errors; it is not
  enforced at decode time.
