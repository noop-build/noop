import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import {
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  type AgentEvent,
} from "@noop-build/agent-runtime-contracts";
import { OpenCodeAgentDriver } from "@noop-build/opencode-agent-driver";

// The OpenCode driver speaks ACP, so the ACP replay CLI stands in for `opencode acp`.
const replayCli = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "__fixtures__",
  "acp-replay-cli.mjs",
);

it("OpenCode denies with a message by rejecting, then sending the message as the next prompt of the turn", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "opencode-driver-"));
  const clientLog = path.join(dir, "client.jsonl");
  const driver = new OpenCodeAgentDriver({
    binary: replayCli,
    binarySha256: createHash("sha256")
      .update(await readFile(replayCli))
      .digest("hex"),
    home: path.join(dir, "home"),
    environment: {
      ACP_REPLAY_RECORDING: path.join(
        path.dirname(replayCli),
        "copilot-1.0.112-edit-turn.jsonl",
      ),
      ACP_REPLAY_CLIENT_LOG: clientLog,
    },
    pendingRequestCapacity: 8,
    requestTimeoutMs: 5_000,
    shutdownTimeoutMs: 2_000,
  });
  await driver.initialize({
    clientInfo: { name: "test", title: null, version: "0" },
    capabilities: {} as never,
  });
  await driver.startSession({
    sessionId: "s1",
    generationFence: "g1",
    workspaceRoot: dir,
    executionProfile: {
      profileVersion: EXECUTION_PROFILE_VERSION,
      driver: {
        driverId: "opencode",
        requiredContractVersion: DRIVER_CONTRACT_VERSION,
      },
      workspaceRef: "w1",
      approvalPolicy: { policyRef: "ask" },
      toolGrants: [],
      mcpServerRefs: [],
      credentialRefs: [],
    },
    executionProfileDigest: "digest",
  });
  await driver.dispatch({
    commandId: "c1",
    command: {
      kind: "turn.dispatch",
      sessionId: "s1",
      turnId: "t1",
      input: {
        schemaVersion: "1",
        parts: [{ type: "text", text: "edit notes.txt" }],
      },
    },
  });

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
