import {
  execFile,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { createHash } from "node:crypto";
import {
  access,
  constants as fsConstants,
  mkdir,
  readFile,
  stat,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import * as acp from "@agentclientprotocol/sdk";
import type {
  AgentCommand,
  AgentCommandAcceptance,
  AgentDriverInitialization,
  AgentDriverInitializeInput,
  AgentEvent,
  AgentEventBatch,
  AgentEventCursor,
  AgentInputPart,
  AgentItem,
  AgentServerResponse,
  AgentSessionBinding,
  AgentTokenUsage,
  AgentUserInputQuestion,
  BundledAgentDriver,
  CanonicalRuntimeAgentEventPayload,
  DriverDescriptor,
  InterruptAgentSession,
  JsonValue,
  OpenVaultTurn,
  ResumeAgentSession,
  SessionMcpResolver,
  ShutdownReason,
  StartAgentSession,
} from "@noop-build/agent-runtime-contracts";
import {
  agentInputPartPromptText,
  acpSessionMcpServers,
  DRIVER_CONTRACT_VERSION,
  EXECUTION_PROFILE_VERSION,
  HeadTailBuffer,
  truncateMiddle,
} from "@noop-build/agent-runtime-contracts";
import { vaultReply } from "../../vault-turn.js";

/** Vendor request outside the ACP standard set. */
export type AcpExtensionRequest =
  | {
      methods: readonly string[];
      /** Answers at once, without user input. */
      reply(params: unknown): { result: unknown; plan?: string };
    }
  | {
      methods: readonly string[];
      /** Asks the user; the driver holds the request until respond(), interrupt or close. */
      askUser: {
        questions(params: unknown): AgentUserInputQuestion[];
        /** `answers` maps questionId to chosen optionIds or free text. */
        answer(params: unknown, answers: Record<string, string[]>): unknown;
        cancelled: unknown;
      };
    };

/** Everything that differs between two ACP agents served by AcpAgentDriver. */
export type AcpAgentProfile = {
  descriptor: DriverDescriptor;
  label: string;
  args: readonly string[];
  /** Without one, an auth failure on session/new surfaces unchanged instead of as a login hint. */
  loginCommand?: string;
  /** Host variables that would silently override the signed-in account. */
  scrubEnvironment?: readonly string[];
  /** Variables for one agent process, applied over the configured environment. */
  spawnEnvironment?(workspaceKey: string): Promise<Record<string, string>>;
  minimumVersion?: string;
  /** Maps a requested model ref to the agent's model id; the default strips the driver prefix. */
  normalizeModelId?(modelRef: string | undefined): string | null;
  /** Always sends session/set_model and ignores failures: no advertised-model check, no warning. */
  bestEffortModelSwitch?: boolean;
  /** Session mode to switch to before each prompt, chosen from the modes the session offers. */
  sessionMode?(input: {
    collaborationModeRef?: string;
    availableModeIds: readonly string[];
  }): string | undefined;
  /** Vendor tool name classification, tried before the generic ACP-kind mapping. */
  classifyTool?(name: string, title: string | undefined): string | undefined;
  /** Picks an advertised auth method to call authenticate with, if any. */
  authMethod?(
    advertised: readonly string[],
    env: Readonly<Record<string, string | undefined>>,
  ): string | undefined;
  /** Vendor tool name and ACP kind carried outside the standard tool call fields. */
  toolMeta?(update: { _meta?: unknown }): { name?: string; kind?: string };
  /** Turn usage when the agent reports it outside the standard prompt response field. */
  usage?(response: acp.PromptResponse): acp.Usage | undefined;
  /** Vendor notification reporting how many tokens currently occupy the context window. */
  contextUsage?: {
    methods: readonly string[];
    read(
      params: unknown,
    ): { nativeSessionId: string; usedTokens: number } | undefined;
  };
  extensionRequests?: readonly AcpExtensionRequest[];
};

export function createAcpDriverDescriptor(driverId: string): DriverDescriptor {
  return {
    driverId,
    contractVersion: DRIVER_CONTRACT_VERSION,
    nativeSchemaVersion: `${driverId}-acp-v1`,
    supportedExecutionProfileVersions: [EXECUTION_PROFILE_VERSION],
    capabilities: ["sessions", "turns", "interrupts", "serverRequests"],
    supportedInputParts: ["text", "image", "skill"],
    supportedEventTypes: [
      "thread.started",
      "thread.metadataChanged",
      "thread.closed",
      "turn.started",
      "turn.completed",
      "turn.planUpdated",
      "item.started",
      "item.updated",
      "item.completed",
      "item.delta",
      "approval.requested",
      "approval.resolved",
      "userInput.requested",
      "userInput.resolved",
      "usage.updated",
      "warning.raised",
    ],
    requiredArtifacts: [driverId],
  };
}

export type AcpAgentDriverConfig = {
  binary: string;
  openVaultTurn?: OpenVaultTurn;
  binarySha256?: string;
  accountRef?: string;
  model?: string;
  environment?: Record<string, string>;
  pendingRequestCapacity?: number;
  requestTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  /** The host's MCP servers for each session, sent as ACP `mcpServers`. */
  resolveSessionMcpServers?: SessionMcpResolver;
};

type ActiveAcpTurn = {
  sessionId: string;
  nativeSessionId: string;
  turnId: string;
  generationFence: string;
  startedAt: string;
  currentMessageItems: Partial<Record<"message" | "reasoning", string>>;
  messageStep: number;
  itemIds: Set<string>;
  interrupted: boolean;
  /** User text from a "deny with a message", sent as the next prompt of this turn. */
  followUps: string[];
  vault?: ReturnType<typeof vaultReply>;
};

type PendingAcpApproval = {
  requestRef: string;
  sessionId: string;
  nativeSessionId: string;
  turnId: string;
  options: acp.PermissionOption[];
  resolve(response: acp.RequestPermissionResponse): void;
};

type PendingAcpUserInput = {
  requestRef: string;
  sessionId: string;
  turnId: string;
  params: unknown;
  askUser: Extract<AcpExtensionRequest, { askUser: unknown }>["askUser"];
  resolve(result: unknown): void;
};

type AcpSessionSettings = {
  /** Config option that selects the model, when the agent exposes one. */
  modelConfigId: string | null;
  currentModelId: string | null;
  availableModelIds: Set<string>;
  /** Config option in the `thought_level` category, when the agent exposes one. */
  effortConfigId: string | null;
  currentEffort: string | null;
  availableEfforts: Set<string>;
  /** Context window sizes the agent lists per model, when it does. */
  modelContextWindows: Map<string, number>;
  modes: { currentModeId: string; availableModeIds: string[] } | null;
};

type AcpWorkspaceProcess = {
  workspaceKey: string;
  child: ChildProcessWithoutNullStreams;
  connection: acp.ClientConnection;
  agentCapabilities: acp.AgentCapabilities | null;
  stderrTail: () => string;
};

export class AcpAgentDriver implements BundledAgentDriver {
  readonly #profile: AcpAgentProfile;
  readonly #config: AcpAgentDriverConfig;
  readonly #id: string;
  readonly #label: string;
  readonly #processes = new Map<string, Promise<AcpWorkspaceProcess>>();
  readonly #activeProcesses = new Map<string, AcpWorkspaceProcess>();
  readonly #sessions = new Map<
    string,
    AgentSessionBinding & {
      workspaceKey: string;
      needsNativeResume?: boolean;
      modelRef?: string;
    }
  >();
  readonly #sessionSettings = new Map<string, AcpSessionSettings>();
  readonly #nativeSessions = new Map<string, string>();
  readonly #activeTurns = new Map<string, ActiveAcpTurn>();
  readonly #turnRuns = new Map<string, Promise<void>>();
  readonly #items = new Map<string, AgentItem>();
  readonly #usageTotals = new Map<string, AgentTokenUsage>();
  readonly #contextWindows = new Map<string, number>();
  /** Tokens occupying the context window, as last reported by the agent. */
  readonly #contextUsed = new Map<string, number>();
  readonly #pendingApprovals = new Map<string, PendingAcpApproval>();
  readonly #pendingUserInputs = new Map<string, PendingAcpUserInput>();
  // Native sessions whose history is being replayed by session/load.
  readonly #replayingNativeSessions = new Set<string>();
  readonly #eventQueue: AgentEvent[] = [];
  readonly #eventWaiters = new Set<() => void>();
  #initialization: AgentDriverInitialization | null = null;
  #initializing: Promise<AgentDriverInitialization> | null = null;
  #generation = 0;
  #eventSequence = 0;
  #requestSequence = 0;
  #closed = false;

  constructor(profile: AcpAgentProfile, config: AcpAgentDriverConfig) {
    this.#profile = profile;
    this.#config = config;
    this.#id = profile.descriptor.driverId;
    this.#label = profile.label;
  }

  descriptor() {
    return this.#profile.descriptor;
  }

  diagnostics() {
    const processIds = [...this.#activeProcesses.values()]
      .map((proc) => proc.child.pid)
      .filter((pid): pid is number => typeof pid === "number");
    return { processIds, driverGeneration: this.#generation };
  }

  initialize(input: AgentDriverInitializeInput) {
    if (this.#initialization) return Promise.resolve(this.#initialization);
    this.#initializing ??= this.#initialize(input);
    return this.#initializing;
  }

  async startSession(input: StartAgentSession): Promise<AgentSessionBinding> {
    const proc = await this.#ensureWorkspaceProcess(input.workspaceRoot);
    const response = await this.#newSession(proc, input.workspaceRoot);
    const settings = extractSessionSettings(response);
    const binding: AgentSessionBinding = {
      sessionId: input.sessionId,
      nativeSessionId: response.sessionId,
      generationFence: input.generationFence,
    };
    this.#sessions.set(input.sessionId, {
      ...binding,
      workspaceKey: proc.workspaceKey,
      // Re-applied if the agent process is replaced and the session reloaded.
      modelRef: input.executionProfile.modelRef ?? this.#config.model,
    });
    this.#nativeSessions.set(response.sessionId, input.sessionId);
    this.#sessionSettings.set(input.sessionId, settings);
    this.#usageTotals.set(input.sessionId, zeroTokenUsage());

    await this.#configureSessionModel({
      connection: proc.connection,
      sessionId: input.sessionId,
      nativeSessionId: response.sessionId,
      settings,
      modelRef: input.executionProfile.modelRef ?? this.#config.model,
    });

    this.#emit(input.sessionId, undefined, { type: "thread.started" });
    this.#emit(input.sessionId, undefined, {
      type: "thread.metadataChanged",
      accountRef: this.#config.accountRef ?? `agent:${this.#id}`,
    });
    return binding;
  }

  async resumeSession(input: ResumeAgentSession): Promise<AgentSessionBinding> {
    const existing = this.#sessions.get(input.sessionId);
    if (existing) {
      return {
        sessionId: existing.sessionId,
        nativeSessionId: existing.nativeSessionId,
        generationFence: existing.generationFence,
      };
    }
    const workspaceKey = path.resolve(input.workspaceRoot);
    const binding: AgentSessionBinding = {
      sessionId: input.sessionId,
      nativeSessionId: input.nativeSessionId,
      generationFence: input.generationFence,
    };
    // Defer spawning the agent until a turn is actually dispatched on this thread.
    this.#sessions.set(input.sessionId, {
      ...binding,
      workspaceKey,
      needsNativeResume: true,
      modelRef: input.executionProfile?.modelRef ?? this.#config.model,
    });
    this.#nativeSessions.set(input.nativeSessionId, input.sessionId);
    this.#usageTotals.set(input.sessionId, zeroTokenUsage());
    return binding;
  }

  async #materializeResumedSession(sessionId: string): Promise<void> {
    const entry = this.#sessions.get(sessionId);
    if (!entry || !entry.needsNativeResume) return;
    const timeoutMs = this.#config.requestTimeoutMs ?? 120_000;
    const proc = await this.#ensureWorkspaceProcess(entry.workspaceKey);
    const connection = proc.connection;
    let nativeSessionId = entry.nativeSessionId;
    let settings: AcpSessionSettings;
    try {
      if (proc.agentCapabilities?.sessionCapabilities?.resume) {
        const response = await withTimeout(
          connection.agent.request(acp.methods.agent.session.resume, {
            sessionId: entry.nativeSessionId,
            cwd: entry.workspaceKey,
            mcpServers: await this.#mcpServers(proc),
          }),
          timeoutMs,
          this.#label,
        );
        settings = extractSessionSettings(response);
      } else if (proc.agentCapabilities?.loadSession) {
        // session/load replays the whole conversation as session/update
        // notifications; they are history, not output of the turn that is
        // waiting on this load.
        this.#replayingNativeSessions.add(entry.nativeSessionId);
        try {
          const response = await withTimeout(
            connection.agent.request(acp.methods.agent.session.load, {
              sessionId: entry.nativeSessionId,
              cwd: entry.workspaceKey,
              mcpServers: await this.#mcpServers(proc),
            }),
            timeoutMs,
            this.#label,
          );
          settings = extractSessionSettings(response);
        } finally {
          this.#replayingNativeSessions.delete(entry.nativeSessionId);
        }
      } else {
        throw new Error("resume unsupported");
      }
    } catch {
      const created = await this.#newSession(proc, entry.workspaceKey);
      this.#nativeSessions.delete(entry.nativeSessionId);
      nativeSessionId = created.sessionId;
      this.#nativeSessions.set(nativeSessionId, sessionId);
      settings = extractSessionSettings(created);
    }
    entry.nativeSessionId = nativeSessionId;
    entry.needsNativeResume = false;
    this.#sessionSettings.set(sessionId, settings);
    await this.#configureSessionModel({
      connection,
      sessionId,
      nativeSessionId,
      settings,
      modelRef: entry.modelRef,
    });
  }

  async dispatch(input: AgentCommand): Promise<AgentCommandAcceptance> {
    if (input.command.kind === "turn.interrupt") {
      const binding = this.#requiredSession(input.command.sessionId);
      await this.interrupt({
        sessionId: input.command.sessionId,
        turnId: input.command.turnId,
        generationFence:
          input.command.generationFence ?? binding.generationFence,
      });
      return { accepted: true, commandId: input.commandId };
    }
    if (input.command.kind === "session.close") {
      await this.#closeSession(input.command.sessionId);
      return { accepted: true, commandId: input.commandId };
    }
    if (input.command.kind !== "turn.dispatch") {
      throw new Error(
        `${this.#label} ACP Driver does not support ${input.command.kind}.`,
      );
    }
    const binding = this.#requiredSession(input.command.sessionId);
    if (this.#activeTurns.has(input.command.sessionId)) {
      throw new Error(
        `${this.#label} session ${input.command.sessionId} already has an active turn.`,
      );
    }
    const startedAt = new Date().toISOString();
    const activeTurn: ActiveAcpTurn = {
      sessionId: input.command.sessionId,
      nativeSessionId: binding.nativeSessionId,
      turnId: input.command.turnId,
      generationFence: binding.generationFence,
      startedAt,
      currentMessageItems: {},
      messageStep: 0,
      itemIds: new Set(),
      interrupted: false,
      followUps: [],
    };
    this.#activeTurns.set(input.command.sessionId, activeTurn);
    this.#emit(input.command.sessionId, input.command.turnId, {
      type: "turn.started",
      turn: {
        turnId: input.command.turnId,
        status: "inProgress",
        itemsView: "full",
        items: [],
        startedAt,
      },
    });

    const run = this.#runPrompt(
      activeTurn,
      binding.workspaceKey,
      input.command.input.parts,
      input.command.options?.modelRef,
      input.command.options?.reasoningEffort,
      input.command.options?.collaborationModeRef,
    );
    this.#turnRuns.set(input.command.sessionId, run);
    void run;

    return {
      accepted: true,
      commandId: input.commandId,
      turnBinding: {
        sessionId: input.command.sessionId,
        turnId: input.command.turnId,
        driverTurnId: `${this.#id}-acp:${binding.nativeSessionId}:${input.command.turnId}`,
        generationFence: binding.generationFence,
      },
    };
  }

  async *events(_input: AgentEventCursor): AsyncIterable<AgentEventBatch> {
    while (!this.#closed || this.#eventQueue.length > 0) {
      const event = this.#eventQueue.shift();
      if (event) {
        yield {
          sessionId: event.sessionId,
          cursor: event.cursor,
          events: [event],
        };
        continue;
      }
      await new Promise<void>((resolve) => this.#eventWaiters.add(resolve));
    }
  }

  async respond(input: AgentServerResponse) {
    const pendingInput = this.#pendingUserInputs.get(String(input.requestId));
    if (pendingInput) {
      if (pendingInput.sessionId !== input.sessionId) {
        throw new Error(
          `${this.#label} user input request ${pendingInput.requestRef} belongs to another session.`,
        );
      }
      this.#pendingUserInputs.delete(pendingInput.requestRef);
      pendingInput.resolve(
        pendingInput.askUser.answer(
          pendingInput.params,
          readUserInputAnswers(input.response),
        ),
      );
      this.#emit(pendingInput.sessionId, pendingInput.turnId, {
        type: "userInput.resolved",
        requestRef: pendingInput.requestRef,
      });
      return;
    }
    const pending = this.#pendingApprovals.get(String(input.requestId));
    if (!pending) {
      throw new Error(
        `${this.#label} request ${String(input.requestId)} is not pending.`,
      );
    }
    if (pending.sessionId !== input.sessionId) {
      throw new Error(
        `${this.#label} approval request ${pending.requestRef} belongs to another session.`,
      );
    }
    const option = selectPermissionOption(pending.options, input.response);
    // ACP permission outcomes carry only an option id: the user's text goes
    // to the agent as the next prompt of this turn.
    const message = denyMessage(input.response);
    const activeTurn = this.#activeTurns.get(pending.sessionId);
    if (
      message &&
      option?.kind.startsWith("reject") &&
      activeTurn?.turnId === pending.turnId
    ) {
      activeTurn.followUps.push(message);
    }
    this.#pendingApprovals.delete(pending.requestRef);
    pending.resolve(
      option
        ? { outcome: { outcome: "selected", optionId: option.optionId } }
        : { outcome: { outcome: "cancelled" } },
    );
    this.#emit(pending.sessionId, pending.turnId, {
      type: "approval.resolved",
      requestRef: pending.requestRef,
      nativeResolution: option
        ? option.kind.startsWith("allow")
          ? "accepted"
          : "declined"
        : "cancelled",
    });
  }

  async interrupt(input: InterruptAgentSession) {
    const binding = this.#requiredSession(input.sessionId);
    const activeTurn = this.#activeTurns.get(input.sessionId);
    if (!activeTurn || activeTurn.turnId !== input.turnId) return;
    activeTurn.interrupted = true;
    this.#cancelApprovalsForSession(input.sessionId);
    const proc = this.#activeProcesses.get(binding.workspaceKey);
    if (proc) {
      await proc.connection.agent.notify(acp.methods.agent.session.cancel, {
        sessionId: binding.nativeSessionId,
      });
    }
  }

  async shutdown(_reason: ShutdownReason) {
    if (this.#closed) return;
    this.#closed = true;
    for (const sessionId of this.#sessions.keys()) {
      this.#cancelApprovalsForSession(sessionId);
    }
    for (const proc of this.#activeProcesses.values()) {
      if (!proc.child.killed) proc.child.kill("SIGTERM");
    }
    this.#activeProcesses.clear();
    this.#processes.clear();
    this.#initialization = null;
    this.#initializing = null;
    this.#wakeConsumers();
  }

  async #initialize(
    input: AgentDriverInitializeInput,
  ): Promise<AgentDriverInitialization> {
    await verifyExecutable(this.#config.binary, this.#config.binarySha256);
    await this.#verifyMinimumVersion();
    this.#generation = input.processIncarnation ?? this.#generation + 1;
    this.#initialization = {
      capabilities: {
        sessions: true,
        turns: true,
        interrupts: true,
        steer: false,
        serverRequests: true,
      },
      driverGeneration: this.#generation,
    };
    return this.#initialization;
  }

  async #ensureWorkspaceProcess(
    workspaceRoot: string,
  ): Promise<AcpWorkspaceProcess> {
    const workspaceKey = path.resolve(workspaceRoot);
    const existing = this.#processes.get(workspaceKey);
    if (existing) return existing;
    const launching = this.#spawnWorkspaceProcess(workspaceKey);
    this.#processes.set(workspaceKey, launching);
    try {
      return await launching;
    } catch (error) {
      this.#processes.delete(workspaceKey);
      throw error;
    }
  }

  async #spawnWorkspaceProcess(
    workspaceKey: string,
  ): Promise<AcpWorkspaceProcess> {
    await mkdir(workspaceKey, { recursive: true }).catch(() => undefined);
    const env: Record<string, string | undefined> = { ...process.env };
    // Scrub only ambient host values; a token the host passes for this account must survive.
    for (const key of this.#profile.scrubEnvironment ?? []) delete env[key];
    Object.assign(env, this.#config.environment);
    if (this.#profile.spawnEnvironment) {
      Object.assign(env, await this.#profile.spawnEnvironment(workspaceKey));
    }

    const stderrBuffer = new HeadTailBuffer(32 * 1024);
    const child = spawn(this.#config.binary, [...this.#profile.args], {
      cwd: workspaceKey,
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      stderrBuffer.append(chunk);
    });

    const stream = acp.ndJsonStream(
      Writable.toWeb(child.stdin),
      Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>,
    );
    const app = acp
      .client({ name: `noop-${this.#id}-agent-driver` })
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) =>
        this.#requestPermission(params),
      )
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        this.#acceptSessionUpdate(params);
      });
    const contextUsage = this.#profile.contextUsage;
    for (const method of contextUsage?.methods ?? []) {
      app.onNotification(
        method,
        (params: unknown) => params,
        ({ params }) => {
          const report = contextUsage?.read(params);
          if (report) {
            this.#reportContextUsage(report.nativeSessionId, report.usedTokens);
          }
        },
      );
    }
    for (const extension of this.#profile.extensionRequests ?? []) {
      for (const method of extension.methods) {
        app.onRequest(
          method,
          (params: unknown) => params,
          ({ params }) => this.#settleExtensionRequest(extension, params),
        );
      }
    }
    const connection = app.connect(stream);

    child.once("exit", (code, signal) => {
      this.#activeProcesses.delete(workspaceKey);
      this.#processes.delete(workspaceKey);
      if (this.#closed) return;
      // The agent that asked is gone; nothing can answer these requests now.
      for (const [requestRef, pending] of this.#pendingApprovals) {
        if (this.#sessions.get(pending.sessionId)?.workspaceKey !== workspaceKey) {
          continue;
        }
        this.#pendingApprovals.delete(requestRef);
        this.#emit(pending.sessionId, pending.turnId, {
          type: "approval.resolved",
          requestRef,
          nativeResolution: "cancelled",
        });
      }
      for (const [requestRef, pending] of this.#pendingUserInputs) {
        if (this.#sessions.get(pending.sessionId)?.workspaceKey !== workspaceKey) {
          continue;
        }
        this.#pendingUserInputs.delete(requestRef);
        this.#emit(pending.sessionId, pending.turnId, {
          type: "userInput.resolved",
          requestRef,
        });
      }
      for (const [sessionId, binding] of this.#sessions.entries()) {
        if (binding.workspaceKey !== workspaceKey) continue;
        // The next process has never seen this native session; reload it before prompting.
        binding.needsNativeResume = true;
        const turn = this.#activeTurns.get(sessionId);
        if (!turn) continue;
        this.#finishContentItems(turn, "interrupted");
        const completedAt = new Date().toISOString();
        this.#emit(sessionId, turn.turnId, {
          type: "turn.completed",
          turn: {
            turnId: turn.turnId,
            status: "failed",
            itemsView: "full",
            items: [],
            startedAt: turn.startedAt,
            completedAt,
            durationMs: Math.max(
              0,
              Date.parse(completedAt) - Date.parse(turn.startedAt),
            ),
            error: {
              code: `${this.#id}_acp_exited`,
              message:
                truncateMiddle(stderrBuffer.text.trim(), 600) ||
                (signal
                  ? `${this.#label} was stopped by ${signal}.`
                  : code !== null
                    ? `${this.#label} exited with code ${code}.`
                    : `${this.#label} exited.`),
              category: "execution",
              retryable: true,
            },
          },
        });
        this.#cleanupTurn(turn);
      }
    });

    try {
      const timeoutMs = this.#config.requestTimeoutMs ?? 120_000;
      const response = await withTimeout(
        connection.agent.request(acp.methods.agent.initialize, {
          protocolVersion: acp.PROTOCOL_VERSION,
          clientCapabilities: {},
        }),
        timeoutMs,
        this.#label,
      );
      const authMethod = this.#profile.authMethod?.(
        (response.authMethods ?? []).map((method) => method.id),
        env,
      );
      if (authMethod) {
        await withTimeout(
          connection.agent.request(acp.methods.agent.authenticate, {
            methodId: authMethod,
          }),
          timeoutMs,
          this.#label,
        );
      }
      const proc: AcpWorkspaceProcess = {
        workspaceKey,
        child,
        connection,
        agentCapabilities: response.agentCapabilities ?? null,
        stderrTail: () => stderrBuffer.text,
      };
      this.#activeProcesses.set(workspaceKey, proc);
      return proc;
    } catch (error) {
      if (!child.killed) child.kill("SIGTERM");
      const detail = truncateMiddle(stderrBuffer.text.trim(), 600);
      const cause = error instanceof Error ? error.message : String(error);
      const summary = cause.startsWith(this.#label)
        ? cause
        : `${this.#label} could not start: ${cause}`;
      throw new Error(`${summary}${detail ? `\n${detail}` : ""}`);
    }
  }

  async #verifyMinimumVersion() {
    const minimum = this.#profile.minimumVersion;
    if (!minimum) return;
    const { stdout } = await promisify(execFile)(this.#config.binary, [
      "--version",
    ]);
    const installed = /\d+\.\d+\.\d+/.exec(stdout)?.[0];
    if (!installed || compareVersions(installed, minimum) < 0) {
      throw new Error(
        `${this.#label} CLI ${installed ?? "(unknown version)"} is too old; ${minimum} or newer is required.`,
      );
    }
  }

  /** The host's MCP servers for a session in `proc`'s folder. */
  async #mcpServers(proc: AcpWorkspaceProcess): Promise<acp.McpServer[]> {
    if (!this.#config.resolveSessionMcpServers) return [];
    const capabilities = proc.agentCapabilities?.mcpCapabilities ?? {};
    return acpSessionMcpServers(
      await this.#config.resolveSessionMcpServers({
        harnessId: this.#id,
        workspaceRoot: proc.workspaceKey,
        httpSupported: capabilities.http === true,
      }),
      capabilities,
    );
  }

  async #newSession(proc: AcpWorkspaceProcess, cwd: string) {
    try {
      return await withTimeout(
        proc.connection.agent.request(acp.methods.agent.session.new, {
          cwd,
          mcpServers: await this.#mcpServers(proc),
        }),
        this.#config.requestTimeoutMs ?? 120_000,
        this.#label,
      );
    } catch (error) {
      // A JSON-RPC error often says only "Internal error"; the agent's reason is in `data`.
      const data = (error as { data?: unknown } | null)?.data;
      const details =
        typeof data === "object" && data !== null
          ? ((data as { details?: unknown }).details ??
            (data as { message?: unknown }).message)
          : undefined;
      const baseMessage =
        error instanceof Error ? error.message : String(error);
      const message =
        typeof details === "string" && details.trim()
          ? `${baseMessage}: ${details.trim()}`
          : baseMessage;
      if (this.#profile.loginCommand && /auth/i.test(message)) {
        // A stored-account lane carries its own credential; `login` would not fix it.
        if (this.#config.accountRef) {
          throw new Error(
            `${this.#label} rejected this account's credentials. Check or replace them in Settings.`,
          );
        }
        throw new Error(
          `${this.#label} is not signed in. Run \`${this.#profile.loginCommand}\` in a terminal, then try again.`,
        );
      }
      if (message !== baseMessage) throw new Error(message);
      throw error;
    }
  }

  async #configureSessionModel(input: {
    connection: acp.ClientConnection;
    sessionId: string;
    nativeSessionId: string;
    settings: AcpSessionSettings;
    modelRef?: string;
  }) {
    const modelId = this.#profile.normalizeModelId
      ? this.#profile.normalizeModelId(input.modelRef)
      : stripDriverPrefix(input.modelRef, this.#id);
    if (!modelId || modelId === input.settings.currentModelId) return;
    const bestEffort = this.#profile.bestEffortModelSwitch === true;
    try {
      if (
        !bestEffort &&
        input.settings.availableModelIds.size > 0 &&
        !input.settings.availableModelIds.has(modelId)
      ) {
        throw new Error("the signed-in account does not offer it");
      }
      const timeoutMs = this.#config.requestTimeoutMs ?? 30_000;
      if (!bestEffort && input.settings.modelConfigId) {
        await withTimeout(
          input.connection.agent.request(
            acp.methods.agent.session.setConfigOption,
            {
              sessionId: input.nativeSessionId,
              configId: input.settings.modelConfigId,
              value: modelId,
            },
          ),
          timeoutMs,
          this.#label,
        );
      } else {
        await withTimeout(
          (
            input.connection.agent as unknown as {
              request(method: string, params: unknown): Promise<unknown>;
            }
          ).request("session/set_model", {
            sessionId: input.nativeSessionId,
            modelId,
          }),
          timeoutMs,
          this.#label,
        );
      }
      input.settings.currentModelId = modelId;
    } catch (error) {
      if (bestEffort) return;
      // A silent fallback would leave the user believing the picked model is running.
      this.#emit(input.sessionId, undefined, {
        type: "warning.raised",
        warning: {
          code: `${this.#id}_model_not_set`,
          message: `${this.#label} could not switch to ${modelId} and keeps using ${input.settings.currentModelId ?? "its default model"}: ${error instanceof Error ? error.message : String(error)}`,
          severity: "warning",
          recoverable: true,
        },
      });
    }
  }

  async #configureSessionMode(
    connection: acp.ClientConnection,
    activeTurn: ActiveAcpTurn,
    settings: AcpSessionSettings,
    collaborationModeRef: string | undefined,
  ) {
    const modes = settings.modes;
    if (!modes || !this.#profile.sessionMode) return;
    const target = this.#profile.sessionMode({
      collaborationModeRef,
      availableModeIds: modes.availableModeIds,
    });
    if (
      !target ||
      target === modes.currentModeId ||
      !modes.availableModeIds.includes(target)
    ) {
      return;
    }
    try {
      await withTimeout(
        connection.agent.request(acp.methods.agent.session.setMode, {
          sessionId: activeTurn.nativeSessionId,
          modeId: target,
        }),
        this.#config.requestTimeoutMs ?? 30_000,
        this.#label,
      );
      modes.currentModeId = target;
    } catch {
      // The mode only tunes approvals; the prompt still runs in the current one.
    }
  }

  async #configureReasoningEffort(
    connection: acp.ClientConnection,
    activeTurn: ActiveAcpTurn,
    settings: AcpSessionSettings,
    effort: string,
  ) {
    if (
      !settings.effortConfigId ||
      effort === settings.currentEffort ||
      !settings.availableEfforts.has(effort)
    ) {
      return;
    }
    try {
      await withTimeout(
        connection.agent.request(acp.methods.agent.session.setConfigOption, {
          sessionId: activeTurn.nativeSessionId,
          configId: settings.effortConfigId,
          value: effort,
        }),
        this.#config.requestTimeoutMs ?? 30_000,
        this.#label,
      );
      settings.currentEffort = effort;
    } catch (error) {
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: "warning.raised",
        warning: {
          code: `${this.#id}_reasoning_effort_not_set`,
          message: `${this.#label} could not switch to ${effort} reasoning effort and keeps using ${settings.currentEffort ?? "its default"}: ${error instanceof Error ? error.message : String(error)}`,
          severity: "warning",
          recoverable: true,
        },
      });
    }
  }

  #settleExtensionRequest(extension: AcpExtensionRequest, params: unknown) {
    const nativeSessionId =
      isRecord(params) && typeof params.sessionId === "string"
        ? params.sessionId
        : undefined;
    const sessionId = nativeSessionId
      ? this.#nativeSessions.get(nativeSessionId)
      : undefined;
    const activeTurn = sessionId ? this.#activeTurns.get(sessionId) : undefined;
    if ("askUser" in extension) {
      return this.#askUser(extension.askUser, params, activeTurn);
    }
    const settled = extension.reply(params);
    if (settled.plan && activeTurn) {
      this.#upsertPlan(activeTurn, [
        { content: settled.plan, priority: "medium", status: "pending" },
      ]);
    }
    return settled.result;
  }

  #askUser(
    askUser: PendingAcpUserInput["askUser"],
    params: unknown,
    activeTurn: ActiveAcpTurn | undefined,
  ): unknown {
    const capacity = this.#config.pendingRequestCapacity ?? 64;
    if (
      !activeTurn ||
      this.#pendingApprovals.size + this.#pendingUserInputs.size >= capacity
    ) {
      return askUser.cancelled;
    }
    this.#requestSequence += 1;
    const requestRef = `${this.#id}:${this.#generation}:${activeTurn.turnId}:${this.#requestSequence}`;
    const toolCallId =
      isRecord(params) && typeof params.toolCallId === "string"
        ? params.toolCallId
        : requestRef;
    return new Promise<unknown>((resolve) => {
      this.#pendingUserInputs.set(requestRef, {
        requestRef,
        sessionId: activeTurn.sessionId,
        turnId: activeTurn.turnId,
        params,
        askUser,
        resolve,
      });
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: "userInput.requested",
        request: {
          requestRef,
          itemId: acpToolItemId(activeTurn, toolCallId),
          requestedAt: new Date().toISOString(),
          questions: askUser.questions(params),
        },
      });
    });
  }

  async #runPrompt(
    activeTurn: ActiveAcpTurn,
    workspaceKey: string,
    parts: AgentInputPart[],
    modelRef?: string,
    reasoningEffort?: string,
    collaborationModeRef?: string,
  ) {
    // The process exit handler may have already completed and cleaned up this turn.
    const finalized = () =>
      this.#activeTurns.get(activeTurn.sessionId) !== activeTurn;
    try {
      await this.#materializeResumedSession(activeTurn.sessionId);
      const refreshedBinding = this.#sessions.get(activeTurn.sessionId);
      if (refreshedBinding) {
        activeTurn.nativeSessionId = refreshedBinding.nativeSessionId;
      }
      const proc = await this.#ensureWorkspaceProcess(workspaceKey);
      const settings = this.#sessionSettings.get(activeTurn.sessionId);
      if (settings && modelRef?.trim()) {
        await this.#configureSessionModel({
          connection: proc.connection,
          sessionId: activeTurn.sessionId,
          nativeSessionId: activeTurn.nativeSessionId,
          settings,
          modelRef,
        });
      }
      if (settings) {
        await this.#configureSessionMode(
          proc.connection,
          activeTurn,
          settings,
          collaborationModeRef,
        );
      }
      const prompt = normalizePrompt(
        parts,
        proc.agentCapabilities?.promptCapabilities?.image === true,
        this.#label,
      );
      if (settings && reasoningEffort) {
        await this.#configureReasoningEffort(
          proc.connection,
          activeTurn,
          settings,
          reasoningEffort,
        );
      }
      let call = this.#config.openVaultTurn?.({
        sessionId: activeTurn.sessionId,
        turnId: activeTurn.turnId,
        driverId: this.#id,
      });
      const send = (content: typeof prompt) => {
        activeTurn.vault = vaultReply(call);
        if (activeTurn.vault) content.push({ type: "text", text: activeTurn.vault.instructions });
        return proc.connection.agent.request(
          acp.methods.agent.session.prompt,
          { sessionId: activeTurn.nativeSessionId, prompt: content },
        );
      };
      let response = await send(prompt);
      while (!finalized() && !activeTurn.interrupted && response.stopReason !== "cancelled") {
        const result = response.stopReason === "end_turn" ? await activeTurn.vault?.finish() : undefined;
        if (result?.stop) call = undefined;
        const followUp = result?.text ?? activeTurn.followUps.shift();
        if (!followUp || finalized() || activeTurn.interrupted) break;
        this.#finishContentItems(activeTurn, "completed");
        activeTurn.messageStep += 1;
        response = await send([{ type: "text", text: followUp }]);
      }
      if (finalized()) return;
      const completedAt = new Date().toISOString();
      const status =
        response.stopReason === "cancelled" || activeTurn.interrupted
          ? "interrupted"
          : response.stopReason === "refusal"
            ? "failed"
            : "completed";
      this.#finishContentItems(activeTurn, status);
      const usage = response.usage ?? this.#profile.usage?.(response);
      if (usage) this.#emitUsage(activeTurn, usage);
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: "turn.completed",
        turn: {
          turnId: activeTurn.turnId,
          status,
          itemsView: "full",
          items: [],
          startedAt: activeTurn.startedAt,
          completedAt,
          durationMs: Math.max(
            0,
            Date.parse(completedAt) - Date.parse(activeTurn.startedAt),
          ),
          ...(status === "failed"
            ? {
                error: {
                  code: `${this.#id}_refusal`,
                  message: `${this.#label} refused the prompt.`,
                  category: "provider" as const,
                  retryable: false,
                },
              }
            : {}),
        },
      });
    } catch (error) {
      if (finalized()) return;
      const completedAt = new Date().toISOString();
      const status = activeTurn.interrupted ? "interrupted" : "failed";
      this.#finishContentItems(activeTurn, status);
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: "turn.completed",
        turn: {
          turnId: activeTurn.turnId,
          status,
          itemsView: "full",
          items: [],
          startedAt: activeTurn.startedAt,
          completedAt,
          durationMs: Math.max(
            0,
            Date.parse(completedAt) - Date.parse(activeTurn.startedAt),
          ),
          ...(status === "failed"
            ? {
                error: {
                  code: `${this.#id}_turn_failed`,
                  message:
                    error instanceof Error ? error.message : String(error),
                  category: "provider" as const,
                  retryable: true,
                },
              }
            : {}),
        },
      });
    } finally {
      if (!finalized()) this.#cleanupTurn(activeTurn);
    }
  }

  #acceptSessionUpdate(params: acp.SessionNotification) {
    if (this.#replayingNativeSessions.has(params.sessionId)) return;
    const sessionId = this.#nativeSessions.get(params.sessionId);
    if (!sessionId) return;
    const activeTurn = this.#activeTurns.get(sessionId);
    if (!activeTurn) return;
    const update = params.update;

    if (update.sessionUpdate === "agent_message_chunk") {
      if (activeTurn.vault && update.content.type === "text") {
        const text = activeTurn.vault.write(update.content.text);
        if (text) this.#appendContentChunk(activeTurn, "message", { ...update, content: { type: "text", text } });
        return;
      }
      this.#appendContentChunk(activeTurn, "message", update);
      return;
    }
    if (update.sessionUpdate === "agent_thought_chunk") {
      this.#appendContentChunk(activeTurn, "reasoning", update);
      return;
    }
    if (
      update.sessionUpdate === "tool_call" ||
      update.sessionUpdate === "tool_call_update"
    ) {
      this.#flushVaultText(activeTurn);
      this.#upsertToolCall(activeTurn, update);
      return;
    }
    if (update.sessionUpdate === "plan") {
      this.#upsertPlan(activeTurn, update.entries);
      return;
    }
    if (update.sessionUpdate === "usage_update") {
      if (typeof update.size === "number" && update.size > 0) {
        this.#contextWindows.set(activeTurn.sessionId, update.size);
      }
      if (typeof update.used === "number" && update.used > 0) {
        this.#reportContextUsage(params.sessionId, update.used);
      }
    }
  }

  #reportContextUsage(nativeSessionId: string, usedTokens: number) {
    const sessionId = this.#nativeSessions.get(nativeSessionId);
    if (!sessionId) return;
    this.#contextUsed.set(sessionId, usedTokens);
    const activeTurn = this.#activeTurns.get(sessionId);
    if (!activeTurn) return;
    const contextWindow = this.#contextWindow(sessionId);
    this.#emit(sessionId, activeTurn.turnId, {
      type: "usage.updated",
      usage: {
        total: this.#usageTotals.get(sessionId) ?? zeroTokenUsage(),
        last: contextOccupancy(usedTokens),
        ...(contextWindow ? { modelContextWindow: contextWindow } : {}),
      },
    });
  }

  #contextWindow(sessionId: string) {
    const settings = this.#sessionSettings.get(sessionId);
    return (
      this.#contextWindows.get(sessionId) ??
      (settings?.currentModelId
        ? settings.modelContextWindows.get(settings.currentModelId)
        : undefined)
    );
  }

  #appendContentChunk(
    activeTurn: ActiveAcpTurn,
    kind: "message" | "reasoning",
    update: acp.ContentChunk,
  ) {
    if (update.content.type !== "text") return;
    if (kind === "message" && activeTurn.currentMessageItems.reasoning) {
      this.#finishItem(activeTurn, activeTurn.currentMessageItems.reasoning);
      delete activeTurn.currentMessageItems.reasoning;
    }
    const nativeMessageId =
      update.messageId?.trim() || `${kind}-${activeTurn.messageStep}`;
    const itemId = acpItemId(activeTurn, kind, nativeMessageId);
    activeTurn.itemIds.add(itemId);
    const previous = activeTurn.currentMessageItems[kind];
    if (previous && previous !== itemId) this.#finishItem(activeTurn, previous);
    activeTurn.currentMessageItems[kind] = itemId;

    const existing = this.#items.get(itemId);
    if (!existing) {
      const createdAt = new Date().toISOString();
      const item: AgentItem =
        kind === "message"
          ? {
              itemId,
              turnId: activeTurn.turnId,
              type: "agentMessage",
              status: "inProgress",
              visibility: "user",
              text: "",
              phase: "final",
              createdAt,
            }
          : {
              itemId,
              turnId: activeTurn.turnId,
              type: "reasoning",
              status: "inProgress",
              visibility: "developer",
              summary: [],
              content: [""],
              createdAt,
            };
      this.#items.set(itemId, item);
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: "item.started",
        item,
      });
    }

    const current = this.#items.get(itemId);
    const deltaText = update.content.text;
    if (!current || !deltaText) return;
    if (current.type === "agentMessage") {
      this.#items.set(itemId, {
        ...current,
        text: `${current.text}${deltaText}`,
      });
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: "item.delta",
        itemId,
        delta: { type: "messageText", text: deltaText },
      });
      return;
    }
    if (current.type === "reasoning") {
      this.#items.set(itemId, {
        ...current,
        content: [`${current.content[0] ?? ""}${deltaText}`],
      });
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: "item.delta",
        itemId,
        delta: { type: "reasoningText", text: deltaText, contentIndex: 0 },
      });
    }
  }

  #upsertToolCall(
    activeTurn: ActiveAcpTurn,
    update: acp.ToolCall | acp.ToolCallUpdate,
  ) {
    const itemId = acpToolItemId(activeTurn, update.toolCallId);
    const existing = this.#items.get(itemId);
    if (!existing) {
      if (activeTurn.currentMessageItems.reasoning) {
        this.#finishItem(activeTurn, activeTurn.currentMessageItems.reasoning);
        delete activeTurn.currentMessageItems.reasoning;
      }
      if (activeTurn.currentMessageItems.message) {
        const msgId = activeTurn.currentMessageItems.message;
        const msgItem = this.#items.get(msgId);
        if (msgItem?.type === "agentMessage") {
          this.#items.set(msgId, { ...msgItem, phase: "commentary" });
        }
        this.#finishItem(activeTurn, msgId);
        delete activeTurn.currentMessageItems.message;
        activeTurn.messageStep += 1;
      }
    }
    activeTurn.itemIds.add(itemId);
    const status = canonicalItemStatus(update.status);
    const title = "title" in update ? update.title?.trim() : undefined;
    const toolMeta = this.#profile.toolMeta?.(update);
    const acpKind =
      "kind" in update && typeof update.kind === "string"
        ? update.kind
        : toolMeta?.kind;
    const nativeName = toolMeta?.name ?? update.name;
    const semanticName = this.#classifyTool(nativeName, title, acpKind);
    const resolvedToolName =
      semanticName ||
      (existing?.type === "toolCall" ? existing.tool.name : undefined) ||
      nativeName?.trim() ||
      title ||
      "tool";
    const terminal = status === "completed" || status === "failed";

    const extractedArgs =
      update.rawInput !== undefined
        ? mergeLocationIntoArgs(toJsonValue(update.rawInput), update)
        : existing?.type === "toolCall" && existing.arguments !== undefined
          ? existing.arguments
          : !existing
            ? extractStartArgumentsFromContent(update, title)
            : undefined;

    const previousOutput =
      existing?.type === "toolCall" ? existing.output : undefined;
    const computedOutput =
      existing || terminal
        ? toolOutput(update, previousOutput)
        : startDiffOutput(update);

    const startedMs = existing?.createdAt
      ? Date.parse(existing.createdAt)
      : NaN;
    const completedAt = terminal ? new Date().toISOString() : undefined;
    const durationMs =
      completedAt && Number.isFinite(startedMs)
        ? Math.max(0, Date.parse(completedAt) - startedMs)
        : undefined;

    const item: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: "toolCall",
      status: status ?? existing?.status ?? "inProgress",
      visibility: "developer",
      toolCallKind: resolvedToolName.startsWith("mcp__") ? "mcp" : "dynamic",
      tool: {
        name: resolvedToolName,
        displayName:
          title ||
          (existing?.type === "toolCall"
            ? existing.tool.displayName
            : undefined),
      },
      ...(extractedArgs !== undefined ? { arguments: extractedArgs } : {}),
      ...(computedOutput
        ? { output: computedOutput }
        : previousOutput
          ? { output: previousOutput }
          : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      ...(completedAt ? { completedAt } : {}),
    };

    this.#items.set(itemId, item);
    if (!existing && terminal) {
      // Omit completedAt instead of setting it to undefined: an own undefined key
      // survives structuredClone in the App Server journal and fails the
      // Agent Protocol schema (completedAt must be a string when present).
      const { completedAt: _completedAt, ...startedItem } = item;
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: "item.started",
        item: { ...startedItem, status: "inProgress" },
      });
      this.#emit(activeTurn.sessionId, activeTurn.turnId, {
        type: "item.completed",
        item,
      });
      return;
    }
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: existing
        ? terminal
          ? "item.completed"
          : "item.updated"
        : "item.started",
      item,
    });
  }

  #upsertPlan(activeTurn: ActiveAcpTurn, entries: acp.PlanEntry[]) {
    const itemId = acpItemId(activeTurn, "plan", activeTurn.turnId);
    activeTurn.itemIds.add(itemId);
    const existing = this.#items.get(itemId);
    const revision =
      existing?.type === "plan" ? Math.max(1, existing.revision + 1) : 1;
    const item: AgentItem = {
      itemId,
      turnId: activeTurn.turnId,
      type: "plan",
      status: entries.every((entry) => entry.status === "completed")
        ? "completed"
        : "inProgress",
      visibility: "user",
      text: entries.map((entry) => entry.content).join("\n"),
      revision,
      steps: entries.map((entry, index) => ({
        stepId: `${itemId}:${index}`,
        text: entry.content,
        status: entry.status === "in_progress" ? "inProgress" : entry.status,
      })),
      createdAt: existing?.createdAt ?? new Date().toISOString(),
      ...(entries.every((entry) => entry.status === "completed")
        ? { completedAt: new Date().toISOString() }
        : {}),
    };
    this.#items.set(itemId, item);
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: existing
        ? item.status === "completed"
          ? "item.completed"
          : "item.updated"
        : "item.started",
      item,
    });
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: "turn.planUpdated",
      plan: item,
    });
  }

  #emitUsage(activeTurn: ActiveAcpTurn, usage: acp.Usage) {
    const turnUsage: AgentTokenUsage = {
      totalTokens: usage.totalTokens,
      inputTokens: usage.inputTokens,
      cachedInputTokens: usage.cachedReadTokens ?? 0,
      cacheWriteInputTokens: usage.cachedWriteTokens ?? 0,
      outputTokens: usage.outputTokens,
      reasoningOutputTokens: usage.thoughtTokens ?? 0,
    };
    const previous =
      this.#usageTotals.get(activeTurn.sessionId) ?? zeroTokenUsage();
    const total: AgentTokenUsage = {
      totalTokens: previous.totalTokens + turnUsage.totalTokens,
      inputTokens: previous.inputTokens + turnUsage.inputTokens,
      cachedInputTokens:
        previous.cachedInputTokens + turnUsage.cachedInputTokens,
      cacheWriteInputTokens:
        previous.cacheWriteInputTokens + turnUsage.cacheWriteInputTokens,
      outputTokens: previous.outputTokens + turnUsage.outputTokens,
      reasoningOutputTokens:
        previous.reasoningOutputTokens + turnUsage.reasoningOutputTokens,
    };
    this.#usageTotals.set(activeTurn.sessionId, total);
    const contextWindow = this.#contextWindow(activeTurn.sessionId);
    // The UI reads `last` as context occupancy; a turn's usage sums every model call in it.
    const contextUsed = this.#contextUsed.get(activeTurn.sessionId);
    const last = contextUsed ? contextOccupancy(contextUsed) : turnUsage;
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: "usage.updated",
      usage: {
        total,
        last,
        ...(contextWindow ? { modelContextWindow: contextWindow } : {}),
      },
    });
  }

  async #requestPermission(
    input: acp.RequestPermissionRequest,
  ): Promise<acp.RequestPermissionResponse> {
    const sessionId = this.#nativeSessions.get(input.sessionId);
    const activeTurn = sessionId ? this.#activeTurns.get(sessionId) : undefined;
    if (!sessionId || !activeTurn) {
      return { outcome: { outcome: "cancelled" } };
    }
    const capacity = this.#config.pendingRequestCapacity ?? 64;
    if (this.#pendingApprovals.size >= capacity) {
      return { outcome: { outcome: "cancelled" } };
    }
    this.#requestSequence += 1;
    const requestRef = `${this.#id}:${this.#generation}:${activeTurn.turnId}:${this.#requestSequence}`;
    return new Promise<acp.RequestPermissionResponse>((resolve) => {
      this.#pendingApprovals.set(requestRef, {
        requestRef,
        sessionId,
        nativeSessionId: input.sessionId,
        turnId: activeTurn.turnId,
        options: input.options,
        resolve,
      });
      const title = input.toolCall.title ?? undefined;
      const toolMeta = this.#profile.toolMeta?.(input.toolCall);
      const kind =
        "kind" in input.toolCall && typeof input.toolCall.kind === "string"
          ? input.toolCall.kind
          : toolMeta?.kind;
      const rawIn = isRecord(input.toolCall.rawInput)
        ? input.toolCall.rawInput
        : null;
      const proposalToolName =
        rawIn && typeof rawIn.tool === "string" ? rawIn.tool : undefined;
      const unwrappedArgs =
        rawIn && isRecord(rawIn.arguments)
          ? toJsonValue(rawIn.arguments)
          : input.toolCall.rawInput !== undefined
            ? toJsonValue(input.toolCall.rawInput)
            : extractStartArgumentsFromContent(input.toolCall, title);
      const diffData = startDiffOutput(input.toolCall);
      if (diffData) {
        // Attach proposed diff to the newest in-flight edit item in this turn so completion renders full diff lines.
        for (const itemId of [...activeTurn.itemIds].reverse()) {
          const item = this.#items.get(itemId);
          if (
            item?.type === "toolCall" &&
            (item.status === "inProgress" || item.status === "pending") &&
            ["write_file", "patch", "edit", "skill_manage"].includes(
              item.tool.name,
            )
          ) {
            const enriched: AgentItem = {
              ...item,
              ...(unwrappedArgs !== undefined
                ? { arguments: unwrappedArgs }
                : {}),
              output: diffData,
            };
            this.#items.set(itemId, enriched);
            this.#emit(sessionId, activeTurn.turnId, {
              type: "item.updated",
              item: enriched,
            });
            break;
          }
        }
      }
      const approvalToolName =
        this.#classifyTool(
          proposalToolName ?? toolMeta?.name ?? input.toolCall.name,
          title,
          kind,
        ) ||
        proposalToolName ||
        input.toolCall.name ||
        title ||
        "tool";
      this.#emit(sessionId, activeTurn.turnId, {
        type: "approval.requested",
        request: {
          requestRef,
          itemId: acpToolItemId(activeTurn, input.toolCall.toolCallId),
          requestedAt: new Date().toISOString(),
          reason: title,
          action: {
            type: "toolCall",
            tool: {
              name: approvalToolName,
              displayName: title,
            },
            ...(unwrappedArgs !== undefined
              ? { arguments: unwrappedArgs }
              : {}),
          },
          choices: input.options.map(permissionChoice),
        },
      });
    });
  }

  #classifyTool(
    rawName: string | null | undefined,
    title: string | undefined,
    acpKind: string | undefined,
  ) {
    return (
      this.#profile.classifyTool?.(rawName?.trim() ?? "", title) ??
      classifyToolName(rawName, title, acpKind)
    );
  }

  async #closeSession(sessionId: string) {
    const binding = this.#sessions.get(sessionId);
    if (!binding) return;
    const activeTurn = this.#activeTurns.get(sessionId);
    if (activeTurn) {
      activeTurn.interrupted = true;
      this.#cancelApprovalsForSession(sessionId);
      const proc = this.#activeProcesses.get(binding.workspaceKey);
      if (proc) {
        await proc.connection.agent
          .notify(acp.methods.agent.session.cancel, {
            sessionId: binding.nativeSessionId,
          })
          .catch(() => undefined);
      }
      await this.#turnRuns.get(sessionId)?.catch(() => undefined);
    }
    this.#sessions.delete(sessionId);
    this.#sessionSettings.delete(sessionId);
    this.#nativeSessions.delete(binding.nativeSessionId);
    this.#usageTotals.delete(sessionId);
    this.#contextUsed.delete(sessionId);
    this.#contextWindows.delete(sessionId);
    this.#emit(sessionId, undefined, {
      type: "thread.closed",
      reason: "session.close",
    });
  }

  #cancelApprovalsForSession(sessionId: string) {
    for (const [requestRef, pending] of this.#pendingApprovals) {
      if (pending.sessionId !== sessionId) continue;
      this.#pendingApprovals.delete(requestRef);
      pending.resolve({ outcome: { outcome: "cancelled" } });
      this.#emit(pending.sessionId, pending.turnId, {
        type: "approval.resolved",
        requestRef,
        nativeResolution: "cancelled",
      });
    }
    for (const [requestRef, pending] of this.#pendingUserInputs) {
      if (pending.sessionId !== sessionId) continue;
      this.#pendingUserInputs.delete(requestRef);
      pending.resolve(pending.askUser.cancelled);
      this.#emit(pending.sessionId, pending.turnId, {
        type: "userInput.resolved",
        requestRef,
      });
    }
  }

  #flushVaultText(activeTurn: ActiveAcpTurn) {
    const text = activeTurn.vault?.flush();
    if (text) this.#appendContentChunk(activeTurn, "message", { content: { type: "text", text } });
  }

  #finishContentItems(
    activeTurn: ActiveAcpTurn,
    turnStatus: "completed" | "failed" | "interrupted",
  ) {
    this.#flushVaultText(activeTurn);
    const itemStatus = turnStatus === "completed" ? "completed" : "interrupted";
    for (const itemId of Object.values(activeTurn.currentMessageItems)) {
      if (itemId) this.#finishItem(activeTurn, itemId, itemStatus);
    }
    activeTurn.currentMessageItems = {};
    for (const itemId of activeTurn.itemIds) {
      const item = this.#items.get(itemId);
      if (item && (item.status === "inProgress" || item.status === "pending")) {
        this.#finishItem(activeTurn, itemId, itemStatus);
      }
    }
  }

  #finishItem(
    activeTurn: ActiveAcpTurn,
    itemId: string,
    status: "completed" | "interrupted" = "completed",
  ) {
    const item = this.#items.get(itemId);
    if (!item || item.status === "completed" || item.status === "failed")
      return;
    const completedItem: AgentItem = {
      ...item,
      status,
      completedAt: new Date().toISOString(),
    };
    this.#items.set(itemId, completedItem);
    this.#emit(activeTurn.sessionId, activeTurn.turnId, {
      type: "item.completed",
      item: completedItem,
    });
  }

  #cleanupTurn(activeTurn: ActiveAcpTurn) {
    this.#activeTurns.delete(activeTurn.sessionId);
    this.#turnRuns.delete(activeTurn.sessionId);
    for (const itemId of activeTurn.itemIds) this.#items.delete(itemId);
  }

  #requiredSession(sessionId: string) {
    const binding = this.#sessions.get(sessionId);
    if (!binding) {
      throw new Error(`${this.#label} session ${sessionId} is not active.`);
    }
    return binding;
  }

  #emit(
    sessionId: string,
    turnId: string | undefined,
    payload: CanonicalRuntimeAgentEventPayload,
  ) {
    this.#eventSequence += 1;
    const cursor = String(this.#eventSequence);
    this.#eventQueue.push({
      eventId: `${this.#id}:${this.#generation}:${cursor}`,
      sessionId,
      ...(turnId ? { turnId } : {}),
      cursor,
      driverGeneration: this.#generation,
      nativeSchemaVersion: this.#profile.descriptor.nativeSchemaVersion,
      payload,
    });
    this.#wakeConsumers();
  }

  #wakeConsumers() {
    for (const resolve of this.#eventWaiters) resolve();
    this.#eventWaiters.clear();
  }
}

function classifyToolName(
  rawName: string | null | undefined,
  title: string | undefined,
  acpKind: string | undefined,
): string | undefined {
  const name = rawName?.trim() ?? "";
  if (name.startsWith("mcp__")) return name;
  if (acpKind === "read") return "read";
  if (acpKind === "search") return "grep";
  if (acpKind === "edit" || acpKind === "delete" || acpKind === "move") {
    return "edit";
  }
  if (acpKind === "execute") return "bash";
  if (acpKind === "fetch") return "webfetch";
  return name || title || undefined;
}

function firstUpdateLocation(
  update: acp.ToolCall | acp.ToolCallUpdate,
): { path: string; line?: number | null } | null {
  if (!("locations" in update) || !Array.isArray(update.locations)) return null;
  for (const loc of update.locations) {
    if (loc && typeof loc.path === "string" && loc.path.trim()) {
      return { path: loc.path.trim(), line: loc.line };
    }
  }
  return null;
}

function mergeLocationIntoArgs(
  args: JsonValue,
  update: acp.ToolCall | acp.ToolCallUpdate,
): JsonValue {
  const loc = firstUpdateLocation(update);
  if (!loc) return args;
  if (isRecord(args)) {
    if (typeof args.path === "string" || typeof args.file_path === "string") {
      return args;
    }
    return { ...args, path: loc.path };
  }
  return args;
}

function extractStartArgumentsFromContent(
  update: acp.ToolCall | acp.ToolCallUpdate,
  title: string | undefined,
): JsonValue | undefined {
  const loc = firstUpdateLocation(update);
  for (const entry of update.content ?? []) {
    if (entry.type === "diff" && entry.path) {
      return {
        path: entry.path,
        ...(entry.oldText !== undefined && entry.oldText !== null
          ? { old_string: entry.oldText }
          : {}),
        new_string: entry.newText,
      };
    }
    if (entry.type === "content" && entry.content.type === "text") {
      const trimmed = entry.content.text.trim();
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        try {
          return mergeLocationIntoArgs(
            toJsonValue(JSON.parse(trimmed)),
            update,
          );
        } catch {
          // fall through
        }
      }
      const pyMatch =
        /^Running Python helper script:\s*```python\n([\s\S]*?)\n```/.exec(
          trimmed,
        );
      if (pyMatch?.[1]) {
        return { code: pyMatch[1] };
      }
      if (trimmed.startsWith("Updating todo list\n")) {
        const todos = trimmed
          .split("\n")
          .slice(1)
          .map((line) => line.trim())
          .filter((line) => line.startsWith("- "))
          .map((line) => {
            const match = /^-\s*(pending|in_progress|completed):\s*(.+)$/.exec(
              line,
            );
            return match
              ? { status: match[1], content: match[2]!.trim() }
              : null;
          })
          .filter(
            (entry): entry is { status: string; content: string } =>
              entry !== null,
          );
        if (todos.length > 0) return { todos };
      }
    }
  }
  if (title?.startsWith("terminal: ")) {
    return { command: title.slice("terminal: ".length) };
  }
  if (title?.startsWith("python: ")) {
    return { code: title.slice("python: ".length) };
  }
  if (title?.startsWith("read: ")) {
    return { path: title.slice("read: ".length) };
  }
  if (title?.startsWith("write: ")) {
    return { path: title.slice("write: ".length) };
  }
  const patchMatch = /^patch \([^)]+\):\s*(.+)$/.exec(title ?? "");
  if (patchMatch?.[1]) {
    return { path: patchMatch[1] };
  }
  if (title?.startsWith("search: ")) {
    return { pattern: title.slice("search: ".length) };
  }
  if (title?.startsWith("web search: ")) {
    return { query: title.slice("web search: ".length) };
  }
  if (title?.startsWith("extract: ")) {
    return { url: title.slice("extract: ".length) };
  }
  if (title?.startsWith("navigate: ")) {
    return { url: title.slice("navigate: ".length) };
  }
  if (title?.startsWith("delegate: ")) {
    return { description: title.slice("delegate: ".length) };
  }
  if (loc) return { path: loc.path };
  return undefined;
}

function extractSessionSettings(response: unknown): AcpSessionSettings {
  const record = isRecord(response) ? response : {};
  const availableModelIds = new Set<string>();
  const models = isRecord(record.models) ? record.models : null;
  const listedModels: unknown[] = Array.isArray(models?.availableModels)
    ? models.availableModels
    : [];
  // Read even when a model config option exists: Grok exposes both.
  const modelContextWindows = new Map<string, number>();
  for (const item of listedModels) {
    const contextTokens =
      isRecord(item) && isRecord(item._meta)
        ? item._meta.totalContextTokens
        : undefined;
    if (
      isRecord(item) &&
      typeof item.modelId === "string" &&
      typeof contextTokens === "number" &&
      contextTokens > 0
    ) {
      modelContextWindows.set(item.modelId, contextTokens);
    }
  }
  const configOption = (category: string) =>
    Array.isArray(record.configOptions)
      ? record.configOptions.find(
          (option) => isRecord(option) && option.category === category,
        )
      : undefined;
  const effortOption = configOption("thought_level");
  const effort =
    isRecord(effortOption) && typeof effortOption.id === "string"
      ? {
          effortConfigId: effortOption.id,
          currentEffort:
            typeof effortOption.currentValue === "string"
              ? effortOption.currentValue
              : null,
          availableEfforts: new Set(
            (Array.isArray(effortOption.options) ? effortOption.options : [])
              .map((choice) => (isRecord(choice) ? choice.value : undefined))
              .filter((value): value is string => typeof value === "string"),
          ),
        }
      : {
          effortConfigId: null,
          currentEffort: null,
          availableEfforts: new Set<string>(),
        };
  const modeState = isRecord(record.modes) ? record.modes : null;
  const modes =
    modeState && typeof modeState.currentModeId === "string"
      ? {
          currentModeId: modeState.currentModeId,
          availableModeIds: (Array.isArray(modeState.availableModes)
            ? modeState.availableModes
            : []
          )
            .map((mode) => (isRecord(mode) ? mode.id : undefined))
            .filter((id): id is string => typeof id === "string"),
        }
      : null;
  const modelOption = configOption("model");
  if (isRecord(modelOption) && typeof modelOption.id === "string") {
    for (const choice of Array.isArray(modelOption.options)
      ? modelOption.options
      : []) {
      if (isRecord(choice) && typeof choice.value === "string") {
        availableModelIds.add(choice.value);
      }
    }
    return {
      modelConfigId: modelOption.id,
      currentModelId:
        typeof modelOption.currentValue === "string"
          ? modelOption.currentValue
          : null,
      availableModelIds,
      modelContextWindows,
      modes,
      ...effort,
    };
  }
  for (const item of listedModels) {
    if (isRecord(item) && typeof item.modelId === "string") {
      availableModelIds.add(item.modelId);
    }
  }
  return {
    modelConfigId: null,
    currentModelId:
      typeof models?.currentModelId === "string" ? models.currentModelId : null,
    availableModelIds,
    modelContextWindows,
    modes,
    ...effort,
  };
}

// Catalog ids are `${harness}/${provider}/${model}`; the native model id may itself contain `/`.
function stripDriverPrefix(
  modelRef: string | undefined,
  driverId: string,
): string | null {
  const cleaned = modelRef?.trim();
  if (!cleaned) return null;
  const prefix = `${driverId}/`;
  if (!cleaned.startsWith(prefix)) return cleaned;
  const providerEnd = cleaned.indexOf("/", prefix.length);
  return providerEnd < 0 ? cleaned : cleaned.slice(providerEnd + 1);
}

function compareVersions(left: string, right: string): number {
  const a = left.split(".").map(Number);
  const b = right.split(".").map(Number);
  for (let index = 0; index < 3; index += 1) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function normalizePrompt(
  parts: AgentInputPart[],
  acceptsImages: boolean,
  label: string,
): acp.ContentBlock[] {
  return parts.map((part) => {
    const text = agentInputPartPromptText(part);
    if (text !== undefined) return { type: "text", text };
    if (part.type === "image") {
      if (!acceptsImages) {
        throw new Error(`${label} does not accept image input.`);
      }
      const match = /^data:([^;,]+);base64,(.+)$/s.exec(
        part.content.artifactRef,
      );
      if (!match) {
        throw new Error(
          `${label} image input requires an inline base64 data URL.`,
        );
      }
      return { type: "image", mimeType: match[1]!, data: match[2]! };
    }
    throw new Error(`ACP driver does not support ${part.type} input.`);
  });
}

function readUserInputAnswers(response: unknown): Record<string, string[]> {
  const answers =
    isRecord(response) && isRecord(response.answers) ? response.answers : {};
  return Object.fromEntries(
    Object.entries(answers).map(([questionId, values]) => [
      questionId,
      Array.isArray(values)
        ? values.filter((value): value is string => typeof value === "string")
        : [],
    ]),
  );
}

function permissionChoice(option: acp.PermissionOption) {
  const allow = option.kind.startsWith("allow");
  const persistent = option.kind.endsWith("always");
  return {
    choiceId: option.optionId,
    label: option.name,
    decision: allow ? ("allow" as const) : ("deny" as const),
    scope: persistent ? ("session" as const) : ("once" as const),
    interruptsTurn: !allow,
  };
}

function denyMessage(response: unknown) {
  return isRecord(response) && typeof response.message === "string"
    ? response.message.trim()
    : "";
}

function selectPermissionOption(
  options: acp.PermissionOption[],
  response: unknown,
) {
  if (isRecord(response) && typeof response.choiceId === "string") {
    return options.find((option) => option.optionId === response.choiceId);
  }
  const decision = isRecord(response) ? response.decision : undefined;
  const approved =
    isRecord(response) &&
    (decision === "accept" ||
      decision === "allow" ||
      response.approved === true);
  const persistent = isRecord(response) && response.scope === "session";
  const kind = approved
    ? persistent
      ? "allow_always"
      : "allow_once"
    : persistent
      ? "reject_always"
      : "reject_once";
  return (
    options.find((option) => option.kind === kind) ??
    options.find((option) =>
      approved
        ? option.kind.startsWith("allow")
        : option.kind.startsWith("reject"),
    )
  );
}

function canonicalItemStatus(status: acp.ToolCallStatus | null | undefined) {
  if (status === "in_progress") return "inProgress" as const;
  if (status === "pending") return "pending" as const;
  if (status === "completed") return "completed" as const;
  if (status === "failed") return "failed" as const;
  return undefined;
}

function startDiffOutput(
  update: acp.ToolCall | acp.ToolCallUpdate,
): Extract<AgentItem, { type: "toolCall" }>["output"] | undefined {
  const diffs = (update.content ?? []).flatMap((entry) =>
    entry.type === "diff"
      ? [
          {
            type: "data" as const,
            value: {
              type: "diff",
              path: entry.path,
              oldText: entry.oldText ?? null,
              newText: entry.newText,
            },
          },
        ]
      : [],
  );
  if (diffs.length === 0) return undefined;
  return { success: true, content: diffs };
}

function toolOutput(
  update: acp.ToolCall | acp.ToolCallUpdate,
  previousOutput?: Extract<AgentItem, { type: "toolCall" }>["output"],
): Extract<AgentItem, { type: "toolCall" }>["output"] | undefined {
  if (update.rawOutput === undefined && !update.content?.length) {
    return undefined;
  }
  const content: NonNullable<
    Extract<AgentItem, { type: "toolCall" }>["output"]
  >["content"] = [];
  let hasText = false;
  let hasDiff = false;
  for (const entry of update.content ?? []) {
    if (entry.type === "content" && entry.content.type === "text") {
      content.push({ type: "text", text: entry.content.text });
      hasText = true;
      continue;
    }
    if (entry.type === "diff") {
      content.push({
        type: "data",
        value: {
          type: "diff",
          path: entry.path,
          oldText: entry.oldText ?? null,
          newText: entry.newText,
        },
      });
      hasDiff = true;
      continue;
    }
    if (entry.type === "terminal") {
      content.push({
        type: "data",
        value: { type: "terminal", terminalId: entry.terminalId },
      });
    }
  }
  // Preserve start-event edit_diff blocks when completion only sends summary text.
  if (!hasDiff && previousOutput) {
    const priorDiffs = previousOutput.content.filter(
      (entry) =>
        entry.type === "data" &&
        isRecord(entry.value) &&
        entry.value.type === "diff",
    );
    if (priorDiffs.length > 0) {
      content.unshift(...priorDiffs);
    }
  }
  if (update.rawOutput !== undefined) {
    const exitCode = extractRawExitCode(update.rawOutput);
    if (exitCode !== undefined) {
      content.push({
        type: "data",
        value: { type: "commandMeta", exitCode },
      });
    }
    if (!hasText) {
      const streamText = extractRawStreamText(update.rawOutput);
      if (streamText !== null) {
        content.push({ type: "text", text: streamText });
      } else {
        content.push({ type: "data", value: toJsonValue(update.rawOutput) });
      }
    }
  }
  return {
    success: update.status !== "failed",
    content,
    ...(update.status === "failed"
      ? {
          error: {
            code: "acp_tool_failed",
            message: "Tool call failed.",
            category: "execution" as const,
            retryable: true,
          },
        }
      : {}),
  };
}

function extractRawExitCode(rawOutput: unknown): number | undefined {
  if (!isRecord(rawOutput)) return undefined;
  for (const key of ["exitCode", "exit_code", "returncode"]) {
    const val = rawOutput[key];
    if (typeof val === "number" && Number.isSafeInteger(val)) return val;
  }
  if (
    isRecord(rawOutput.metadata) &&
    typeof rawOutput.metadata.exit === "number"
  ) {
    return rawOutput.metadata.exit;
  }
  return undefined;
}

function extractRawStreamText(rawOutput: unknown): string | null {
  if (typeof rawOutput === "string") return rawOutput;
  if (!isRecord(rawOutput)) return null;
  if (
    typeof rawOutput.stdout === "string" ||
    typeof rawOutput.stderr === "string"
  ) {
    return [rawOutput.stdout, rawOutput.stderr]
      .filter((s): s is string => typeof s === "string" && s.length > 0)
      .join("\n");
  }
  if (typeof rawOutput.output === "string") return rawOutput.output;
  if (
    isRecord(rawOutput.metadata) &&
    typeof rawOutput.metadata.output === "string"
  ) {
    return rawOutput.metadata.output;
  }
  return null;
}

function acpItemId(activeTurn: ActiveAcpTurn, kind: string, suffix: string) {
  return `acp:${activeTurn.sessionId}:${activeTurn.turnId}:${kind}:${suffix}`;
}

function acpToolItemId(activeTurn: ActiveAcpTurn, toolCallId: string) {
  return acpItemId(activeTurn, "tool", toolCallId);
}

function contextOccupancy(usedTokens: number): AgentTokenUsage {
  return {
    ...zeroTokenUsage(),
    totalTokens: usedTokens,
    inputTokens: usedTokens,
  };
}

function zeroTokenUsage(): AgentTokenUsage {
  return {
    totalTokens: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    cacheWriteInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
  };
}

function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map(toJsonValue);
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, entry]) => entry !== undefined)
        .map(([key, entry]) => [key, toJsonValue(entry)]),
    );
  }
  return String(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new Error(
                `${label} did not respond within ${timeoutMs / 1000}s.`,
              ),
            ),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function verifyExecutable(binaryPath: string, expectedSha256?: string) {
  const stats = await stat(binaryPath);
  if (!stats.isFile()) {
    throw new Error(`Executable is not a file: ${binaryPath}`);
  }
  if (process.platform !== "win32") await access(binaryPath, fsConstants.X_OK);
  if (expectedSha256) {
    const digest = createHash("sha256")
      .update(await readFile(binaryPath))
      .digest("hex");
    if (digest !== expectedSha256) {
      throw new Error(`Binary sha256 mismatch for ${binaryPath}.`);
    }
  }
}
