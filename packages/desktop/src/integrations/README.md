# integrations

Noop's direct MCP connections: the MCP servers the user adds in Settings, their
sign-ins and saved secrets, servers moved in from an agent's own config, and
Stripe Link's agent wallet, which is installed as one of those servers.

Code outside this folder imports only these three entry points:

- `index.ts`: browser-safe types and pure helpers for the renderer, preload,
  `shared/desktop-api.ts` and the daemon protocol. No node or MCP SDK code.
- `desktop.ts`: Electron main. `createIntegrations` builds the store, the OAuth
  sign-in, the MCP service and the Link wallet; `registerIntegrationsIpc`
  registers their IPC handlers.
- `daemon.ts`: the app-server daemon. `DaemonIntegrations` holds the server
  list and credentials, runs the relay and resolves each session's servers.

How a server reaches an agent: Desktop's store writes the list to
`$NOOP_HOME/mcp/servers.v1.json` and hands credentials to the daemon. For each
agent session the daemon picks the servers that apply, and the harness drivers
inject them in each harness's own format. URL servers with saved credentials and
command servers marked as a shared process go through the daemon's loopback
relay, so the agent holds the relay token, never the secret. A command server
that is not shared is started by the agent, which receives its secret env values.

Secrets live in `$NOOP_HOME/mcp/credentials.v1.enc`, encrypted with Electron
`safeStorage`; Link keeps its own auth file in `$NOOP_HOME/mcp`. Every
connection goes straight to each vendor's own MCP server, with no aggregator in
between.
