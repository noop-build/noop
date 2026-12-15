import {
  createAcpDriverDescriptor,
  type AcpAgentProfile,
} from "./acp-agent-driver.js";

export const GROK_DRIVER_DESCRIPTOR = createAcpDriverDescriptor("grok");

const PLAN_SHOWN_FEEDBACK =
  "Noop showed your plan to the user. Stop here and wait for their feedback or a request to implement it in a later turn.";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};
}

/** Ported from Orca's Grok ACP launch spec and dialect; verified against grok 1.0.77. */
export const GROK_ACP_PROFILE: AcpAgentProfile = {
  descriptor: GROK_DRIVER_DESCRIPTOR,
  label: "Grok",
  args: ["agent", "stdio"],
  loginCommand: "grok login",
  // Prefer the environment's API key, then the cached sign-in; never prompt interactively.
  authMethod: (advertised, env) =>
    env.XAI_API_KEY?.trim() && advertised.includes("xai.api_key")
      ? "xai.api_key"
      : advertised.includes("cached_token")
        ? "cached_token"
        : undefined,
  // The first tool_call carries no standard kind; Grok names both in its own metadata.
  toolMeta: (update) => {
    const tool = record(record(update._meta)["x.ai/tool"]);
    return {
      ...(typeof tool.name === "string" ? { name: tool.name } : {}),
      ...(typeof tool.kind === "string" ? { kind: tool.kind } : {}),
    };
  },
  // Grok reports turn usage under _meta instead of the standard usage field.
  usage: (response) => {
    const usage = record(record(response._meta).usage);
    const count = (key: string) =>
      typeof usage[key] === "number" ? (usage[key] as number) : 0;
    return typeof usage.totalTokens === "number"
      ? {
          totalTokens: usage.totalTokens,
          inputTokens: count("inputTokens"),
          outputTokens: count("outputTokens"),
          cachedReadTokens: count("cachedReadTokens"),
          thoughtTokens: count("reasoningTokens"),
        }
      : undefined;
  },
  // Each model call reports its prompt size; the latest one is the context occupancy.
  contextUsage: {
    methods: ["_x.ai/session_notification", "x.ai/session_notification"],
    read: (params) => {
      const { sessionId, update } = record(params);
      const { sessionUpdate, usage } = record(update);
      if (
        typeof sessionId !== "string" ||
        sessionUpdate !== "response_completed"
      ) {
        return undefined;
      }
      const count = (key: string) => {
        const value = record(usage)[key];
        return typeof value === "number" ? value : 0;
      };
      const usedTokens =
        count("input_tokens") +
        count("cache_read_input_tokens") +
        count("cache_creation_input_tokens") +
        count("output_tokens");
      return usedTokens > 0
        ? { nativeSessionId: sessionId, usedTokens }
        : undefined;
    },
  },
  extensionRequests: [
    {
      // Show the plan and abandon its approval gate so Grok waits for the user's next message.
      methods: ["_x.ai/exit_plan_mode", "x.ai/exit_plan_mode"],
      reply: (params) => {
        const content = record(params).planContent;
        return {
          result: { outcome: "abandoned", feedback: PLAN_SHOWN_FEEDBACK },
          plan:
            (typeof content === "string" && content.trim()) ||
            "The agent exited plan mode without writing a plan.",
        };
      },
    },
    {
      methods: ["_x.ai/ask_user_question", "x.ai/ask_user_question"],
      askUser: {
        questions: (params) => {
          const questions = grokQuestions(params);
          return questions.map((question, index) => ({
            questionId: `q${index + 1}`,
            header:
              questions.length > 1 ? `Question ${index + 1}` : "Question",
            prompt: question.question,
            secret: false,
            allowOther: true,
            minSelections: 1,
            maxSelections: question.multiSelect ? question.options.length : 1,
            options: question.options.map((option, optionIndex) => ({
              optionId: `o${optionIndex + 1}`,
              label: option.label,
              description: option.description ?? "",
            })),
          }));
        },
        // Grok keys answers by question text; free text goes in as "Other" with notes.
        answer: (params, answers) => {
          const result: Record<string, string | string[]> = {};
          const annotations: Record<string, { notes: string }> = {};
          grokQuestions(params).forEach((question, index) => {
            const values = answers[`q${index + 1}`] ?? [];
            const labels: string[] = [];
            const notes: string[] = [];
            for (const value of values) {
              const option = /^o(\d+)$/.exec(value)
                ? question.options[Number(value.slice(1)) - 1]
                : undefined;
              if (option) labels.push(option.label);
              else if (value.trim()) notes.push(value.trim());
            }
            if (notes.length > 0) {
              labels.push("Other");
              annotations[question.question] = { notes: notes.join("\n") };
            }
            if (labels.length === 0) return;
            result[question.question] = question.multiSelect
              ? labels
              : labels[0]!;
          });
          return {
            outcome: "accepted",
            answers: result,
            ...(Object.keys(annotations).length > 0 ? { annotations } : {}),
          };
        },
        cancelled: { outcome: "cancelled" },
      },
    },
  ],
};

type GrokQuestion = {
  question: string;
  multiSelect: boolean;
  options: Array<{ label: string; description?: string }>;
};

function grokQuestions(params: unknown): GrokQuestion[] {
  const questions = record(params).questions;
  return (Array.isArray(questions) ? questions : []).map((raw) => {
    const question = record(raw);
    const options = Array.isArray(question.options) ? question.options : [];
    return {
      question: typeof question.question === "string" ? question.question : "",
      multiSelect: question.multiSelect === true,
      options: options.map((rawOption) => {
        const option = record(rawOption);
        return {
          label: typeof option.label === "string" ? option.label : "",
          ...(typeof option.description === "string"
            ? { description: option.description }
            : {}),
        };
      }),
    };
  });
}
