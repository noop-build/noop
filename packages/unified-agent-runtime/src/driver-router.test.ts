import assert from "node:assert/strict";
import { it } from "node:test";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  type BundledAgentDriver,
} from "@noop-build/agent-runtime-contracts";
import { createAcpDriverDescriptor } from "./drivers/acp/acp-agent-driver.js";
import { AgentDriverRouter } from "./driver-router.js";

it("resolves a registered $skill once before dispatch and steer, keeping Codex native", async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), "noop-skills-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const skillsRoot = path.join(root, "skills");
  await mkdir(skillsRoot);
  await symlink(root, path.join(skillsRoot, "notes"), "dir");
  await writeFile(path.join(root, "SKILL.md"), "Follow the source.");
  const text = { type: "text", text: "$notes and $notes $UNKNOWN $.. a$notes" };
  for (const driverId of ["cursor", "codex"]) {
    const seen: unknown[][] = [];
    const driver = {
      startSession: async () => ({ sessionId: "s" }),
      dispatch: async ({ command }: { command: { input: { parts: unknown[] } } }) => {
        seen.push(command.input.parts);
        return { accepted: true };
      },
    } as unknown as BundledAgentDriver;
    const descriptor = { ...createAcpDriverDescriptor("grok"), driverId };
    const router = new AgentDriverRouter([{ descriptor, driver }], { skillsRoot });
    await router.startSession({
      sessionId: "s", executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId, requiredContractVersion: DRIVER_CONTRACT_VERSION },
      },
    } as Parameters<typeof router.startSession>[0]);
    const skill = { type: "skill", name: "notes", skillRef: path.join(await realpath(root), "SKILL.md") };
    for (const kind of ["turn.dispatch", "turn.steer"]) {
      const parts = kind === "turn.dispatch" ? [text] : [text, skill];
      await router.dispatch({ command: { kind, sessionId: "s", input: { parts } } } as Parameters<typeof router.dispatch>[0]);
    }
    for (const parts of seen) {
      assert.equal(parts.length, 2);
      assert.deepEqual(parts[0], text);
      if (driverId === "codex") assert.deepEqual(parts[1], skill);
      else assert.match((parts[1] as { text: string }).text, /Follow the source\./);
    }
    assert.equal(seen.length, 2);
  }
});

it("keeps a closing session routed until its thread.closed event is consumed", async () => {
  const driver = {
    startSession: async (input: { sessionId: string }) => ({
      sessionId: input.sessionId,
    }),
    dispatch: async () => ({}),
    async *events() {
      yield {
        events: [
          {
            eventId: "e1",
            sessionId: "s1",
            payload: { type: "thread.closed" },
          },
        ],
      };
    },
  } as unknown as BundledAgentDriver;
  const router = new AgentDriverRouter([
    { descriptor: createAcpDriverDescriptor("grok"), driver },
  ]);
  await router.startSession({
    sessionId: "s1",
    executionProfile: {
      profileVersion: EXECUTION_PROFILE_VERSION,
      driver: {
        driverId: "grok",
        requiredContractVersion: DRIVER_CONTRACT_VERSION,
      },
    },
  } as Parameters<typeof router.startSession>[0]);

  await router.dispatch({
    command: { kind: "session.close", sessionId: "s1" },
  } as Parameters<typeof router.dispatch>[0]);

  let seen = 0;
  for await (const batch of router.events({} as never)) {
    seen += batch.events.length;
    assert.equal(router.driverIdForSession("s1"), "grok\u0000");
  }
  assert.equal(seen, 1);
  assert.throws(() => router.driverIdForSession("s1"), /no routed Driver/);
});

it("prepends session instructions, fenced, to the first turn of a driver without a native instruction channel", async () => {
  const dispatched: Array<{ driverId: string; parts: unknown[] }> = [];
  const fakeDriver = (driverId: string) =>
    ({
      startSession: async (input: { sessionId: string }) => ({ sessionId: input.sessionId }),
      dispatch: async (input: { commandId: string; command: { input: { parts: unknown[] } } }) => {
        dispatched.push({ driverId, parts: input.command.input.parts });
        return { accepted: true, commandId: input.commandId };
      },
      async *events() {},
    }) as unknown as BundledAgentDriver;
  const codexDescriptor = { ...createAcpDriverDescriptor("grok"), driverId: "codex" };
  const router = new AgentDriverRouter([
    { descriptor: createAcpDriverDescriptor("grok"), driver: fakeDriver("grok") },
    { descriptor: codexDescriptor, driver: fakeDriver("codex") },
  ]);
  const start = (sessionId: string, driverId: string, instructions?: string) =>
    router.startSession({
      sessionId,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId, requiredContractVersion: DRIVER_CONTRACT_VERSION },
        ...(instructions ? { instructions } : {}),
      },
    } as Parameters<typeof router.startSession>[0]);
  const turn = (sessionId: string, text: string) =>
    router.dispatch({
      commandId: `c-${sessionId}-${text}`,
      command: {
        kind: "turn.dispatch",
        sessionId,
        turnId: `t-${text}`,
        input: { schemaVersion: "1", parts: [{ type: "text", text }] },
      },
    } as Parameters<typeof router.dispatch>[0]);

  await start("acp-bot", "grok", "# You are Designer\nUSER.md: likes calm UIs");
  await start("codex-bot", "codex", "# You are Reviewer");
  await turn("acp-bot", "first");
  await turn("acp-bot", "second");
  await turn("codex-bot", "first");

  const [first, second, codex] = dispatched;
  assert.equal(first!.parts.length, 2);
  const fenced = (first!.parts[0] as { text: string }).text;
  assert.match(fenced, /^<noop-session-instructions>\n[\s\S]*# You are Designer\nUSER\.md: likes calm UIs\n<\/noop-session-instructions>/);
  assert.deepEqual(first!.parts[1], { type: "text", text: "first" });
  assert.deepEqual(second!.parts, [{ type: "text", text: "second" }]);
  // Codex gets them natively (developerInstructions), so its turn is untouched.
  assert.deepEqual(codex!.parts, [{ type: "text", text: "first" }]);
});

it("appends the JSON output instruction for validated-mode drivers, not for native Codex schemas", async () => {
  const dispatched: Array<{ driverId: string; parts: Array<{ text: string }>; options?: unknown }> = [];
  const fakeDriver = (driverId: string) =>
    ({
      startSession: async (input: { sessionId: string }) => ({ sessionId: input.sessionId }),
      dispatch: async (input: {
        commandId: string;
        command: { input: { parts: Array<{ text: string }> }; options?: unknown };
      }) => {
        dispatched.push({ driverId, parts: input.command.input.parts, options: input.command.options });
        return { accepted: true, commandId: input.commandId };
      },
      async *events() {},
    }) as unknown as BundledAgentDriver;
  const router = new AgentDriverRouter([
    { descriptor: createAcpDriverDescriptor("grok"), driver: fakeDriver("grok") },
    { descriptor: { ...createAcpDriverDescriptor("grok"), driverId: "codex" }, driver: fakeDriver("codex") },
    { descriptor: { ...createAcpDriverDescriptor("grok"), driverId: "claude" }, driver: fakeDriver("claude") },
  ]);
  for (const driverId of ["grok", "codex", "claude"]) {
    await router.startSession({
      sessionId: driverId,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: { driverId, requiredContractVersion: DRIVER_CONTRACT_VERSION },
      },
    } as Parameters<typeof router.startSession>[0]);
  }
  const strictSchema = {
    type: "object",
    properties: { verdict: { type: "string" } },
    required: ["verdict"],
    additionalProperties: false,
  };
  const looseSchema = { type: "object", properties: { verdict: { type: "string" } } };
  const turn = (sessionId: string, options?: Record<string, unknown>) =>
    router.dispatch({
      commandId: `c-${sessionId}-${dispatched.length}`,
      command: {
        kind: "turn.dispatch",
        sessionId,
        turnId: `t-${dispatched.length}`,
        input: { schemaVersion: "1", parts: [{ type: "text", text: "review the diff" }] },
        ...(options ? { options } : {}),
      },
    } as Parameters<typeof router.dispatch>[0]);

  await turn("grok", { outputJson: true });
  await turn("claude", { outputSchema: strictSchema });
  await turn("codex", { outputSchema: strictSchema });
  await turn("codex", { outputSchema: looseSchema });
  await turn("codex", { outputJson: true });
  await turn("grok");

  const [grokJson, claudeSchema, codexNative, codexLoose, codexJson, grokPlain] = dispatched;
  assert.equal(grokJson!.parts.length, 2);
  assert.deepEqual(grokJson!.parts[0], { type: "text", text: "review the diff" });
  assert.match(grokJson!.parts[1]!.text, /<noop-output-format>[\s\S]*ONLY a single JSON value/);
  assert.doesNotMatch(grokJson!.parts[1]!.text, /JSON Schema/);
  assert.ok(claudeSchema!.parts[1]!.text.includes(JSON.stringify(strictSchema)));
  // Codex enforces a strict schema natively: prompt untouched, schema passed through.
  assert.deepEqual(codexNative!.parts, [{ type: "text", text: "review the diff" }]);
  assert.deepEqual(codexNative!.options, { outputSchema: strictSchema });
  assert.ok(codexLoose!.parts[1]!.text.includes(JSON.stringify(looseSchema)));
  assert.equal(codexJson!.parts.length, 2);
  // A normal turn is untouched.
  assert.deepEqual(grokPlain!.parts, [{ type: "text", text: "review the diff" }]);
});

it("accepts session.close for a session that was never routed in this process", async () => {
  const router = new AgentDriverRouter([
    {
      descriptor: createAcpDriverDescriptor("grok"),
      driver: { async *events() {} } as unknown as BundledAgentDriver,
    },
  ]);
  const acceptance = await router.dispatch({
    commandId: "c1",
    command: { kind: "session.close", sessionId: "old-thread" },
  } as Parameters<typeof router.dispatch>[0]);
  assert.deepEqual(acceptance, { accepted: true, commandId: "c1" });
});

const botEnv = (botId: string, project = botId) => ({
  AI_MEMORY_WORKSPACE: `bot-${botId}`,
  AI_MEMORY_PROJECT: project,
  AI_MEMORY_HOME: "/noop/ai-memory/brief-home",
});

it("starts one Codex driver per (bot scope, account), reuses it for the same pair, and merges its events", async () => {
  const created: Array<{ configRef?: string; scope: string }> = [];
  const started: Array<{ driver: string; sessionId: string }> = [];
  const fakeDriver = (name: string, events: Array<{ eventId: string; sessionId: string }> = []) =>
    ({
      initialize: async () => ({
        capabilities: { sessions: true, turns: true, interrupts: true, steer: true, serverRequests: true },
        driverGeneration: 1,
      }),
      startSession: async (input: { sessionId: string }) => {
        started.push({ driver: name, sessionId: input.sessionId });
        return { sessionId: input.sessionId };
      },
      resumeSession: async (input: { sessionId: string }) => {
        started.push({ driver: name, sessionId: input.sessionId });
        return { sessionId: input.sessionId };
      },
      async *events() {
        for (const event of events) yield { events: [{ ...event, payload: { type: "turn.started" } }] };
      },
    }) as unknown as BundledAgentDriver;
  const codexDescriptor = { ...createAcpDriverDescriptor("grok"), driverId: "codex" };
  const router = new AgentDriverRouter(
    [
      { descriptor: codexDescriptor, driver: fakeDriver("acct-a"), configRef: "codex-account:a" },
      { descriptor: codexDescriptor, driver: fakeDriver("acct-b"), configRef: "codex-account:b" },
    ],
    {
      deriveBotDriver: (base, aiMemoryEnv) => {
        const scope = `${aiMemoryEnv.AI_MEMORY_WORKSPACE}/${aiMemoryEnv.AI_MEMORY_PROJECT}`;
        created.push({ configRef: base.configRef, scope });
        const name = `${base.configRef}|${scope}`;
        return {
          ...base,
          aiMemoryEnv,
          driver: fakeDriver(name, [{ eventId: "e1", sessionId: `from-${name}` }]),
        };
      },
    }
  );
  await router.initialize({} as never);
  const profile = (configRef: string, aiMemoryEnv?: ReturnType<typeof botEnv>) => ({
    profileVersion: EXECUTION_PROFILE_VERSION,
    driver: { driverId: "codex", requiredContractVersion: DRIVER_CONTRACT_VERSION, configRef },
    ...(aiMemoryEnv ? { aiMemoryEnv } : {}),
  });
  const start = (sessionId: string, configRef: string, aiMemoryEnv?: ReturnType<typeof botEnv>) =>
    router.startSession({ sessionId, executionProfile: profile(configRef, aiMemoryEnv) } as Parameters<
      typeof router.startSession
    >[0]);

  await Promise.all([start("s1", "codex-account:a", botEnv("x")), start("s2", "codex-account:a", botEnv("x"))]);
  await start("s3", "codex-account:a", botEnv("y"));
  await start("s4", "codex-account:b", botEnv("x"));
  await start("s5", "codex-account:a");
  // A renamed bot keeps its workspace but has a new project, fixed at spawn: a new process.
  await start("s7", "codex-account:a", botEnv("x", "x-renamed"));
  await router.resumeSession({
    sessionId: "s6",
    executionProfile: profile("codex-account:a", botEnv("x")),
  } as Parameters<typeof router.resumeSession>[0]);

  assert.deepEqual(created, [
    { configRef: "codex-account:a", scope: "bot-x/x" },
    { configRef: "codex-account:a", scope: "bot-y/y" },
    { configRef: "codex-account:b", scope: "bot-x/x" },
    { configRef: "codex-account:a", scope: "bot-x/x-renamed" },
  ]);
  const driverOf = new Map(started.map(({ driver, sessionId }) => [sessionId, driver]));
  assert.equal(driverOf.get("s1"), "codex-account:a|bot-x/x");
  assert.equal(driverOf.get("s2"), driverOf.get("s1"));
  assert.equal(driverOf.get("s6"), driverOf.get("s1"));
  assert.equal(driverOf.get("s3"), "codex-account:a|bot-y/y");
  assert.equal(driverOf.get("s4"), "codex-account:b|bot-x/x");
  assert.equal(driverOf.get("s7"), "codex-account:a|bot-x/x-renamed");
  // A session with no bot env keeps the account's own driver.
  assert.equal(driverOf.get("s5"), "acct-a");

  const eventIds: string[] = [];
  for await (const batch of router.events({} as never)) {
    eventIds.push(...batch.events.map((event) => event.eventId));
  }
  assert.deepEqual(eventIds.sort(), [
    "codex-account:a@bot-x/x-renamed:e1",
    "codex-account:a@bot-x/x:e1",
    "codex-account:a@bot-y/y:e1",
    "codex-account:b@bot-x/x:e1",
  ]);
});

it("picks up a per-bot driver added while events are already being consumed", async () => {
  let releaseBase!: () => void;
  const baseDone = new Promise<void>((resolve) => {
    releaseBase = resolve;
  });
  const codexDescriptor = { ...createAcpDriverDescriptor("grok"), driverId: "codex" };
  const base = {
    initialize: async () => ({
      capabilities: { sessions: true, turns: true, interrupts: true, steer: true, serverRequests: true },
      driverGeneration: 1,
    }),
    async *events() {
      await baseDone;
    },
  } as unknown as BundledAgentDriver;
  const botDriver = {
    initialize: base.initialize,
    startSession: async (input: { sessionId: string }) => ({ sessionId: input.sessionId }),
    async *events() {
      yield { events: [{ eventId: "late", sessionId: "s1", payload: { type: "turn.started" } }] };
      releaseBase();
    },
  } as unknown as BundledAgentDriver;
  const router = new AgentDriverRouter(
    [{ descriptor: codexDescriptor, driver: base, configRef: "codex-account:a" }],
    { deriveBotDriver: (route, aiMemoryEnv) => ({ ...route, aiMemoryEnv, driver: botDriver }) }
  );
  await router.initialize({} as never);
  const seen: string[] = [];
  const consuming = (async () => {
    for await (const batch of router.events({} as never)) seen.push(...batch.events.map((e) => e.eventId));
  })();
  await router.startSession({
    sessionId: "s1",
    executionProfile: {
      profileVersion: EXECUTION_PROFILE_VERSION,
      driver: { driverId: "codex", requiredContractVersion: DRIVER_CONTRACT_VERSION, configRef: "codex-account:a" },
      aiMemoryEnv: botEnv("x"),
    },
  } as Parameters<typeof router.startSession>[0]);
  await consuming;
  assert.deepEqual(seen, ["codex-account:a@bot-x/x:late"]);
});
