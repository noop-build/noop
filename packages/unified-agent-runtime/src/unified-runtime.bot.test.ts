import assert from "node:assert/strict";
import { it } from "node:test";
import { codexBotDriverConfig, openCodeBotDriverConfig } from "./unified-runtime.js";

const aiMemoryEnv = {
  AI_MEMORY_WORKSPACE: "bot-x",
  AI_MEMORY_PROJECT: "new-bot-2",
  AI_MEMORY_HOME: "/noop/ai-memory/brief-home",
};

it("a bot's Codex app-server gets the lane config with the bot's ai-memory env and no quota polling", () => {
  const lane = {
    codexBinary: "/bin/codex",
    codexBinarySha256: "sha",
    codexHome: "/noop/accounts/codex/a",
    quotaFile: "/noop/accounts/codex/a.quota.json",
    accountRef: "a",
    kind: "chatgpt",
    environment: { NOOP_ORCHESTRATION_URL: "http://127.0.0.1:1" },
    configOverrides: ["x=1"],
    pendingRequestCapacity: 8,
    requestTimeoutMs: 1_000,
    shutdownTimeoutMs: 1_000,
  };
  const config = codexBotDriverConfig(lane, aiMemoryEnv);
  assert.equal(config.codexHome, lane.codexHome);
  assert.deepEqual(config.configOverrides, ["x=1"]);
  assert.deepEqual(config.environment, { NOOP_ORCHESTRATION_URL: "http://127.0.0.1:1", ...aiMemoryEnv });
  assert.equal(config.quotaFile, undefined);
  assert.equal(config.accountRef, undefined);
});

it("a bot's OpenCode process keeps the route's config layer and adds the bot's ai-memory env", () => {
  const route = {
    binary: "/bin/opencode",
    binarySha256: "sha",
    home: "/noop/opencode",
    configOverlay: { plugin: ["file:///noop/ai-memory/opencode/ai-memory.ts"] },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 1_000,
    shutdownTimeoutMs: 1_000,
  };
  const config = openCodeBotDriverConfig(route, aiMemoryEnv);
  assert.deepEqual(config.configOverlay, route.configOverlay);
  assert.equal(config.home, route.home);
  assert.deepEqual(config.environment, aiMemoryEnv);
});

it("OpenCode runs with Noop's config layer (ai-memory plugin, MCP, skills) and the bot env on top", async () => {
  const { openCodeEnvironment } = await import("./harness-environment.js");
  const configOverlay = {
    plugin: ["file:///noop/ai-memory/opencode/ai-memory.ts"],
    mcp: { "ai-memory": { type: "local", command: ["/bin/ai-memory", "mcp-bridge"], enabled: true } },
    skills: { paths: ["/noop/ai-memory/skills/.agents/skills"] },
  };
  const env = openCodeEnvironment(
    { PATH: "/bin", OPENCODE_CONFIG_CONTENT: '{"plugin":["user"]}', NOOP_OPENCODE_CONFIG_OVERLAY: "{}" },
    { dataHome: "/noop/opencode/data", model: "github-copilot/gpt-6-luna", configOverlay, extra: aiMemoryEnv }
  );
  assert.deepEqual(JSON.parse(env.OPENCODE_CONFIG_CONTENT!), {
    ...configOverlay,
    model: "github-copilot/gpt-6-luna",
    share: "disabled",
    permission: { "*": "allow" },
  });
  assert.equal(env.AI_MEMORY_WORKSPACE, "bot-x");
  assert.equal(env.AI_MEMORY_PROJECT, "new-bot-2");
  assert.equal(env.AI_MEMORY_HOME, "/noop/ai-memory/brief-home");
  assert.equal(env.NOOP_OPENCODE_CONFIG_OVERLAY, undefined);
});
