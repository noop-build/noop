import { ChevronDown, Send } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Button } from './ui/button'
import { Card } from './ui/card'
import { Input } from './ui/input'
import { cn } from '../lib/utils'
import type { AgentUserInput } from '../types'

export function UserInputCard({
  request,
  disabled,
  onSubmit,
}: {
  request: AgentUserInput
  disabled: boolean
  onSubmit: (answers: Record<string, string[]>) => void
}) {
  const [answers, setAnswers] = useState<Record<string, string[]>>({})
  const complete = useMemo(
    () =>
      request.questions.every(
        (question) =>
          (answers[question.questionId]?.length ?? 0) >= question.minSelections
      ),
    [answers, request.questions]
  )
  return (
    <Card
      as="section"
      data-testid="desktop-user-input-request"
      className="mt-4 gap-3.5 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-foreground">
            {request.questions[0]?.header ?? 'Input required'}
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-ink-secondary">
            {request.questions[0]?.prompt ??
              'The agent needs more information to continue.'}
          </p>
        </div>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className="mt-0.5 shrink-0 text-muted-foreground"
        />
      </div>
      <div className="grid gap-3">
        {request.questions.map((question) => (
          <fieldset
            key={question.questionId}
            className="m-0 grid gap-2 border-0 p-0"
          >
            {request.questions.length > 1 ? (
              <legend className="mb-1 text-xs font-medium text-ink-secondary">
                {question.prompt}
              </legend>
            ) : null}
            {question.options?.map((option) => {
              const selected =
                answers[question.questionId]?.includes(option.optionId) ?? false
              const multiple = question.maxSelections > 1
              return (
                <label
                  key={option.optionId}
                  className={cn(
                    'grid cursor-pointer grid-cols-[16px_minmax(0,1fr)] items-start gap-2.5 rounded-md border border-border-subtle p-2.5 transition-colors hover:bg-accent/60',
                    selected && 'border-primary/60 bg-coral-soft/50'
                  )}
                >
                  <input
                    type={multiple ? 'checkbox' : 'radio'}
                    name={question.questionId}
                    value={option.optionId}
                    checked={selected}
                    className="mt-0.5 accent-[var(--coral)]"
                    onChange={() =>
                      setAnswers((current) => ({
                        ...current,
                        [question.questionId]: multiple
                          ? toggleValue(
                              current[question.questionId] ?? [],
                              option.optionId,
                              question.maxSelections
                            )
                          : [option.optionId],
                      }))
                    }
                  />
                  <span className="grid gap-0.5">
                    <strong className="text-xs font-medium text-foreground">
                      {option.label}
                    </strong>
                    {option.description ? (
                      <small className="text-[11px] text-muted-foreground">
                        {option.description}
                      </small>
                    ) : null}
                  </span>
                </label>
              )
            })}
            {question.allowOther || !question.options ? (
              <Input
                type={question.secret ? 'password' : 'text'}
                placeholder="Type your answer"
                aria-label={question.prompt}
                className="h-9 bg-muted"
                onChange={(event) =>
                  setAnswers((current) => ({
                    ...current,
                    [question.questionId]: event.target.value.trim()
                      ? [event.target.value]
                      : [],
                  }))
                }
              />
            ) : null}
          </fieldset>
        ))}
      </div>
      <div className="flex justify-end">
        <Button
          type="button"
          size="sm"
          data-testid="desktop-user-input-submit"
          disabled={disabled || !complete}
          onClick={() => onSubmit(answers)}
        >
          <Send size={13} aria-hidden="true" />
          Continue
        </Button>
      </div>
    </Card>
  )
}

function toggleValue(
  values: string[],
  value: string,
  maxSelections: number
) {
  if (values.includes(value)) {
    return values.filter((candidate) => candidate !== value)
  }
  if (values.length >= maxSelections) return values
  return [...values, value]
}
