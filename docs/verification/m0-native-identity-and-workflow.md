# M0 native identity and workflow verification

Date: 2026-09-14
Verdict: M0 blocked by native Skills discovery and a reproduced native logging
exposure. Current-token identity reuse passes; its safety acceptance, live renewal
and full account workflow isolation are not accepted.

## Mission execution

| Role | Agent | Responsibility |
| --- | --- | --- |
| Coordinator | `/root` | Scope, integration, actual bundled-runtime task, final checks |
| Implementation worker | `m0_skills_worker` | Native isolation investigation and repeatable failure verifier |
| Native-auth worker | `m0_auth_worker` | Source-home auth API and renewal ownership investigation |
| Independent reviewer | `m0_independent_reviewer` | Read-only scrutiny and independent black-box verification |

The original acceptance conditions remain unmet where noted below. A correct
failure reproducer does not make the failing product requirement pass.

## Independent review result

| Scope | Verdict | Evidence |
| --- | --- | --- |
| Native isolation failure verifier | approved | Independent run reproduced exit 1 and all 64 Skills; same 58 user/six system split |
| Current-token task functionality | Functional assertions passed; safety needs changes | Source identity and three file hashes retained; native response-cookie logging found |
| Full M0 readiness | blocked | SK1 fails, live AUTH2 remains unverified, task-log safety fails |

The verifier does not fingerprint the native bundle itself. The separate pinned
version and SHA-256 evidence below support this run; no future bundle validation
or compatibility surface has been added.

## Scope

Verify one existing ChatGPT login against an isolated native App Server without
copying auth files, refresh tokens, or modifying the original account selection.
This is a native feasibility probe, not a Desktop UI acceptance run or a completed
import of the user's real workflow.

## Observed result

| Check | Result |
| --- | --- |
| Native binary | Actual Desktop bundled `codex-cli 0.146.0` |
| Binary SHA-256 | `ae1d3ffe6d48aec6a4dc3f50e7eb8e0d11962485a6a9406c5a7012139383da02` |
| Effective home in the probe environment | `/Users/example/.codex`; `CODEX_HOME` was unset |
| Original native `account/read` | ChatGPT, Plus; no forced refresh |
| Isolated `account/read` | ChatGPT, Plus; same email as original; email not recorded |
| Native token source | `getAuthStatus { includeToken: true, refreshToken: false }`; runtime token is not extracted by parsing `auth.json` |
| Authentication mechanism | Experimental `chatgptAuthTokens`, native access token supplied through stdin in memory |
| Isolated credential store | `ephemeral` |
| Actual task | `gpt-5.6-sol`, completed |
| Isolated global instructions | Exact marker returned |
| Project-local instructions | Exact marker returned |
| Isolated test Skill | Native discovery succeeded; exact marker returned |
| Isolated `auth.json` | Absent after process exit |
| Original auth/config/global instructions | All three SHA-256 hashes unchanged |
| Source identity after the task | Same email, native JWT account ID, and auth method as before; identity values not recorded |
| Initial exact-source-token scan | 5,492 files scanned; zero exact source JWT matches. This was insufficient: it did not detect response cookies |
| Independent native-log inspection | SQLite/WAL contained JWT-shaped `set-cookie` values; safety acceptance failed |
| Probe App Server cleanup | Probe processes exited; pre-existing app processes were not stopped |

Actual task reply:

```text
NOOP_GLOBAL_7F2A PROJECT_LOCAL_8B3C NOOP_SKILL_9C4D
```

The task received constructed test instructions and an explicit native Skill input.
It did not receive these markers in its plain-text request. This proves execution
of those isolated files, not complete isolation of every native resource.

## Unresolved gates

1. The source native `AuthManager` can retain its managed OAuth lifecycle while
   an isolated runtime receives only a native access token. External-token mode
   still requires the host to route renewal: its `account/read(refreshToken:true)`
   does not refresh, and unauthorized requests can trigger a host refresh request.
   The present Noop Driver implements neither external login nor that auth request
   route. No real forced refresh was executed. Upstream tests and source establish
   protocol behavior, not successful live renewal of this user's account.
2. A fresh empty account still discovers 64 Skills: 58 user and six system. Of
   those user Skills, 57 resolve under `~/.agents/skills`; `ego-browser` resolves
   to the app's skill directory. All 58 are enabled. Native extra roots append
   rather than replace the fixed roots. Disabling the root itself, bundled Skills,
   or instructions does not satisfy the empty-account discovery condition.
   No native root replacement mechanism was found in pinned `0.146.0`. A UI filter
   would not prove execution isolation. Changing the bundled native runtime or
   the ownership boundary requires a decision before M1 implementation.
3. The user's existing config has seven MCP definitions and path references.
   Real Skill/MCP/path import has not been exercised. No MCP connection claim is
   made, and no secrets were projected to a Renderer.
4. Desktop entry, Device Login completion, two-account execution, and restart are
   later acceptance runs; none are claimed here.
5. Independent binary-inclusive inspection found JWT-shaped cookie values in
   native `logs_2.sqlite` and its WAL: six SQLite log rows, 11,316 `feedback_log_body` bytes,
   all with `set-cookie` features. This is not an exact match of the source auth
   token, and the earlier exact-token scan must not be described as a complete
   secrets check. No cookie values or message bodies were displayed. The old task
   roots were already mode 0700; their SQLite/sidecar files were tightened from
   0644 to 0600. They are retained locally, not shared. A native logging correction
   and fresh task/log inspection are required before safety can pass.

## Repeatable native failure verifier

```sh
rtk proxy node packages/desktop/scripts/verify-codex-workflow-isolation.mjs
```

Observed coordinator result: exit `1`, `status=native-blocked`, 64 total Skills,
58 user, six system, 57 source-user-root and one other user root. No isolated auth
file was created. The script uses a fresh temporary home and no authentication or
paid model call. It records names, paths, scopes and enabled state, not Skill bodies.
It deliberately does not suppress the failure or add a runtime workaround.

## Reproduction artifacts and primary sources

- Probe: `/tmp/noop-m0-probe.mjs`
- Latest native-token task result: `/tmp/noop-m0-run.EKEMEp/report.json`
- Coordinator Skills failure result: `/tmp/noop-m0-skills-4nuQls/report.json`
- Generated native schema: `/tmp/noop-m0-schema.JX50KJ`
- Native source checkout: `/tmp/noop-m0-auth-codex-src.wpCLBe`, upstream
  `rust-v0.146.0` / `e363b08c9175ac1cbe5893615dd2cb9ddf95043b`

Temporary paths are local execution artifacts, not durable product state. The
probe consumes the existing subscription for one real task. Although its own
JSON output omits credentials, native SQLite logging recorded response-cookie
values. Do not distribute the raw task directories. The sanitized result JSON
does not contain those cookie values.

Official protocol reference: [Codex App Server](https://learn.chatgpt.com/docs/app-server).
Pinned auth behavior: [native account processor](https://github.com/openai/codex/blob/e363b08c9175ac1cbe5893615dd2cb9ddf95043b/codex-rs/app-server/src/request_processors/account_processor.rs#L912-L980)
and [external-auth request bridge](https://github.com/openai/codex/blob/e363b08c9175ac1cbe5893615dd2cb9ddf95043b/codex-rs/app-server/src/external_auth.rs#L20-L95).
Pinned Skills roots: [native Skills loader](https://github.com/openai/codex/blob/e363b08c9175ac1cbe5893615dd2cb9ddf95043b/codex-rs/core-skills/src/loader.rs#L260-L360),
which appends extra roots and always includes the user-home `.agents/skills` root.

The source uses a process-local refresh lock. Concurrent refresh risk was inferred
from source, not reproduced. No single-owner coordinator, watcher, retry or token
sync mechanism has been added to address that hypothetical failure.

Native logging source: [App Server subscriber layers](https://github.com/openai/codex/blob/e363b08c9175ac1cbe5893615dd2cb9ddf95043b/codex-rs/app-server/src/lib.rs#L647-L675)
and [fixed SQLite TRACE filter](https://github.com/openai/codex/blob/e363b08c9175ac1cbe5893615dd2cb9ddf95043b/codex-rs/state/src/log_db.rs#L53-L63).
`RUST_LOG` affects stderr, not this fixed SQLite layer. Observed secret-shaped
cookie rows came from DEBUG `codex_http_client::client` (five rows, 8,410
`feedback_log_body` bytes) and INFO `codex_api::endpoint::responses_websocket`
(one row, 2,906 `feedback_log_body` bytes).

The auth worker found an existing native client constructor without request
logging, but it is not exposed as a host setting at the two ChatGPT client call
sites. WebSocket response headers are logged at INFO without a host disable
switch. Fixing both requires a minimal pinned-native source change and rebuild;
moving the database with `CODEX_SQLITE_HOME` would not remove the exposure.

Next repair: validate the native log correction and rerun safety checks. Next
decision: whether to make a minimal bundled-native Skills isolation change
while retaining account-owned workflows. Then verify the chosen mechanism and the
native renewal boundary. M1 implementation has not started.
