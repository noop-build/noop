import type { AgentJournalQuestion } from '../../../../vendor/orca/shared/agent-session/journal/agent-session-journal-types'
import { encodeAgentSessionQuestionAnswers } from '../../../../vendor/orca/shared/agent-session/agent-session-question-answer'
import {
  structuredQuestionAnswers,
  structuredQuestionCard
} from '../../../../vendor/orca/shared/structured-agent-question-card'
import { MobileNativeChatAsk } from './MobileNativeChatAsk'

/** Grouped structured prompts use the terminal ask card, as on desktop. */
export function MobileNativeChatStructuredAsk({
  questions,
  onAnswer,
  onCancel
}: {
  questions: readonly AgentJournalQuestion[]
  /** Receives the whole answer set in the shared answer encoding. */
  onAnswer: (encodedAnswers: string) => Promise<boolean>
  onCancel?: () => Promise<boolean>
}): React.JSX.Element {
  return (
    <MobileNativeChatAsk
      {...structuredQuestionCard(questions)}
      onAnswer={async (selections) => {
        const answers = structuredQuestionAnswers(questions, selections)
        return answers ? onAnswer(encodeAgentSessionQuestionAnswers(answers)) : false
      }}
      onCancel={onCancel}
    />
  )
}
