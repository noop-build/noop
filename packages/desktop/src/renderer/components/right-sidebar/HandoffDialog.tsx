import { ArrowRightLeft, Loader2, Plus, X } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'
import { useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import type { BotRecord } from '../../../core/bots'
import { BotAvatar } from '../bots/BotAvatar'

export type HandoffDialogTarget = {
  fromThreadId: string
  fromThreadTitle: string
  fromTurnId?: string | null
  contextPreview?: string | null
}

export function HandoffDialog({
  target,
  bots,
  defaultBotId,
  onClose,
  onCreateBot,
  onSubmit,
}: {
  target: HandoffDialogTarget | null
  /** The child chat belongs to the picked bot; its harness comes from the bot. */
  bots: readonly BotRecord[]
  defaultBotId: string | null
  onClose: () => void
  onCreateBot: () => void
  onSubmit: (input: {
    fromThreadId: string
    fromTurnId: string | null
    botId: string
    prompt: string
  }) => Promise<void>
}) {
  const fallbackBotId = defaultBotId ?? bots[0]?.botId ?? null
  const [toBotId, setToBotId] = useState<string | null>(fallbackBotId)
  const [prompt, setPrompt] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (target) {
      setToBotId(fallbackBotId)
      setPrompt('')
      setSubmitting(false)
    }
  }, [fallbackBotId, target])

  const handleDispatch = async (overridePrompt?: string) => {
    if (!target || !toBotId || submitting) return
    setSubmitting(true)
    try {
      await onSubmit({
        fromThreadId: target.fromThreadId,
        fromTurnId: target.fromTurnId ?? null,
        botId: toBotId,
        prompt: (overridePrompt ?? prompt).trim(),
      })
      onClose()
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <DialogPrimitive.Root
      open={Boolean(target)}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose()
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/55 backdrop-blur-[1px]" />
        <DialogPrimitive.Content
          data-testid="canvas-handoff-dialog"
          className="fixed top-1/2 left-1/2 z-50 w-[min(480px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-2xl outline-none"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <DialogPrimitive.Title className="flex items-center gap-2 text-sm font-semibold text-foreground">
                <ArrowRightLeft className="size-4 text-primary" />
                Hand off to child conversation
              </DialogPrimitive.Title>
              <DialogPrimitive.Description className="mt-1 text-xs text-muted-foreground">
                Creates a child node under{' '}
                <strong className="font-medium text-foreground">
                  {target?.fromThreadTitle}
                </strong>
                {target?.fromTurnId
                  ? ' inheriting context up to this response.'
                  : ' inheriting the latest conversation context.'}
              </DialogPrimitive.Description>
            </div>
            <DialogPrimitive.Close asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label="Close handoff dialog"
                disabled={submitting}
              >
                <X className="size-4" />
              </Button>
            </DialogPrimitive.Close>
          </div>

          <div className="mt-4 space-y-3.5">
            <div className="space-y-1.5">
              <label className="block text-[11px] font-medium text-muted-foreground">
                Target bot
              </label>
              <div className="flex flex-wrap gap-1.5">
                {bots.length === 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      onClose()
                      onCreateBot()
                    }}
                  >
                    <Plus className="size-3.5" />
                    New bot
                  </Button>
                ) : (
                  bots.map((bot) => (
                    <button
                      key={bot.botId}
                      type="button"
                      onClick={() => setToBotId(bot.botId)}
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium transition-colors',
                        toBotId === bot.botId
                          ? 'border-primary bg-coral-soft text-foreground'
                          : 'border-border-subtle bg-inset text-muted-foreground hover:border-border hover:text-foreground'
                      )}
                    >
                      <BotAvatar bot={bot} size={14} />
                      <span>{bot.name}</span>
                    </button>
                  ))
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="canvas-handoff-prompt"
                className="block text-[11px] font-medium text-muted-foreground"
              >
                Instructions for child agent (optional)
              </label>
              <Textarea
                id="canvas-handoff-prompt"
                data-testid="canvas-handoff-prompt-input"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                    e.preventDefault()
                    void handleDispatch()
                  }
                }}
                placeholder="What should the child agent do next? Leave blank to open the child chat and compose interactively…"
                className="min-h-24 resize-none bg-inset text-xs"
                disabled={submitting}
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </Button>
            {prompt.trim().length === 0 ? (
              <Button
                type="button"
                size="sm"
                data-testid="canvas-handoff-open-child-button"
                disabled={submitting || !toBotId}
                onClick={() => void handleDispatch('')}
              >
                {submitting ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <ArrowRightLeft className="size-3.5" />
                )}
                Open child chat
              </Button>
            ) : (
              <Button
                type="button"
                size="sm"
                data-testid="canvas-handoff-submit-button"
                disabled={submitting || !toBotId}
                onClick={() => void handleDispatch()}
              >
                {submitting ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <ArrowRightLeft className="size-3.5" />
                )}
                Start handoff
              </Button>
            )}
          </div>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  )
}
