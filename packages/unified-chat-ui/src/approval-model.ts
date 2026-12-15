import type { AgentApproval } from './types'

type AgentApprovalChoice = AgentApproval['choices'][number]

/** Choice ids the App Server adds for Noop "always allow <command prefix>" rules. */
const RULE_CHOICE_IDS = new Set(['noop-rule-project', 'noop-rule-global'])

export type ApprovalCardModel = {
  /** Why the agent escalated (harness reason/justification), when it adds information. */
  justification: string | null
  /** The harness's own choices, rendered as the main buttons. */
  driverChoices: AgentApprovalChoice[]
  /** "Always allow commands starting with <prefix>" offer, when the App Server made one. */
  rule: {
    prefix: string
    projectChoiceId: string | null
    globalChoiceId: string | null
  } | null
}

export function approvalCardModel(approval: AgentApproval): ApprovalCardModel {
  const driverChoices = approval.choices.filter((choice) => !RULE_CHOICE_IDS.has(choice.choiceId))
  const ruleChoices = approval.choices.filter((choice) => RULE_CHOICE_IDS.has(choice.choiceId))
  const prefix = ruleChoices
    .map((choice) => choice.amendment?.value.prefix)
    .find((value): value is string[] => Array.isArray(value) && value.every((t) => typeof t === 'string'))
  return {
    justification: approvalJustification(approval),
    driverChoices,
    rule: prefix
      ? {
          prefix: prefix.join(' '),
          projectChoiceId:
            ruleChoices.find((choice) => choice.choiceId === 'noop-rule-project')?.choiceId ?? null,
          globalChoiceId:
            ruleChoices.find((choice) => choice.choiceId === 'noop-rule-global')?.choiceId ?? null,
        }
      : null,
  }
}

function approvalJustification(approval: AgentApproval): string | null {
  const reason = approval.reason?.trim()
  if (!reason) return null
  // ACP agents put the tool title in the reason ("Update file"); it repeats the card title.
  if (
    approval.action.type === 'toolCall' &&
    (reason === approval.action.tool.displayName || reason === approval.action.tool.name)
  ) {
    return null
  }
  return reason
}
