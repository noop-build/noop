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
      className="ucu-root ucu:mt-4 ucu:gap-3.5 ucu:p-4"
    >
      <div className="ucu:flex ucu:items-start ucu:justify-between ucu:gap-3">
        <div>
          <h2 className="ucu:text-sm ucu:font-semibold ucu:text-foreground">
            {request.questions[0]?.header ?? 'Input required'}
          </h2>
          <p className="ucu:mt-1 ucu:text-xs ucu:leading-relaxed ucu:text-ink-secondary">
            {request.questions[0]?.prompt ??
              'The agent needs more information to continue.'}
          </p>
        </div>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className="ucu:mt-0.5 ucu:shrink-0 ucu:text-muted-foreground"
        />
      </div>
      <div className="ucu:grid ucu:gap-3">
        {request.questions.map((question) => (
          <fieldset
            key={question.questionId}
            className="ucu:m-0 ucu:grid ucu:gap-2 ucu:border-0 ucu:p-0"
          >
            {request.questions.length > 1 ? (
              <legend className="ucu:mb-1 ucu:text-xs ucu:font-medium ucu:text-ink-secondary">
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
                    'ucu:grid ucu:cursor-pointer ucu:grid-cols-[16px_minmax(0,1fr)] ucu:items-start ucu:gap-2.5 ucu:rounded-md ucu:border ucu:border-border-subtle ucu:p-2.5 ucu:transition-colors ucu:hover:bg-accent/60',
                    selected && 'ucu:border-primary/60 ucu:bg-coral-soft/50'
                  )}
                >
                  <input
                    type={multiple ? 'checkbox' : 'radio'}
                    name={question.questionId}
                    value={option.optionId}
                    checked={selected}
                    className="ucu:mt-0.5 ucu:accent-primary"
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
                  <span className="ucu:grid ucu:gap-0.5">
                    <strong className="ucu:text-xs ucu:font-medium ucu:text-foreground">
                      {option.label}
                    </strong>
                    {option.description ? (
                      <small className="ucu:text-(length:--chat-text-xs) ucu:text-muted-foreground">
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
                className="ucu:h-9 ucu:bg-muted"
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
      <div className="ucu:flex ucu:justify-end">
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
