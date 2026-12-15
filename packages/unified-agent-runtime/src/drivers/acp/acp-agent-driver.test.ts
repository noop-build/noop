import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  type AgentEvent,
} from "@noop-build/agent-runtime-contracts";
import { AcpAgentDriver, type AcpAgentProfile } from "./acp-agent-driver.js";
import { COPILOT_ACP_PROFILE } from "./copilot-acp-profile.js";
import { GROK_ACP_PROFILE } from "./grok-acp-profile.js";

const fixtures = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "__fixtures__",
);

async function startReplayDriver(
  profile: AcpAgentProfile,
  recording: string,
  environment: Record<string, string> = {},
  modelRef?: string,
) {
  const driver = new AcpAgentDriver(profile, {
    binary: path.join(fixtures, "acp-replay-cli.mjs"),
    environment: {
      ACP_REPLAY_RECORDING: path.join(fixtures, recording),
      ...environment,
    },
  });
  await driver.initialize({
    clientInfo: { name: "test", title: null, version: "0" },
    capabilities: {
      methods: [],
      eventSchemaVersions: [],
      inputPartKinds: ["text"],
      notificationMethods: null,
      experimentalCapabilities: [],
    },
  });
  await driver.startSession({
    sessionId: "s1",
    generationFence: "g1",
    workspaceRoot: await mkdtemp(path.join(os.tmpdir(), "acp-driver-")),
    executionProfile: {
      profileVersion: EXECUTION_PROFILE_VERSION,
      driver: {
        driverId: profile.descriptor.driverId,
        requiredContractVersion: DRIVER_CONTRACT_VERSION,
      },
      workspaceRef: "w1",
      approvalPolicy: { policyRef: "ask" },
      toolGrants: [],
      mcpServerRefs: [],
      credentialRefs: [],
      ...(modelRef ? { modelRef } : {}),
    },
    executionProfileDigest: "digest",
  });
  return driver;
}

it("maps a recorded Copilot turn to canonical events and answers its approval", async () => {
  const driver = await startReplayDriver(
    COPILOT_ACP_PROFILE,
    "copilot-1.0.112-edit-turn.jsonl",
  );
  await driver.dispatch({
    commandId: "c1",
    command: {
      kind: "turn.dispatch",
      sessionId: "s1",
      turnId: "t1",
      input: {
        schemaVersion: "agent-input-v1",
        parts: [{ type: "text", text: "edit notes.txt" }],
      },
    },
  } as Parameters<typeof driver.dispatch>[0]);

  const events: AgentEvent[] = [];
  for await (const batch of driver.events({} as never)) {
    for (const event of batch.events) {
      events.push(event);
      if (event.payload.type === "approval.requested") {
        await driver.respond({
          sessionId: "s1",
          requestId: event.payload.request.requestRef,
          response: { decision: "accept" },
        });
      }
      if (event.payload.type === "turn.completed")
        await driver.shutdown("test" as never);
    }
  }

  const payloads = events.map((event) => event.payload);
  const completedTools = payloads.flatMap((payload) =>
    payload.type === "item.completed" && payload.item.type === "toolCall"
      ? [payload.item]
      : [],
  );
  assert.deepEqual(
    completedTools.map((item) => item.tool.name),
    ["read", "edit", "bash"],
  );
  assert.match(JSON.stringify(completedTools[1]?.output), /BETA/);
  assert.ok(
    payloads.some(
      (payload) =>
        payload.type === "item.delta" && payload.delta.type === "messageText",
    ),
  );
  const resolved = payloads.find(
    (payload) => payload.type === "approval.resolved",
  );
  assert.equal(
    resolved?.type === "approval.resolved" && resolved.nativeResolution,
    "accepted",
  );
  const usage = payloads.findLast(
    (payload) => payload.type === "usage.updated",
  );
  assert.equal(
    usage?.type === "usage.updated" && usage.usage.total.inputTokens,
    74345,
  );
  // The context ring reads `last`: occupancy the agent reported, not the turn's summed usage.
  assert.deepEqual(
    usage?.type === "usage.updated" && [
      usage.usage.last.totalTokens,
      usage.usage.modelContextWindow,
    ],
    [19599, 272000],
  );
  const completed = payloads.at(-1);
  assert.equal(
    completed?.type === "turn.completed" && completed.turn.status,
    "completed",
  );
});

it("sends image input and round-trips a Grok question through userInput events", async () => {
  const clientLog = path.join(
    await mkdtemp(path.join(os.tmpdir(), "acp-replay-log-")),
    "client.jsonl",
  );
  const driver = await startReplayDriver(
    GROK_ACP_PROFILE,
    "grok-ask-user-question.jsonl",
    { ACP_REPLAY_CLIENT_LOG: clientLog },
  );
  await driver.dispatch({
    commandId: "c1",
    command: {
      kind: "turn.dispatch",
      sessionId: "s1",
      turnId: "t1",
      input: {
        schemaVersion: "agent-input-v1",
        parts: [
          { type: "text", text: "what is this?" },
          {
            type: "image",
            content: { artifactRef: "data:image/png;base64,iVBORw0KGgo=", mediaType: "image/png" },
          },
        ],
      },
    },
  } as Parameters<typeof driver.dispatch>[0]);

  const payloads: AgentEvent["payload"][] = [];
  for await (const batch of driver.events({} as never)) {
    for (const event of batch.events) {
      payloads.push(event.payload);
      if (event.payload.type === "userInput.requested") {
        await driver.respond({
          sessionId: "s1",
          requestId: event.payload.request.requestRef,
          response: { answers: { q1: ["o2"], q2: ["o1", "Mango"] } },
        });
      }
      if (event.payload.type === "turn.completed")
        await driver.shutdown("test" as never);
    }
  }

  const requested = payloads.find((p) => p.type === "userInput.requested");
  assert.deepEqual(
    requested?.type === "userInput.requested" &&
      requested.request.questions.map((q) => [q.questionId, q.maxSelections, q.options?.map((o) => o.optionId)]),
    [
      ["q1", 1, ["o1", "o2"]],
      ["q2", 2, ["o1", "o2"]],
    ],
  );
  assert.ok(payloads.some((p) => p.type === "userInput.resolved"));
  const sent = (await readFile(clientLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    sent.find((m) => m.method === "session/prompt").params.prompt,
    [
      { type: "text", text: "what is this?" },
      { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" },
    ],
  );
  assert.deepEqual(sent.find((m) => m.id === 7 && !m.method).result, {
    outcome: "accepted",
    answers: { "Which color?": "Blue", "Which fruits?": ["Apple", "Other"] },
    annotations: { "Which fruits?": { notes: "Mango" } },
  });
  const completed = payloads.at(-1);
  assert.equal(completed?.type === "turn.completed" && completed.turn.status, "completed");
});

it("cancels a pending Grok question on interrupt and tells the client", async () => {
  const clientLog = path.join(
    await mkdtemp(path.join(os.tmpdir(), "acp-replay-log-")),
    "client.jsonl",
  );
  const driver = await startReplayDriver(
    GROK_ACP_PROFILE,
    "grok-ask-user-question.jsonl",
    { ACP_REPLAY_CLIENT_LOG: clientLog },
  );
  await driver.dispatch({
    commandId: "c1",
    command: {
      kind: "turn.dispatch",
      sessionId: "s1",
      turnId: "t1",
      input: {
        schemaVersion: "agent-input-v1",
        parts: [{ type: "text", text: "what is this?" }],
      },
    },
  } as Parameters<typeof driver.dispatch>[0]);

  const payloads: AgentEvent["payload"][] = [];
  for await (const batch of driver.events({} as never)) {
    for (const event of batch.events) {
      payloads.push(event.payload);
      if (event.payload.type === "userInput.requested") {
        const requestRef = event.payload.request.requestRef;
        await driver.interrupt({ sessionId: "s1", turnId: "t1", generationFence: "g1" });
        await assert.rejects(
          driver.respond({ sessionId: "s1", requestId: requestRef, response: { answers: {} } }),
          /request .+ is not pending/,
        );
      }
      if (event.payload.type === "turn.completed")
        await driver.shutdown("test" as never);
    }
  }

  const requested = payloads.find((p) => p.type === "userInput.requested");
  const resolved = payloads.find((p) => p.type === "userInput.resolved");
  assert.equal(
    resolved?.type === "userInput.resolved" && resolved.requestRef,
    requested?.type === "userInput.requested" && requested.request.requestRef,
  );
  const sent = (await readFile(clientLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(sent.find((m) => m.id === 7 && !m.method).result, { outcome: "cancelled" });
});

it("cancels a pending Copilot approval on interrupt and tells the client", async () => {
  const clientLog = path.join(
    await mkdtemp(path.join(os.tmpdir(), "acp-replay-log-")),
    "client.jsonl",
  );
  const driver = await startReplayDriver(
    COPILOT_ACP_PROFILE,
    "copilot-1.0.112-edit-turn.jsonl",
    { ACP_REPLAY_CLIENT_LOG: clientLog },
  );
  await driver.dispatch({
    commandId: "c1",
    command: {
      kind: "turn.dispatch",
      sessionId: "s1",
      turnId: "t1",
      input: {
        schemaVersion: "agent-input-v1",
        parts: [{ type: "text", text: "edit notes.txt" }],
      },
    },
  } as Parameters<typeof driver.dispatch>[0]);

  const payloads: AgentEvent["payload"][] = [];
  for await (const batch of driver.events({} as never)) {
    for (const event of batch.events) {
      payloads.push(event.payload);
      if (event.payload.type === "approval.requested") {
        const requestRef = event.payload.request.requestRef;
        await driver.interrupt({ sessionId: "s1", turnId: "t1", generationFence: "g1" });
        await assert.rejects(
          driver.respond({ sessionId: "s1", requestId: requestRef, response: { decision: "accept" } }),
          /request .+ is not pending/,
        );
      }
      if (event.payload.type === "turn.completed")
        await driver.shutdown("test" as never);
    }
  }

  const requested = payloads.find((p) => p.type === "approval.requested");
  const resolved = payloads.find((p) => p.type === "approval.resolved");
  assert.deepEqual(
    resolved?.type === "approval.resolved" && [resolved.requestRef, resolved.nativeResolution],
    [requested?.type === "approval.requested" && requested.request.requestRef, "cancelled"],
  );
  const sent = (await readFile(clientLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(sent.find((m) => m.id === 0 && !m.method).result, {
    outcome: { outcome: "cancelled" },
  });
});

it("reloads the native session in a fresh process after the agent dies mid-turn", async () => {
  const clientLog = path.join(
    await mkdtemp(path.join(os.tmpdir(), "acp-replay-log-")),
    "client.jsonl",
  );
  const driver = await startReplayDriver(
    COPILOT_ACP_PROFILE,
    "copilot-1.0.112-edit-turn.jsonl",
    { ACP_REPLAY_CLIENT_LOG: clientLog },
  );
  const dispatchTurn = (turnId: string) =>
    driver.dispatch({
      commandId: `c-${turnId}`,
      command: {
        kind: "turn.dispatch",
        sessionId: "s1",
        turnId,
        input: { schemaVersion: "agent-input-v1", parts: [{ type: "text", text: "edit notes.txt" }] },
      },
    } as Parameters<typeof driver.dispatch>[0]);
  await dispatchTurn("t1");
  const firstPid = driver.diagnostics().processIds[0];

  const completed: { turnId: string; status: string }[] = [];
  for await (const batch of driver.events({} as never)) {
    for (const event of batch.events) {
      const payload = event.payload;
      if (payload.type === "approval.requested") {
        if (completed.length === 0) process.kill(firstPid!, "SIGKILL");
        else
          await driver.respond({ sessionId: "s1", requestId: payload.request.requestRef, response: { decision: "accept" } });
      }
      if (payload.type !== "turn.completed") continue;
      completed.push({ turnId: payload.turn.turnId, status: payload.turn.status });
      if (payload.turn.turnId === "t1") {
        // Let the dead connection settle its pending prompt before the next turn.
        await new Promise((resolve) => setTimeout(resolve, 200));
        await dispatchTurn("t2");
      } else await driver.shutdown("test" as never);
    }
  }

  assert.deepEqual(completed, [
    { turnId: "t1", status: "failed" },
    { turnId: "t2", status: "completed" },
  ]);
  const methods = (await readFile(clientLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line).method)
    .filter(Boolean);
  const secondProcess = methods.slice(methods.lastIndexOf("initialize"));
  assert.ok(methods.indexOf("initialize") !== methods.lastIndexOf("initialize"));
  assert.ok(secondProcess.indexOf("session/load") >= 0);
  assert.ok(secondProcess.indexOf("session/load") < secondProcess.indexOf("session/prompt"));
});

it("keeps the first stderr line when ACP initialization fails with long output", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "acp-stderr-"));
  const binary = path.join(dir, "noisy-acp-cli.mjs");
  // Floods stderr, then never answers initialize, so the request times out.
  await writeFile(
    binary,
    [
      "#!/usr/bin/env node",
      "if (process.argv.includes('--version')) { console.log('Noisy CLI 9.9.9'); process.exit(0) }",
      "process.stderr.write('FATAL: config.toml line 3 is invalid\\n')",
      "for (let i = 0; i < 200; i++) process.stderr.write(`retrying startup step ${i}\\n`)",
      "process.stderr.write('giving up\\n')",
      "process.stdin.resume()",
    ].join("\n"),
  );
  await chmod(binary, 0o755);
  const driver = new AcpAgentDriver(COPILOT_ACP_PROFILE, {
    binary,
    environment: {},
    requestTimeoutMs: 1_000,
  });
  await driver.initialize({
    clientInfo: { name: "test", title: null, version: "0" },
    capabilities: {
      methods: [],
      eventSchemaVersions: [],
      inputPartKinds: ["text"],
      notificationMethods: null,
      experimentalCapabilities: [],
    },
  });
  await assert.rejects(
    driver.startSession({
      sessionId: "s1",
      generationFence: "g1",
      workspaceRoot: dir,
      executionProfile: {
        profileVersion: EXECUTION_PROFILE_VERSION,
        driver: {
          driverId: COPILOT_ACP_PROFILE.descriptor.driverId,
          requiredContractVersion: DRIVER_CONTRACT_VERSION,
        },
        workspaceRef: "w1",
        approvalPolicy: { policyRef: "ask" },
        toolGrants: [],
        mcpServerRefs: [],
        credentialRefs: [],
      },
      executionProfileDigest: "digest",
    }),
    (error: Error) => {
      assert.match(
        error.message,
        new RegExp(`^${COPILOT_ACP_PROFILE.label} did not respond within \\d+(\\.\\d+)?s\\.\\n`),
      );
      assert.match(error.message, /FATAL: config\.toml line 3 is invalid/);
      assert.match(error.message, /chars truncated/);
      assert.match(error.message, /giving up$/);
      return true;
    },
  );
});

// --- approval justification (W5) ---
it("carries the ACP permission title as the approval reason", async () => {
  const driver = await startReplayDriver(
    COPILOT_ACP_PROFILE,
    "copilot-1.0.112-edit-turn.jsonl",
  );
  await driver.dispatch({
    commandId: "c1",
    command: {
      kind: "turn.dispatch",
      sessionId: "s1",
      turnId: "t1",
      input: {
        schemaVersion: "agent-input-v1",
        parts: [{ type: "text", text: "edit notes.txt" }],
      },
    },
  } as Parameters<typeof driver.dispatch>[0]);
  let reason: string | undefined;
  for await (const batch of driver.events({} as never)) {
    for (const event of batch.events) {
      if (event.payload.type === "approval.requested") {
        reason ??= event.payload.request.reason;
        await driver.respond({
          sessionId: "s1",
          requestId: event.payload.request.requestRef,
          response: { decision: "accept" },
        });
      }
      if (event.payload.type === "turn.completed")
        await driver.shutdown("test" as never);
    }
  }
  assert.equal(reason, "Update file");
});

it("denies with a message by rejecting, then sending the message as the next prompt of the turn", async () => {
  const clientLog = path.join(
    await mkdtemp(path.join(os.tmpdir(), "acp-replay-log-")),
    "client.jsonl",
  );
  const driver = await startReplayDriver(
    COPILOT_ACP_PROFILE,
    "copilot-1.0.112-edit-turn.jsonl",
    { ACP_REPLAY_CLIENT_LOG: clientLog },
  );
  await driver.dispatch({
    commandId: "c1",
    command: {
      kind: "turn.dispatch",
      sessionId: "s1",
      turnId: "t1",
      input: {
        schemaVersion: "agent-input-v1",
        parts: [{ type: "text", text: "edit notes.txt" }],
      },
    },
  } as Parameters<typeof driver.dispatch>[0]);

  let approvals = 0;
  const completed: AgentEvent["payload"][] = [];
  for await (const batch of driver.events({} as never)) {
    for (const event of batch.events) {
      if (event.payload.type === "approval.requested") {
        approvals += 1;
        // The replayed follow-up prompt asks again; accept that one.
        await driver.respond({
          sessionId: "s1",
          requestId: event.payload.request.requestRef,
          response:
            approvals === 1
              ? { choiceId: "reject_once", decision: "deny", message: "Use bash instead." }
              : { decision: "accept" },
        });
      }
      if (event.payload.type === "turn.completed") {
        completed.push(event.payload);
        await driver.shutdown("test" as never);
      }
    }
  }

  const sent = (await readFile(clientLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const answers = sent.filter((m) => !m.method && m.result?.outcome);
  assert.deepEqual(answers[0].result.outcome, { outcome: "selected", optionId: "reject_once" });
  assert.deepEqual(
    sent.filter((m) => m.method === "session/prompt").map((m) => m.params.prompt),
    [[{ type: "text", text: "edit notes.txt" }], [{ type: "text", text: "Use bash instead." }]],
  );
  assert.equal(completed.length, 1);
});

// --- canonical catalog ids reach the agent as native model ids ---
async function modelSwitchValue(modelRef: string): Promise<unknown> {
  const clientLog = path.join(
    await mkdtemp(path.join(os.tmpdir(), "acp-replay-log-")),
    "client.jsonl",
  );
  const driver = await startReplayDriver(
    COPILOT_ACP_PROFILE,
    "copilot-1.0.112-edit-turn.jsonl",
    { ACP_REPLAY_CLIENT_LOG: clientLog },
    modelRef,
  );
  await driver.shutdown("test" as never);
  const sent = (await readFile(clientLog, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  return sent.find((m) => m.method === "session/set_config_option")?.params
    .value;
}

it("sends the native model id when the modelRef is a canonical catalog id", async () => {
  assert.equal(
    await modelSwitchValue("copilot/github-copilot/gpt-6.1-terra"),
    "gpt-6.1-terra",
  );
});

it("sends a native modelRef unchanged", async () => {
  assert.equal(await modelSwitchValue("gpt-6.1-terra"), "gpt-6.1-terra");
});

it("keeps everything after the provider segment of a Grok canonical id", async () => {
  const sent = async (modelRef: string) => {
    const clientLog = path.join(
      await mkdtemp(path.join(os.tmpdir(), "acp-replay-log-")),
      "client.jsonl",
    );
    const driver = await startReplayDriver(
      GROK_ACP_PROFILE,
      "grok-ask-user-question.jsonl",
      { ACP_REPLAY_CLIENT_LOG: clientLog },
      modelRef,
    );
    await driver.shutdown("test" as never);
    return (await readFile(clientLog, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((m) => m.method === "session/set_model")?.params.modelId;
  };
  assert.equal(await sent("grok/custom/openrouter/qwen3-coder"), "openrouter/qwen3-coder");
  assert.equal(await sent("openrouter/qwen3-coder"), "openrouter/qwen3-coder");
  assert.equal(await sent("grok/xai/grok-4"), "grok-4");
});
